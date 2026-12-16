// Regression tests for picker controls, retries, cost, undo and popup history.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHarness, agentFlow, requestHide, overlayText, waitFor, sleep } from './harness.js';

const RED = 'rgb(255, 0, 0)';
let h, page;

before(async () => {
  h = await startHarness();
  await h.swEval(host => chrome.storage.local.set({
    ['mafw.history.' + host]: ['an earlier prompt'], promptHistory:['wrong site']
  }), new URL(h.fixture.url('/')).hostname); // read when the picker loads
  page = await h.open(h.fixture.url('/'));
});
after(() => h?.close());

const barInput = async (name = 'What should happen?') => page.waitForSelector(`::-p-aria(${name})`, { timeout: 4000 });
const barValue = async (name) => (await barInput(name)).evaluate((el) => el.value);
const pickerOpen = () => page.evaluate(() => !!document.querySelector('mafw-picker'));
async function closePicker() {
  for (let i = 0; i < 3 && await pickerOpen(); i++) { await page.keyboard.press('Escape'); await sleep(80); }
}

test('a prompt that starts with "h" is typed, not an instant hide', async () => {
  const before = (await h.changes()).length;
  await h.openPicker(page);
  await h.pickElement(page, '.feed-list li.feed-item');
  await page.keyboard.type('hide the first item', { delay: 40 });
  await sleep(500); // longer than the H hold
  assert.equal(await barValue(), 'hide the first item');
  assert.equal(await h.isHidden(page, '.feed-list li.feed-item'), false, 'the element stayed');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.feed-list li.feed-item')).opacity), '1');
  assert.equal((await h.changes()).length, before, 'no instant change');
  await closePicker();
});

test('↑ while picking widens the selection; ↑ in the text recalls history, never the selection', async () => {
  await h.openPicker(page);
  await h.pickElement(page, '.feed-list li.feed-item');
  await page.keyboard.press('ArrowUp');
  await waitFor(async () => /Remove List\b/.test(` ${(await overlayText(page)).replace(/\|/g, ' ')}`), { timeout: 2000, message: 'selection widened to the ul' });
  assert.equal(await barValue(), '', '↑ while picking does not touch the text');
  await page.keyboard.type('x'); // typing puts focus in the input
  await page.keyboard.press('Backspace');
  await page.keyboard.press('ArrowUp');
  assert.equal(await barValue(), 'an earlier prompt');
  assert.match(` ${(await overlayText(page)).replace(/\|/g, ' ')}`, /Remove List\b/, 'the selection stays the ul');
  // A click on the page is picking again: ↑ widens, the text stays.
  await h.pickElement(page, '.feed-list li.feed-item');
  await page.keyboard.press('ArrowUp');
  await waitFor(async () => /Remove List\b/.test(` ${(await overlayText(page)).replace(/\|/g, ' ')}`), { timeout: 2000, message: 'widened again after a page click' });
  assert.equal(await barValue(), 'an earlier prompt');
  await closePicker();
});

test('H stays text even after a pause and the frame button selects its parent', async () => {
  await h.openPicker(page);
  await h.pickElement(page, '.feed-list li.feed-item');
  await page.keyboard.press('h');
  await sleep(500);
  assert.equal(await barValue(), 'h');
  assert.equal(await h.isHidden(page, '.feed-list li.feed-item'), false);
  await (await page.waitForSelector('::-p-aria(Select parent)',{timeout:2500})).click();
  assert.match(await overlayText(page), /Remove List/);
  await closePicker();
});

test('the done card gets the cost that arrives after done', async () => {
  const job = await agentFlow(h, page, 'button.subscribe-btn', 'make it red');
  assert.equal(job.status, 'done', JSON.stringify(job));
  const s = await waitFor(async () => { const s = await overlayText(page); return /Undo/.test(s) && /\$0\.01/.test(s) && s; }, { timeout: 5000, message: 'cost on the done card' });
  assert.ok(s);
});

test('Undo of a follow-up takes its effect off the page at once, without a reload', async () => {
  // The done card from the previous test is still up: send a follow-up on the same change.
  await (await barInput('Keep going')).focus();
  await page.keyboard.type('now hide it', { delay: 5 });
  await page.keyboard.press('Enter');
  await waitFor(async () => (await h.jobs()).some((j) => j.prompt === 'now hide it' && j.status === 'done'), { timeout: 20000, message: 'follow-up done' });
  await waitFor(() => h.isHidden(page, 'button.subscribe-btn'), { timeout: 3000, message: 'follow-up hides it' });
  await page.evaluate(() => { window.__noReload = true; });
  const undo = await page.waitForSelector('::-p-aria(Undo)', { timeout: 4000 });
  await undo.click();
  await waitFor(async () => (await h.isHidden(page, 'button.subscribe-btn')) === false && (await h.color(page, 'button.subscribe-btn')) === RED,
    { timeout: 4000, message: 'back to the first version (red, visible)' });
  assert.equal(await page.evaluate(() => window.__noReload), true, 'no reload');
  await waitFor(async () => /Follow-up undone/.test(await overlayText(page)), {message:'restored first turn'});
  assert.equal(await (await barInput('Keep going')).evaluate(e => e.value), 'now hide it');
  await page.waitForSelector('::-p-aria(Undo)', { timeout:2000 });
});

