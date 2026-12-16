// Acceptance test for the extension core: real Chrome for Testing, the real extension, a fake companion.
// Run: node --test tests/extension/smoke.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchChrome, openPage, evaluate } from './launch.js';
import { startFakeCompanion } from './fake-companion.js';

const PAGE = `<!doctype html><title>Smoke</title>
<h1 id="title">Hello</h1><div id="ad">Buy things</div>
<ul><li class="item">a</li><li class="item">b</li></ul>
<script>setTimeout(() => {
  const li = document.createElement('li'); li.className = 'item'; li.textContent = 'c';
  document.querySelector('ul').append(li);
}, 300);</script>`;

let fc, chrome, site, origin, page, hideAd, broken, mafwHome;
const TOKEN = 'b'.repeat(64);

const change = (over) => ({
  matches: [`${origin}/*`], excludeMatches: [], world: 'USER_SCRIPT', runAt: 'document_idle', enabled: true,
  repair: 'ask', version: 1, status: 'unknown', lastResult: null, ...over,
});
const makeChanges = () => {
hideAd = change({
  id: '127.0.0.1--hide-ad', name: 'Hide ad', runAt: 'document_start',
  script: `mafw.css('#ad { display: none }');\nmafw.each('.item', (el) => mafw.mark(el, 'seen'));`,
  check: { assert: [{ hidden: '#ad' }, { exists: '[data-mafw=seen]', min: 3 }] },
});
broken = change({
  id: '127.0.0.1--broken', name: 'Broken', world: 'MAIN',
  script: `mafw.ready('h1').then(() => { throw new Error('nope'); });`,
  check: { assert: [{ exists: 'h1' }] },
});
};

const registeredIds = () => chrome.evalInWorker('chrome.userScripts.getScripts().then((s) => s.map((x) => x.id).sort())');
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
}

before(async () => {
  const http = createServer((req, res) => {
    if (req.url === '/tt') {
      res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "require-trusted-types-for 'script'; trusted-types app" });
      return res.end('<!doctype html><title>TT</title><h1>Strict</h1>');
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
  });
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  site = http;
  origin = `http://127.0.0.1:${http.address().port}`;
  makeChanges();
  // The extension gets TOKEN from the native host (installed into the temp profile), as it would for real.
  mafwHome = mkdtempSync(join(tmpdir(), 'mafw-smoke-home-'));
  writeFileSync(join(mafwHome, 'token'), TOKEN + '\n', { mode: 0o600 });
  fc = await startFakeCompanion({ token: TOKEN });
  chrome = await launchChrome({ port: fc.port, mafwHome });
});

after(async () => {
  await chrome?.close();
  fc?.close();
  site?.close();
  if (mafwHome) rmSync(mafwHome, { recursive: true, force: true });
});

test('gets the key from the native host, proves it, says hello', async () => {
  const { origin: o } = await fc.connected;
  assert.equal(chrome.extensionId, 'alnanochaieobjjjpppombonnbcolbgn', 'id pinned by the manifest key');
  assert.equal(o, `chrome-extension://${chrome.extensionId}`);
  const hello = await fc.next('hello');
  assert.match(hello.profileId, /^[0-9a-f]{64}$/);
  assert.equal(hello.profileId, await chrome.evalInWorker('chrome.storage.local.get("profileId").then(r => r.profileId)'));
  assert.match(hello.extVersion, /^\d+\.\d+\.\d+$/);
  assert.equal(JSON.stringify(hello).includes(TOKEN), false, 'the token itself never goes over the socket');
  // Cached in storage.session, which content scripts cannot read.
  assert.equal(await chrome.evalInWorker('chrome.storage.session.get("companionKey").then((r) => r.companionKey.token)'), TOKEN);
});

