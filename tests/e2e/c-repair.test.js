// (c) Breakage and repair: a change written for v1 breaks when the fixture site switches to v2.
//     ask mode: red "!" badge, repair job (fake agent), approval in the popup, check passes, badge back.
//     auto mode: repairs itself without approval.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHarness, agentFlow, waitFor, sleep } from './harness.js';

const RED = 'rgb(255, 0, 0)';

async function makeRedBanner(h, page) {
  const j = await agentFlow(h, page, '#promo-banner', 'make the banner red');
  assert.equal(j.status, 'done', JSON.stringify(j));
  await page.reload({ waitUntil: 'load' });
  await waitFor(async () => (await h.change(j.changeId)).status === 'ok', { message: 'status ok on v1' });
  return j.changeId;
}
const bannerColor = (page) => page.evaluate(() => {
  const el = document.querySelector('#promo-banner, #top-offer');
  return el && getComputedStyle(el).color;
});

describe('repair in ask mode', () => {
  let h, page, tabId, changeId;
  before(async () => {
    h = await startHarness();
    page = await h.open(h.fixture.url('/'));
    tabId = await h.tabId(page);
    changeId = await makeRedBanner(h, page);
  });
  after(() => h?.close());

  test('site update breaks the check: status broken, badge red !', async () => {
    // repair off first, so "broken" is a stable state we can look at
    assert.equal((await h.change(changeId)).repair, 'off');
    h.fixture.setVersion(2);
    await page.reload({ waitUntil: 'load' });
    const c = await waitFor(async () => { const c = await h.change(changeId); return c.status === 'broken' && c; }, { timeout: 15000, message: 'status broken' });
    assert.equal(c.lastResult.status, 'fail');
    assert.ok(c.lastResult.failures?.length >= 1);
    const b = await waitFor(async () => { const b = await h.badge(tabId); return b.text === '!' && b; }, { message: 'badge !' });
    assert.ok(b.color[0] > 150 && b.color[1] < 120, `badge is red: ${b.color}`);
    assert.equal((await h.jobs()).filter((j) => j.kind === 'repair').length, 0, 'no repair job while repair is off');
  });

  test('repair job runs and waits for approval; badge yellow', async () => {
    const popup = await h.browser.newPage();
    await popup.setViewport({ width: 360, height: 600 });
    await popup.goto(h.popupUrl);
    const click = selector => popup.locator(selector).setTimeout(5000).click();
    await click('.pp-other');
    await click('.pp-row.site');
    await click('.more');
    await click('.seg button:nth-child(1)');
    await popup.waitForSelector('.repair-consent');
    assert.match(await popup.$eval('.repair-consent', e => e.innerText), /Auto.*page context.*quota/);
    await popup.keyboard.press('Escape');
    assert.equal((await h.change(changeId)).repair, 'off');
    await click('.seg button:nth-child(2)');
    assert.match(await popup.$eval('.repair-consent', e => e.innerText), /Ask.*Fake.*quota/);
    await click('[data-id="enable"]');
    await waitFor(async () => (await h.change(changeId)).repair === 'ask', { message: 'confirmed Ask' });
    await popup.close();
    await page.bringToFront();
    await page.reload({ waitUntil: 'load' }); // failing check again -> repair job
    const job = await waitFor(async () => (await h.jobs()).find((j) => j.kind === 'repair' && j.changeId === changeId && ['awaiting_approval', 'failed', 'done'].includes(j.status)), { timeout: 30000, message: 'repair job awaiting approval' });
    assert.equal(job.status, 'awaiting_approval', JSON.stringify(job));
    assert.equal((await h.change(changeId)).status, 'review');
    assert.equal((await h.change(changeId)).version, 1, 'nothing committed before approval');
    assert.equal((await h.change(changeId)).repairModel.id, job.model);
    // The fix previewed on this tab, but it must not run before it is approved.
    await waitFor(async () => (await bannerColor(page)) !== RED, { timeout: 4000, message: 'unapproved fix taken off the page' });
    await waitFor(async () => (await h.badge(tabId)).text === '•', { message: 'badge •' });
  });

  test('approve in the popup: committed, check passes, badge recovers', async () => {
    const popup = await h.browser.newPage();
    await popup.goto(h.popupUrl, { waitUntil: 'load' });
    // The initial cached view may be replaced as the first live state arrives.
    // Always exercise the actual controls, including opening the optional diff.
    const click = selector => popup.locator(selector).setTimeout(5000).click();
    await popup.waitForSelector('.pp-need .review-code', {timeout:4000});
    assert.match(await popup.$eval('.pp-need .repair-provider', el => el.textContent), /Drafted with Fake/);
    assert.equal(await popup.$('.pp-need pre'), null);
    await click('.pp-need .review-code');
    await popup.waitForSelector('.history .diff', {timeout:4000});
    await click('::-p-aria(Approve & apply)');
    await popup.close();
    await page.bringToFront();
    const c = await waitFor(async () => { const c = await h.change(changeId); return c.version === 2 && c; }, { message:'version 2 after popup approval' });
    assert.match(fs.readFileSync(path.join(h.companion.changesDir, changeId, 'script.js'), 'utf8'), /#top-offer/);
    await h.waitRegistered(changeId, '#top-offer');
    await page.reload({ waitUntil: 'load' });
    await waitFor(async () => (await bannerColor(page)) === RED, { timeout: 3000, message: 'v2 banner red' });
    await waitFor(async () => (await h.change(changeId)).status === 'ok', { message: 'status ok after repair' });
    await waitFor(async () => (await h.badge(tabId)).text === '1', { message: 'badge back to 1' });
  });
});

describe('repair in auto mode', () => {
  let h, page, tabId, changeId;
  before(async () => {
    h = await startHarness({ defaultRepair: 'auto' });
    page = await h.open(h.fixture.url('/'));
    tabId = await h.tabId(page);
    changeId = await makeRedBanner(h, page);
  });
  after(() => h?.close());

  test('fixes itself without approval', async () => {
    assert.equal((await h.change(changeId)).repair, 'auto');
    h.fixture.setVersion(2);
    await page.reload({ waitUntil: 'load' });
    const job = await waitFor(async () => (await h.jobs()).find((j) => j.kind === 'repair' && ['done', 'failed', 'awaiting_approval'].includes(j.status)), { timeout: 30000, message: 'repair job finished' });
    assert.equal(job.status, 'done', JSON.stringify(job));
    const c = await h.change(changeId);
    assert.equal(c.version, 2);
    assert.ok(fs.existsSync(path.join(h.companion.changesDir, changeId, 'history/1/script.js')));
    await h.waitRegistered(changeId, '#top-offer');
    await page.reload({ waitUntil: 'load' });
    await waitFor(async () => (await bannerColor(page)) === RED, { timeout: 3000, message: 'v2 banner red' });
    await waitFor(async () => (await h.change(changeId)).status === 'ok', { message: 'status ok' });
    await waitFor(async () => (await h.badge(tabId)).text === '1', { message: 'badge 1' });
  });
});