test('Edit & retry after a failed job keeps the prompt and the picked element', async () => {
  const job = await agentFlow(h, page, 'header .logo', 'this will fail');
  assert.equal(job.status, 'failed', JSON.stringify(job));
  const again = await page.waitForSelector('::-p-aria([name="Edit & retry"][role="button"])', { timeout: 5000 });
  await again.click();
  assert.equal(await barValue(), 'this will fail');
  assert.match(await overlayText(page), /ClipTube/, 'the logo is selected again');
  const ids = new Set((await h.jobs()).map((j) => j.id));
  await page.keyboard.press('Enter');
  const next = await waitFor(async () => (await h.jobs()).find((j) => !ids.has(j.id)), { message: 'second job' });
  assert.equal(next.prompt, 'this will fail');
  const ctx = (id) => JSON.parse(fs.readFileSync(path.join(h.companion.jobsDir, id, 'context.json'), 'utf8'));
  assert.equal(ctx(next.id).elements[0]?.selector, ctx(job.id).elements[0].selector, 'same element');
  await waitFor(async () => ['failed', 'done'].includes((await h.jobs()).find((j) => j.id === next.id)?.status), { timeout: 20000, message: 'second job ends' });
  await closePicker();
});

test('popup fits 360 px, shows the real timeline and targets the correct change', async () => {
  await requestHide(h, page, '#promo-banner');
  await closePicker();
  const popup = await h.browser.newPage();
  await popup.setViewport({ width: 360, height: 600 });
  await popup.goto(h.popupUrl, { waitUntil: 'load' });
  await popup.waitForSelector('#modify:not([disabled]), .pp-row, .pp-other', { timeout: 5000 });
  await sleep(400);
  const width = await popup.evaluate(() => ({ doc: document.documentElement.scrollWidth, canvas: !!document.querySelector('#modify canvas') }));
  assert.equal(width.doc, 360, `document width (metal canvas: ${width.canvas})`);

  // The popup tab is not a web page, so the changes sit under Other sites.
  await (await popup.waitForSelector('.pp-other')).click();
  await (await popup.waitForSelector('.pp-row.site')).click();
  assert.equal(await popup.$('.pp-keys,#k-open,#k-menu,.pp-detail,.pp-list pre'),null);
  // A page check can update the popup between locating a row and clicking it.
  // Locate the target by its change ID again if Chrome replaced the original node.
  const click = selector => popup.locator(selector).setTimeout(4000).click();
  const rows = await popup.$$eval('.pp-group .row-wrap .pp-row',els=>els.map(el=>({title:el.title,id:el.dataset.key.slice(2)})));
  assert.equal(rows.length,2);
  const first = rows[0].title;
  const more = i => click('.more[data-key="act:'+rows[i].id+'"]');
  await click('.pp-row[data-key="c:'+rows[0].id+'"]');
  await popup.waitForFunction(()=>document.querySelector('.timeline')?.innerText.includes('now hide it'),{timeout:4000});
  const turns = await popup.$eval('.timeline', el=>el.innerText);
  assert.match(turns,/make it red/);
  assert.match(turns,/Restored version 1/);
  assert.match(turns,/\$0.01/);
  await click('.restore[data-key="restore:2"]');
  await popup.waitForFunction(()=>document.querySelector('.current b')?.textContent === 'v4',{timeout:4000});
  await waitFor(()=>h.isHidden(page,'button.subscribe-btn'),{message:'restored on page'});
  await popup.keyboard.press('Escape');
  await more(0);
  assert.equal(await popup.$eval('.pp-menu .mh .n',el=>el.textContent),first);
  await click('.mrow[data-id="history"]');
  await popup.waitForSelector('.history-back');
  await click('.history-back');
  await more(0);
  await popup.keyboard.press('t');
  await popup.waitForSelector('.pp-menu',{hidden:true,timeout:1500});
  await waitFor(async()=>!(await h.isHidden(page,'button.subscribe-btn')),{message:'turned off on page'});
  const next = await popup.$$eval('.row-wrap .pp-row',rows=>rows[1].title);
  assert.notEqual(first,next);
  await more(1);
  await click('.mrow[data-id="delete"]');
  assert.equal(await popup.$eval('.confirm .t', e => e.textContent), 'Delete “'+next+'”?');
  await popup.keyboard.press('Escape');
  assert.equal(await popup.$eval('.pp-menu .mh .n', e => e.textContent),next);
  await popup.close();
});
