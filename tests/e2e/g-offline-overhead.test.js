// (g) Companion down: changes still apply from the registered user scripts; popup says it isn't running.
// (h, part 2) Runtime overhead on a page no change matches: no extension script runs there.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, requestHide, loadAndListContexts, overlayText, waitFor, sleep } from './harness.js';

let h, page, changeId;
before(async () => {
  h = await startHarness();
  page = await h.open(h.fixture.url('/'));
  ({ changeId } = await requestHide(h, page, '#promo-banner'));
  await page.reload({ waitUntil: 'load' });
  await waitFor(async () => (await h.change(changeId)).status === 'ok', { message: 'status ok' });
});
after(() => h?.close());

test('no extension code runs on a page no change matches', async () => {
  const p = await h.browser.newPage();
  const none = await loadAndListContexts(p, `${h.fixture.altOrigin}/plain`);
  const some = await loadAndListContexts(p, h.fixture.url('/plain'));
  // puppeteer creates its own isolated world (__puppeteer_utility_world__) in every page; not ours.
  // Brave Shields also creates an isolated world, even with no extensions installed.
  const ext = (r) => r.contexts.filter((c) =>
    !c.name?.startsWith('__puppeteer') && c.origin !== 'chrome://cosmetic_filters' &&
    (c.type === 'isolated' || c.origin?.startsWith('chrome-extension://')));
  console.log(`[perf] non-matching page: ${ext(none).length} extension contexts, load ${none.loadMs.toFixed(0)} ms; matching page: ${ext(some).length} contexts, load ${some.loadMs.toFixed(0)} ms`);
  assert.equal(ext(none).length, 0, `contexts on a non-matching page: ${JSON.stringify(ext(none))}`);
  assert.ok(ext(some).length >= 1, `control: the matching page gets the user script world: ${JSON.stringify(some.contexts)}`);
  await p.close();
});

test('companion down: change still applies, popup says it is not running', async () => {
  await h.companion.stop();
  await page.reload({ waitUntil: 'load' });
  await waitFor(() => h.isHidden(page, '#promo-banner'), { timeout: 3000, message: 'hidden with the companion down' });
  const st = await waitFor(async () => { const s = await h.getState(); return s && s.connected === false && s; }, { timeout: 8000, message: 'getState connected:false' });
  const popup = await h.browser.newPage();
  await popup.goto(h.popupUrl, { waitUntil: 'load' });
  const text = await waitFor(async () => { const t = await popup.evaluate(() => document.body.innerText); return /npm start/.test(t) && t; }, { timeout: 5000, message: 'popup shows "npm start"' });
  assert.match(text, /Companion not running/i);
  await popup.close();
});
