import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestHide, startHarness, waitFor } from './harness.js';

test('direct saves reject an out-of-scope preview and restore the page after a failed edit', async (t) => {
  const h = await startHarness();
  t.after(() => h.close());
  const url = h.fixture.url('/');
  const page = await h.open(url);
  const tabId = await h.tabId(page);
  const { changeId } = await requestHide(h, page, '#promo-banner');
  await waitFor(async () => (await h.registeredScripts()).some((s) => s.id === `mafw-${changeId}`), {
    message: 'version 1 registered before editing',
  });
  assert.equal(await h.isHidden(page, '#promo-banner'), true);

  const draft = {
    tabId, url,
    script: `mafw.css('#promo-banner { display: block !important; color: rgb(255, 0, 0) !important; }');`,
  };
  await assert.rejects(h.companion.api('POST', '/changes', {
    ...draft, name: 'Wrong path', matches: ['http://127.0.0.1/not-this-page*'],
    check: { assert: [{ visible: '#promo-banner' }] },
  }), /not set to run on the preview page/);
  assert.equal(await h.isHidden(page, '#promo-banner'), true);

  const rejected = await h.companion.api('POST', '/changes', {
    ...draft, id: changeId,
    check: { timeoutMs: 200, assert: [{ exists: '#this-element-does-not-exist' }] },
  });
  assert.equal(rejected.ok, false);
  assert.equal((await h.change(changeId)).version, 1);
  assert.equal(await h.isHidden(page, '#promo-banner'), true, 'the prior CSS is restored before the API returns');
});
