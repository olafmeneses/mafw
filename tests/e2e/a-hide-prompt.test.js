import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHarness, requestHide, waitFor } from './harness.js';

let h, page, tabId, hide;

before(async () => {
  h = await startHarness();
  page = await h.open(h.fixture.url('/'));
  tabId = await h.tabId(page);
});
after(() => h?.close());

test('a hide prompt follows the regular agent and visual preview path', async () => {
  hide = await requestHide(h, page, '#promo-banner');
  assert.equal(hide.job.visualChecked, true);
  assert.equal(await h.isHidden(page, '#promo-banner'), true);
});

test('the requested change is a plain change on disk', async () => {
  const id = hide.changeId;
  assert.match(id, /^127\.0\.0\.1--[a-z0-9-]{1,40}$/);
  const dir = path.join(h.companion.changesDir, id);
  const change = JSON.parse(fs.readFileSync(path.join(dir, 'change.json'), 'utf8'));
  const script = fs.readFileSync(path.join(dir, 'script.js'), 'utf8');
  const check = JSON.parse(fs.readFileSync(path.join(dir, 'check.json'), 'utf8'));
  assert.equal(change.id, id);
  assert.equal(change.site, '127.0.0.1');
  assert.equal(change.source, 'agent');
  assert.equal(change.enabled, true);
  assert.equal(change.version, 1);
  // Chrome match patterns ignore ports when none is given; the companion writes scheme://host/*.
  assert.ok([`${h.fixture.origin}/*`, 'http://127.0.0.1/*'].includes(change.matches[0]) && change.matches.length === 1, `matches ${change.matches}`);
  assert.match(change.name, /^Hide /);
  assert.match(script, /mafw\.css\(/);
  assert.match(script, /display\s*:\s*none\s*!important/);
  assert.ok(check.assert.some((a) => 'hidden' in a), 'check has a hidden assertion');
});

test('badge shows 1 on the tab', async () => {
  const b = await waitFor(async () => { const b = await h.badge(tabId); return b.text === '1' && b; }, { message: 'badge "1"' });
  assert.equal(b.text, '1');
});

test('banner stays hidden after reload (registered user script)', async () => {
  const ids = (await h.registeredScripts()).map((s) => s.id);
  assert.ok(ids.includes(`mafw-${hide.changeId}`), `registered: ${ids.join(', ')}`);
  assert.ok(ids.includes(`mafw-check-${hide.changeId}`), `registered: ${ids.join(', ')}`);
  await page.reload({ waitUntil: 'load' });
  await waitFor(() => h.isHidden(page, '#promo-banner'), { timeout: 3000, message: 'banner hidden after reload' });
  const st = await waitFor(async () => { const c = await h.change(hide.changeId); return c.status === 'ok' && c; }, { message: 'change status ok after the check ran' });
  assert.equal(st.lastResult?.status, 'pass');
  assert.equal((await h.badge(tabId)).text, '1');
});