test('registers user scripts from state', async () => {
  fc.send({ type: 'state', changes: [hideAd, broken], jobs: [], config: { agent: 'fake', defaultRepair: 'ask' } });
  const want = ['mafw-127.0.0.1--broken', 'mafw-127.0.0.1--hide-ad', 'mafw-check-127.0.0.1--broken', 'mafw-check-127.0.0.1--hide-ad'];
  assert.deepEqual(await until(async () => { const ids = await registeredIds(); return ids.length === 4 && ids; }), want);
});

test('scripts run, checks report pass and error, badge shows broken', async () => {
  page = await openPage(chrome.cdp, `${origin}/`);
  const pass = await fc.next('checkResult', (m) => m.result.changeId === hideAd.id);
  assert.equal(pass.result.status, 'pass', JSON.stringify(pass.result));
  assert.equal(pass.result.version, 1);
  assert.equal(typeof pass.tabId, 'number');
  const err = await fc.next('checkResult', (m) => m.result.changeId === broken.id);
  assert.equal(err.result.status, 'error');
  assert.equal(err.result.error, 'Error: nope');
  assert.equal(await evaluate(chrome.cdp, page.sessionId, 'getComputedStyle(document.getElementById("ad")).display'), 'none');
  await evaluate(chrome.cdp, page.sessionId, 'document.querySelector("style[data-mafw-css]").remove()');
  assert.ok(await until(() => evaluate(chrome.cdp, page.sessionId, '!!document.querySelector("style[data-mafw-css]")')), 'css re-added');
  const badge = await until(() => chrome.evalInWorker(`chrome.action.getBadgeText({ tabId: ${pass.tabId} })`).then((t) => t === '!' && t));
  assert.equal(badge, '!');
});

test('rpc: tabs, query, html, eval, screenshot', async () => {
  const tabs = await fc.rpc('tabs', { site: '127.0.0.1' });
  const tab = tabs.find((t) => t.url === `${origin}/`);
  assert.ok(tab, JSON.stringify(tabs));
  const q = await fc.rpc('query', { tabId: tab.tabId, selector: '.item' });
  assert.equal(q.count, 3);
  assert.deepEqual(q.items.map((i) => [i.tag, i.text, i.visible]), [['li', 'a', true], ['li', 'b', true], ['li', 'c', true]]);
  assert.equal(q.items[0].html, '<li class="item" data-mafw="seen">a</li>');
  const hidden = await fc.rpc('query', { tabId: tab.tabId, selector: '#ad', html: false });
  assert.equal(hidden.items[0].visible, false);
  assert.equal(hidden.items[0].html, undefined);
  const html = await fc.rpc('html', { tabId: tab.tabId });
  assert.ok(html.startsWith('<body><h1 id="title">Hello</h1>'), html);
  assert.ok(!html.includes('<script'), html);
  assert.equal(await fc.rpc('eval', { tabId: tab.tabId, code: 'return document.querySelectorAll(".item").length' }), 3);
  assert.deepEqual(await fc.rpc('eval', { tabId: tab.tabId, code: 'await null; return { el: document.body, u: undefined }' }), { el: '<body>', u: null });
  await assert.rejects(fc.rpc('eval', { tabId: tab.tabId, code: 'return (' }), /SyntaxError/);
  await assert.rejects(fc.rpc('eval', { tabId: tab.tabId, code: 'throw new TypeError("bad")' }), /TypeError: bad/);
  const shot = await fc.rpc('screenshot', { tabId: tab.tabId });
  assert.match(shot.dataUrl, /^data:image\/png;base64,/);
});

test('rpc: preview runs a draft without the committed version and returns its check', async () => {
  const [{ tabId }] = await fc.rpc('tabs', { site: '127.0.0.1' });
  const result = await fc.rpc('preview', {
    tabId, changeId: hideAd.id, world: 'USER_SCRIPT',
    script: `mafw.css('h1 { color: rgb(255, 0, 0) }');`,
    check: { assert: [{ style: 'h1', prop: 'color', equals: 'rgb(255, 0, 0)' }, { visible: '#ad' }] },
  });
  assert.equal(result.status, 'pass', JSON.stringify(result));
  const failing = await fc.rpc('preview', {
    tabId, changeId: hideAd.id, script: '', check: { timeoutMs: 400, assert: [{ absent: 'h1' }] },
  });
  assert.equal(failing.status, 'fail');
  assert.equal(failing.failures[0].detail, '1 match');
  assert.equal(await evaluate(chrome.cdp, page.sessionId, 'getComputedStyle(document.getElementById("ad")).display'), 'none');
  assert.notEqual(await evaluate(chrome.cdp, page.sessionId, 'getComputedStyle(document.querySelector("h1")).color'), 'rgb(255, 0, 0)');
});

