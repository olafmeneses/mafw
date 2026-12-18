// (d) SPA: a change keeps working after a pushState route change, and the checker re-runs on the new URL.
// (e) Strict CSP page (script-src 'self'): a change still applies.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, agentFlow, requestHide, waitFor } from './harness.js';

let h, page, changeId;
before(async () => {
  h = await startHarness();
  page = await h.open(h.fixture.url('/'));
});
after(() => h?.close());

const BTN = 'main .shorts-shelf [data-mafw="fake-btn"]';

test('add a button to the shorts shelf', async () => {
  const j = await agentFlow(h, page, 'main .shorts-shelf', 'add button here');
  assert.equal(j.status, 'done', JSON.stringify(j));
  changeId = j.changeId;
  // The companion can finish before Chrome registers the script for the next navigation.
  await h.waitRegistered(changeId, 'fake-btn');
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector(BTN, { timeout: 3000 });
  const c = await waitFor(async () => { const c = await h.change(changeId); return c.lastResult?.status === 'pass' && c; }, { message: 'first check pass' });
  assert.equal(new URL(c.lastResult.url).pathname, '/');
});

test('pushState navigation: button re-added on the re-rendered shelf, check re-runs', async () => {
  const renders = await page.evaluate(() => window.__routeRenders || 0);
  const link = await page.$('aside a[href="/library"]');
  await link.click();
  await waitFor(() => page.evaluate((n) => location.pathname === '/library' && (window.__routeRenders || 0) > n, renders), { message: 'SPA route change' });
  assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation').length), 1, 'no full page load');
  await page.waitForSelector(BTN, { timeout: 3000 });
  const c = await waitFor(async () => { const c = await h.change(changeId); return c.lastResult && new URL(c.lastResult.url).pathname === '/library' && c; }, { message: 'check result for /library' });
  assert.equal(c.lastResult.status, 'pass');
  // and back
  await page.goBack();
  await waitFor(() => page.evaluate(() => location.pathname === '/'), { message: 'popstate back' });
  await page.waitForSelector(BTN, { timeout: 3000 });
});

test('strict CSP page: a hide prompt applies and survives reload', async () => {
  const csp = await h.open(h.fixture.url('/csp'));
  const flags = await csp.evaluate(() => ({ inline: !!window.__inlineRan, app: !!window.__appRan }));
  assert.deepEqual(flags, { inline: false, app: true }, 'CSP is in force on the fixture page');
  const r = await requestHide(h, csp, '#csp-banner');
  assert.equal(await h.isHidden(csp, '#csp-banner'), true);
  await csp.reload({ waitUntil: 'load' });
  await waitFor(() => h.isHidden(csp, '#csp-banner'), { timeout: 3000, message: 'hidden after reload on CSP page' });
  await waitFor(async () => (await h.change(r.changeId)).status === 'ok', { message: 'check passes on CSP page' });
});

test('strict CSP page: an agent change with mafw.each (DOM insertion) applies', async () => {
  const csp = (await h.browser.pages()).find((p) => p.url().endsWith('/csp'));
  const j = await agentFlow(h, csp, 'main#content', 'add button');
  assert.equal(j.status, 'done', JSON.stringify(j));
  await h.waitRegistered(j.changeId, 'fake-btn');
  await csp.reload({ waitUntil: 'load' });
  await csp.waitForSelector('main#content [data-mafw="fake-btn"]', { timeout: 3000 });
});
