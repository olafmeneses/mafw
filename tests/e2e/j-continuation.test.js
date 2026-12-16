import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, pickerControl, waitFor, sleep } from './harness.js';

let h, page;
const prompt = 'slow make it red. ' + 'Keep the rest of the layout intact. '.repeat(50) + '\nLast line <here>.';
before(async () => {
  h = await startHarness();
  page = await h.open(h.fixture.url('/'));
});
after(() => h?.close());

async function submit() {
  await h.openPicker(page);
  await page.keyboard.sendCharacter(prompt);
  await page.keyboard.press('Enter');
  return waitFor(async () => (await h.jobs()).find(j => j.status === 'running'), { message: 'live job' });
}

async function checkPrompt(button) {
  const size = () => button.evaluate(el => ({
    expanded: el.ariaExpanded, text: el.textContent, height: el.clientHeight,
    scroll: el.firstChild.scrollHeight > el.firstChild.clientHeight,
  }));
  await waitFor(async () => (await size()).expanded === 'false', { message: 'collapsed prompt' });
  const collapsed = await size();
  await button.click();
  const expanded = await size();
  assert.equal(expanded.text, prompt);
  assert.equal(expanded.expanded, 'true');
  assert.ok(expanded.height > collapsed.height && expanded.scroll);
  await button.click();
  assert.deepEqual(await size(), collapsed);
}

test('a backgrounded dock uses final timestamps and the full model label, and the review expands', async () => {
  const job = await submit();
  const update = fields => h.swEval(j => chrome.tabs.sendMessage(j.tabId, { type: 'mafw/job', job: j }), { ...job, ...fields });
  await sleep(420);
  await update({ step: 'Thinking', startedAt: new Date(Date.now() - 254000).toISOString() });
  const pill = await pickerControl(page, 'Expand progress');
  assert.match(await pill.evaluate(el => el.innerText), /Thinking…/);
  await update({ status: 'failed', error: 'Timed out after 300 s', stopReason: 'ceiling', modelLabel: 'Fable',
    startedAt: '2026-12-13T23:35:33.484Z', endedAt: '2026-12-13T23:40:33.489Z' });
  await sleep(500);
  assert.deepEqual(await pill.evaluate(el => {
    const model = el.querySelector('.engine'), orb = el.querySelector('.orb');
    const a = model.getBoundingClientRect(), b = orb.getBoundingClientRect();
    return [el.querySelector('.clock').textContent, model.textContent, model.scrollWidth <= model.clientWidth,
      a.right <= b.left || a.left >= b.right];
  }), ['5m 00s', 'Fable', true, true]);
  await pill.click();
  const action = await pickerControl(page, 'Continue');
  await sleep(450);
  assert.equal(await action.evaluate(el => el.getRootNode().querySelector('.attempt').textContent), 'Fable · 5m 00s');
  await checkPrompt(await action.evaluateHandle(el => el.getRootNode().querySelector('.you-now button')));
  await h.send('mafw/cancelJob', { jobId: job.id });
  await page.keyboard.press('Escape');
});

test('Stop offers Continue in the picker and a resumed change retains its expandable history', async () => {
  const job = await submit();
  await (await pickerControl(page, 'Cancel')).click();
  await (await pickerControl(page, 'Continue')).click();
  await waitFor(async () => (await h.jobs()).some(j => j.id === job.id && j.status === 'done'),
    { timeout: 15000, message: 'continued change saved' });
  const undo = await pickerControl(page, 'Undo');
  await checkPrompt(await undo.evaluateHandle(el => el.getRootNode().querySelector('.you-now button')));
  const popup = await h.browser.newPage();
  await popup.setViewport({ width: 360, height: 600 });
  await popup.goto(h.popupUrl);
  await popup.locator('.pp-other').click();
  await popup.locator('.pp-row.site').click();
  await popup.locator('.row-wrap .pp-row').click();
  await popup.waitForSelector('.timeline small');
  await checkPrompt(await popup.waitForSelector('.timeline .prompt-text'));
  assert.equal(await popup.evaluate(() => document.documentElement.scrollWidth), 360);
  await popup.close();
});

test('the site popup can continue a stopped request after the picker is gone', async () => {
  await page.reload();
  const job = await submit();
  await (await pickerControl(page, 'Cancel')).click();
  await pickerControl(page, 'Continue');
  await page.reload();
  const popup = await h.control();
  await page.bringToFront();
  await popup.reload();
  await popup.waitForSelector('.stopped .ghost', { timeout: 5000 });
  await popup.bringToFront();
  await popup.waitForSelector('.stopped button.prompt-text:enabled', { timeout: 5000 });
  await popup.evaluate(() => document.querySelector('.stopped .ghost').click());
  await pickerControl(page, 'Cancel');
  await waitFor(async () => (await h.jobs()).some(j => j.id === job.id && j.status === 'running'),
    { message: 'continued from popup' });
  await (await pickerControl(page, 'Cancel')).click();
  await pickerControl(page, 'Continue');
});