test('rpc: preview refuses excluded pages and incompatible script timing before changing the tab', async () => {
  const [{ tabId }] = await fc.rpc('tabs', { site: '127.0.0.1' });
  const options = { tabId, matches: [`${origin}/*`], check: { assert: [{ exists: 'h1' }] } };
  await assert.rejects(fc.rpc('preview', {
    ...options, excludeMatches: [`${origin}/*`], script: `mafw.css('h1 {color:red}');`,
  }), /not set to run on the preview page/);
  await assert.rejects(fc.rpc('preview', {
    ...options, runAt: 'document_start', script: "document.body.dataset.mafwPreview = 'test';",
  }), /cannot verify JavaScript/);
  assert.equal(await evaluate(chrome.cdp, page.sessionId, 'document.body.hasAttribute("data-mafw-preview")'), false);
});

test('mafw.el works in MAIN world under Trusted Types', async () => {
  const tt = await openPage(chrome.cdp, `${origin}/tt`);
  await fc.next('checkResult', m => m.result.url === `${origin}/tt`);
  const { tabId } = (await fc.rpc('tabs', {})).find((t) => t.url === `${origin}/tt`);
  const result = await fc.rpc('preview', {
    tabId, world: 'MAIN',
    script: `document.body.append(mafw.mark(mafw.el('<b class="x">hi</b>'), 'tt'));`,
    check: { assert: [{ visible: '[data-mafw=tt]' }, { text: 'b.x', includes: 'hi' }] },
  });
  assert.equal(result.status, 'pass', JSON.stringify(result));
  await tt.close();
});

test('extension messages: getState, pick, popup port, openPicker', async () => {
  const p = await openPage(chrome.cdp, `${origin}/msg`);
  await fc.next('checkResult', (m) => m.result.url === `${origin}/msg`);
  const tabId = (await fc.rpc('tabs', {})).find((t) => t.url === `${origin}/msg`).tabId;
  // Runs fn in a content-script (ISOLATED) world of the tab, like the picker does.
  const inTab = (fn, arg) => chrome.evalInWorker(`chrome.scripting.executeScript({ target: { tabId: ${tabId} },
    func: ${fn}, args: [${JSON.stringify(arg ?? null)}] }).then((r) => r[0].result)`);

  const st = await inTab((m) => chrome.runtime.sendMessage(m), { type: 'mafw/getState' });
  assert.equal(st.connected, true);
  assert.equal(st.userScriptsAvailable, true);
  assert.equal(st.tab.id, tabId);
  assert.ok(st.changes.some((c) => c.id === hideAd.id));

  const picked = inTab((m) => chrome.runtime.sendMessage(m), { type: 'mafw/pick', prompt: 'make it blue', elements: [{ selector: 'h1' }], page: { url: 'x' } });
  const pick = await fc.next('pick');
  assert.equal(pick.tabId, tabId);
  assert.equal(pick.prompt, 'make it blue');
  assert.equal(pick.changeId, null);
  assert.match(pick.screenshot, /^data:image\/png;base64,/);
  fc.send({ type: 'ack', reqId: pick.reqId, ok: true, jobId: 'job-9' });
  assert.deepEqual(await picked, { ok: true, jobId: 'job-9' });

  const portMessages = inTab(() => new Promise((resolve) => {
    const port = chrome.runtime.connect({ name: 'mafw-popup' });
    const got = [];
    port.onMessage.addListener((m) => { got.push(m.type === 'mafw/job' ? m.job.step : m.type); if (got.length === 2) { port.disconnect(); resolve(got); } });
  }));
  await new Promise((r) => setTimeout(r, 200));
  fc.send({ type: 'job', job: { id: 'job-9', kind: 'create', tabId, status: 'running', step: 'Reading the page' } });
  assert.deepEqual(await portMessages, ['mafw/state', 'Reading the page']);

  const patched = inTab((m) => chrome.runtime.sendMessage(m), { type: 'mafw/setChange', changeId: hideAd.id, patch: { repair: 'off' } });
  const set = await fc.next('setChange');
  assert.deepEqual(set.patch, { repair: 'off' });
  fc.send({ type: 'ack', reqId: set.reqId, ok: true });
  assert.deepEqual(await patched, { ok: true });
  const deleting = inTab((m) => chrome.runtime.sendMessage(m), { type: 'mafw/deleteChange', changeId: hideAd.id });
  const del = await fc.next('deleteChange');
  fc.send({ type: 'ack', reqId: del.reqId, ok: false, error: 'The agent is working on this change; cancel its job first, then delete' });
  assert.deepEqual(await deleting, { ok: false, error: 'The agent is working on this change; cancel its job first, then delete' });
  // A content script (the picker's world) cannot read the cached key.
  assert.equal(await inTab(() => chrome.storage?.session ? chrome.storage.session.get('companionKey').then(() => 'read', (e) => 'denied') : 'no api'), 'denied');

  assert.deepEqual(await inTab((m) => chrome.runtime.sendMessage(m), { type: 'mafw/openPicker' }), { ok: true });
  assert.equal(await inTab(() => typeof globalThis.__mafwPicker), 'object');
  await p.close();
});

test('check re-runs after SPA navigation', async () => {
  // A queued check from an earlier tab on / must not stand in for this navigation.
  page = await openPage(chrome.cdp, `${origin}/spa-start`);
  await fc.next('checkResult', (m) => m.result.changeId === hideAd.id && m.result.url === `${origin}/spa-start`);
  await evaluate(chrome.cdp, page.sessionId, 'history.pushState(null, "", "/next")');
  const again = await fc.next('checkResult', (m) => m.result.changeId === hideAd.id && m.result.url === `${origin}/next`);
  assert.equal(again.result.status, 'pass');
});

test('state diffs: disable one, bump another, unchanged stays', async () => {
  fc.send({ type: 'state', changes: [{ ...hideAd, version: 2, script: `mafw.css('#ad { display: none }');` , check: { assert: [{ hidden: '#ad' }] } }, { ...broken, enabled: false }], jobs: [], config: {} });
  const ids = await until(async () => { const i = await registeredIds(); return i.length === 2 && i; });
  assert.deepEqual(ids, ['mafw-127.0.0.1--hide-ad', 'mafw-check-127.0.0.1--hide-ad']);
  const code = await chrome.evalInWorker('chrome.userScripts.getScripts({ ids: ["mafw-check-127.0.0.1--hide-ad"] }).then((s) => s[0].js[0].code)');
  assert.match(code, /"version":2/);
});

test('a repair owns the active tab of a separate window until the job ends', async () => {
  // The preceding version change can be reloading a target when CDP lists it (empty URL).
  // Use Chrome tab IDs so the fixture really is gone before testing fallback resolution.
  await chrome.evalInWorker('chrome.tabs.query({}).then(ts => chrome.tabs.remove(ts.filter(t => t.url?.startsWith("http:")).map(t => t.id)))');
  assert.ok(await until(async () => (await fc.rpc('tabs', {})).length === 0));
  const job = { id: 'job-1', kind: 'repair', changeId: hideAd.id, tabId: 987654, url: `${origin}/job`, prompt: '', status: 'running', step: '' };
  fc.send({ type: 'state', changes: [{ ...hideAd, version: 2 }], jobs: [job], config: {} });
  const params = { tabId: job.tabId, jobId: job.id, url: job.url, selector:'h1' };
  const [q, html] = await Promise.all([fc.rpc('query', params), fc.rpc('html', params)]);
  assert.equal(q.count, 1);
  assert.match(html, /Hello/);
  const opened = await fc.rpc('tabs', {});
  assert.deepEqual(opened.map((t) => [t.url, t.active]), [[`${origin}/job`, true]]);
  const win = await chrome.evalInWorker(`chrome.tabs.get(${opened[0].tabId}).then(t => chrome.windows.get(t.windowId))`);
  assert.equal(win.type, 'popup');
  assert.equal((await fc.rpc('query', { tabId: 987654, selector: 'h1' })).count, 1); // reuses it
  assert.equal((await fc.rpc('tabs', {})).length, 1);
  fc.send({ type: 'job', job: { ...job, status: 'done' } });
  assert.ok(await until(async () => (await fc.rpc('tabs', {})).length === 0));
});

test('a stopped worker wakes on a check result, restores state and delivers it', async () => {
  const { targetInfos } = await chrome.cdp.send('Target.getTargets');
  const sw = targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(chrome.extensionId));
  await chrome.cdp.send('Target.closeTarget', { targetId: sw.targetId });
  assert.ok(await until(async () => !(await chrome.cdp.send('Target.getTargets')).targetInfos.some((t) => t.targetId === sw.targetId)));
  const p = await openPage(chrome.cdp, `${origin}/wake`);
  const res = await fc.next('checkResult', (m) => m.result.url === `${origin}/wake`);
  assert.equal(res.result.status, 'pass');
  await p.close();
});

test('a listener that cannot prove the key gets ignored, whatever it sends', async () => {
  const impostor = await startFakeCompanion({ token: 'c'.repeat(64), impostor: true });
  try {
    await chrome.evalInWorker(`chrome.storage.local.set({ port: ${impostor.port} })`);
    await impostor.next('hello'); // it got our proof (useless to it: bound to its nonce and port)
    await new Promise((r) => setTimeout(r, 800));
    const ids = await registeredIds();
    assert.ok(!ids.some((id) => id.includes('evil')), `registered ${ids}`);
    const st = await chrome.evalInWorker('chrome.storage.local.get("state").then((r) => r.state.changes.map((c) => c.id))');
    assert.ok(!st.includes('evil--all'), `state ${st}`);
    assert.ok(!impostor.received.some((m) => m.type === 'rpcResult'), 'no RPC answered');
  } finally {
    impostor.close();
    await chrome.evalInWorker(`chrome.storage.local.set({ port: ${fc.port} })`);
  }
});

test('extension reload restores cleared user scripts and reconnects', async () => {
  const ids = await registeredIds();
  assert.ok(ids.length > 0);
  // The command-line load works with Developer mode off, but Chrome disables
  // an unpacked extension on reload unless this matches a real user's setup.
  const settings = await openPage(chrome.cdp, 'chrome://extensions');
  try {
    assert.ok(await until(() => evaluate(chrome.cdp, settings.sessionId, '!!chrome.developerPrivate').catch(() => false)));
    await evaluate(chrome.cdp, settings.sessionId, 'chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true})');
  } finally { await settings.close(); }
  await new Promise(resolve => setTimeout(resolve, 400));
  const count = fc.received.filter(m => m.type === 'hello').length;
  const profileId = await chrome.evalInWorker('chrome.storage.local.get("profileId").then(r => r.profileId)');
  await chrome.evalInWorker('chrome.userScripts.unregister().then(() => { setTimeout(() => chrome.runtime.reload(), 100); })');
  assert.ok(await until(() => fc.received.filter(m => m.type === 'hello').length > count, 12000), 'new worker connects');
  assert.equal(fc.received.filter(m => m.type === 'hello').at(-1).profileId, profileId, 'same profile on reload');
  assert.deepEqual(await until(async () => {
    const current = await registeredIds();
    return current.length === ids.length && current;
  }), ids);
});
