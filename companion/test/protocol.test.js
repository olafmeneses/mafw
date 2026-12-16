import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome, startTestDaemon, connectExt, passResult, http, waitFor } from './helpers.js';

const home = tempHome({ jobTimeoutMs: 20000 });
let daemon;
let token;
const page = { url: 'https://www.example.com/news', title: 'News', lang: 'en', viewport: { w: 1280, h: 800 }, skeleton: '<main><div class="ad">Buy</div></main>' };
const element = { selector: 'div.ad', altSelectors: [], label: 'div.ad', tag: 'div', text: 'Buy', outerHTML: '<div class="ad">Buy</div>', ancestors: ['main'], rect: { x: 0, y: 0, width: 300, height: 100 }, styles: { display: 'block' } };

before(async () => {
  daemon = await startTestDaemon();
  token = fs.readFileSync(path.join(home, 'token'), 'utf8').trim();
});
after(() => daemon.close());

test('health needs no token; the API does', async () => {
  const h = await (await fetch(`http://127.0.0.1:${daemon.port}/health`)).json();
  assert.equal(h.ok, true);
  assert.equal(h.extConnected, false);
  assert.equal((await http(daemon.port, 'wrong', 'GET', '/changes')).status, 401);
  assert.equal((await http(daemon.port, token, 'GET', '/changes')).status, 200);
  assert.equal(fs.statSync(path.join(home, 'token')).mode & 0o777, 0o600);
});

test('rejects a non-extension Origin before any handshake', async () => {
  await assert.rejects(connectExt(daemon.port, { origin: 'https://evil.example' }), { status: 403 });
  await assert.rejects(connectExt(daemon.port, { origin: `chrome-extension://${'b'.repeat(32)}` }), { status: 403 });
});

test('handshake: a good proof gets welcome and state, and the companion proves itself', async () => {
  const ext = await connectExt(daemon.port); // resolves only after checking the welcome proof
  const state = await ext.next('state');
  assert.deepEqual(state.changes, []);
  assert.deepEqual(state.config, { agent: 'testfake', defaultRepair: 'ask', model: 'testfake',
    models: [{ id: 'testfake', label: 'testfake', note: null }, ...state.config.models.slice(1)] });
  assert.equal(state.config.models.length, 1, 'no invented providers in a custom installation');
  assert.deepEqual(Object.keys(state.costs).sort(), ['runs', 'runsToday', 'runsWeek', 'today', 'total', 'unpriced', 'unpricedToday', 'unpricedWeek', 'week']);
  assert.equal(JSON.stringify(ext.challenge).includes(token), false, 'the token never goes over the socket');
  ext.send({ type: 'ping' });
  await ext.next('pong');
  assert.equal((await (await fetch(`http://127.0.0.1:${daemon.port}/health`)).json()).extConnected, true);
  ext.close();
});

test('handshake: a forged Origin with a bad or no proof gets nothing but the challenge', async () => {
  // Any local process can send the extension's Origin header; without the token it gets nowhere.
  const bad = await connectExt(daemon.port, { proof: 'bad' });
  assert.equal(await bad.closed, 4401);
  assert.deepEqual(bad.received.map((m) => m.type), ['challenge']);

  const wrongKey = await connectExt(daemon.port, { proof: 'good', token: 'x'.repeat(64) }).catch((err) => err);
  assert.ok(wrongKey instanceof Error);

  const silent = await connectExt(daemon.port, { proof: 'none' });
  // Messages before the proof are not handled: no state, no ack, no job.
  silent.send({ type: 'pick', reqId: 'r1', prompt: 'hide this', url: page.url, title: page.title, elements: [element] });
  assert.equal(await silent.closed, 4401);
  assert.deepEqual(silent.received.map((m) => m.type), ['challenge']);
  assert.equal((await http(daemon.port, token, 'GET', '/changes')).body.length, 0, 'nothing was created');
});

test('handshake: an unauthenticated socket is closed after 5 s', async () => {
  const silent = await connectExt(daemon.port, { proof: 'none' });
  const t0 = Date.now();
  assert.equal(await silent.closed, 4401);
  const ms = Date.now() - t0;
  assert.ok(ms > 4500 && ms < 7000, `closed after ${ms} ms`);
  assert.deepEqual(silent.received.map((m) => m.type), ['challenge']);
});

async function seedChange(url) {
  const {createChange} = await import('../src/store.js');
  const {siteFromUrl, originPattern} = await import('../src/ids.js');
  const change = createChange({site:siteFromUrl(url), meta:{name:'Hide Buy',matches:[originPattern(url)],
    excludeMatches:[],world:'USER_SCRIPT',runAt:'document_start'}, script:'mafw.css("div.ad { display: none !important; }");\n',
    check:{assert:[{hidden:'div.ad'}]}, prompt:'Hide Buy',source:'agent',repair:'ask'});
  daemon.engine.flushState();
  return {changeId:change.id};
}

test('the removed instant command is refused, existing changes still report checks and can be disabled', async () => {
  const ext = await connectExt(daemon.port);
  await ext.next('state');
  assert.equal((await ext.request({type:'instant',kind:'hide',url:page.url,elements:[element]})).ok,false);
  await seedChange(page.url);
  const state = await ext.next('state', (s) => s.changes.length === 1);
  const c = state.changes[0];
  assert.equal(c.source, 'agent');
  assert.deepEqual(c.matches, ['https://www.example.com/*']);
  assert.equal(c.script, 'mafw.css("div.ad { display: none !important; }");\n');
  assert.deepEqual(c.check, { assert: [{ hidden: 'div.ad' }] });
  assert.equal(c.status, 'unknown');

  ext.send({ type: 'checkResult', tabId: 1, result: { changeId: c.id, version: 1, url: page.url, status: 'pass', failures: [] } });
  const after = await ext.next('state', (s) => s.changes[0]?.status === 'ok');
  assert.equal(after.changes[0].lastResult.status, 'pass');

  assert.equal((await ext.request({ type: 'setChange', changeId: c.id, patch: { enabled: false } })).ok, true);
  await ext.next('state', (s) => s.changes[0]?.status === 'off');
  assert.equal((await ext.request({ type: 'deleteChange', changeId: c.id })).ok, true);
  await ext.next('state', (s) => s.changes.length === 0);
  assert.equal((await ext.request({ type: 'deleteChange', changeId: c.id })).ok, false);
  ext.close();
});

test('pick runs a whole job: agent drafts, previews over RPC, done, commit, undo', async () => {
  const ext = await connectExt(daemon.port, { onRpc: (method, params) => (method === 'preview' ? passResult(params) : {}) });
  await ext.next('state');
  const ack = await ext.request({ type: 'pick', tabId: 7, url: page.url, title: page.title, prompt: 'hide the ad box', elements: [element], page, screenshot: null, changeId: null });
  assert.equal(ack.ok, true, ack.error);
  const done = await ext.next('job', (m) => m.job.id === ack.jobId && ['done', 'failed'].includes(m.job.status), 15000);
  assert.equal(done.job.status, 'done', done.job.error);
  assert.equal(done.job.summary, 'Hid the ads');
  assert.equal(done.job.changeId, 'example.com--hide-ads');
  assert.equal(done.job.version, 1);

  const preview = ext.rpcs.find((r) => r.method === 'preview');
  assert.equal(preview.params.tabId, 7);
  assert.equal(preview.params.jobId, ack.jobId);
  assert.match(preview.params.script, /mafw\.css/);
  assert.deepEqual(preview.params.check, { assert: [{ hidden: '.ad' }] });
  assert.deepEqual(preview.params.matches, ['https://www.example.com/*']);
  assert.deepEqual(preview.params.excludeMatches, []);
  assert.equal(preview.params.runAt, 'document_idle');

  const dir = path.join(home, 'jobs', ack.jobId);
  for (const f of ['job.json', 'context.json', 'prompt.md', 'log.jsonl', 'draft/script.js']) assert.ok(fs.existsSync(path.join(dir, f)), f);
  assert.equal(fs.readFileSync(path.join(dir, 'received-prompt.md'), 'utf8'), fs.readFileSync(path.join(dir, 'prompt.md'), 'utf8'), 'prompt on stdin');

  const steps = [];
  for (const m of ext.received.filter((m) => m.type === 'job' && m.job.id === ack.jobId)) if (m.job.step) steps.push(m.job.step);
  assert.ok(steps.includes('Writing the change'), steps.join(', '));
  assert.ok(steps.includes('Checking it works'), steps.join(', '));
  assert.ok(steps.every((s) => !s.includes('{')), 'steps are never JSON');

  const state = await ext.next('state', (s) => s.changes.some((c) => c.id === 'example.com--hide-ads' && c.status === 'ok'));
  assert.ok(state.jobs.some((j) => j.id === ack.jobId));

  const undo = await ext.request({ type: 'undo', jobId: ack.jobId });
  assert.equal(undo.ok, true, undo.error);
  await ext.next('state', (s) => !s.changes.some((c) => c.id === 'example.com--hide-ads'));
  ext.close();
});

test('visual preview saves a screenshot only after the draft passes', async () => {
  const ext = await connectExt(daemon.port, { onRpc: (method, params) => method === 'preview' ? passResult(params) :
    { dataUrl: 'data:image/png;base64,iVBORw0KGgo=' } });
  try {
    await ext.next('state');
    process.env.FAKE_MODE = 'visual';
    const ack = await ext.request({ type: 'pick', tabId: 7, url: 'https://visual.example/', prompt: 'hide ads', elements: [], page });
    const { job } = await ext.next('job', m => m.job.id === ack.jobId && ['done', 'failed'].includes(m.job.status), 15000);
    assert.equal(job.status, 'done', job.error);
    assert.equal(job.visualChecked, true);
    assert.equal(ext.rpcs[0].params.visual, true);
    const image = await ext.request({type:'previewImage', jobId:job.id, tabId:7});
    assert.equal(image.image, passResult({visual:true}).image);
    assert.equal((await ext.request({type:'previewImage', jobId:job.id, tabId:8})).ok, false);
    await ext.request({ type:'undo', jobId:job.id });
  } finally { delete process.env.FAKE_MODE; ext.close(); }
});

test('the cost that arrives after `mafw done` reaches the job, the ledger and the state', async () => {
  const ledgerFor = (jobId) => {
    let text = '';
    try { text = fs.readFileSync(path.join(home, 'ledger.jsonl'), 'utf8'); } catch { /* none yet */ }
    return text.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.jobId === jobId);
  };
  const ext = await connectExt(daemon.port, { onRpc: (method, params) => (method === 'preview' ? passResult(params) : {}) });
  await ext.next('state');
  const ack = await ext.request({ type: 'pick', tabId: 7, url: 'https://cost.example/', prompt: 'hide the ad box', elements: [element], page });
  // The fake agent behaves like Claude: `result` (with total_cost_usd) only after `mafw done` returned.
  const done = await ext.next('job', (m) => m.job.id === ack.jobId && m.job.status === 'done', 15000);
  assert.equal(done.job.costUsd, null, 'no cost yet when the job is done');
  assert.deepEqual(ledgerFor(ack.jobId), [], 'the ledger waits for the agent to exit');
  const costed = await ext.next('job', (m) => m.job.id === ack.jobId && m.job.costUsd != null, 5000);
  assert.equal(costed.job.status, 'done');
  assert.equal(costed.job.costUsd, 0.0456);
  const entries = await waitFor(() => { const e = ledgerFor(ack.jobId); return e.length && e; });
  assert.equal(entries.length, 1, 'one ledger line per run');
  assert.equal(entries[0].usd, 0.0456);
  assert.equal(entries[0].status, 'done');
  const st = await ext.next('state', (s) => s.changes.some((c) => c.id === done.job.changeId && c.costUsd === 0.0456));
  assert.ok(st.costs.today >= 0.0456);

  // An agent that never exits after done is killed after doneGraceMs; its line is written then.
  const cfgFile = path.join(home, 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, doneGraceMs: 300 }));
  process.env.FAKE_MODE = 'linger';
  try {
    const ack2 = await ext.request({ type: 'pick', tabId: 7, url: 'https://linger.example/', prompt: 'hide the ad box', elements: [element], page });
    await ext.next('job', (m) => m.job.id === ack2.jobId && m.job.status === 'done', 15000);
    const e2 = await waitFor(() => { const e = ledgerFor(ack2.jobId); return e.length && e; }, 5000);
    assert.equal(e2.length, 1);
    assert.equal(e2[0].usd, null);
  } finally {
    delete process.env.FAKE_MODE;
    fs.writeFileSync(cfgFile, JSON.stringify(cfg));
    ext.close();
  }
});

test('edit job starts from the current files and commits a new version', async () => {
  const ext = await connectExt(daemon.port, { onRpc: (method, params) => (method === 'preview' ? passResult(params) : {}) });
  await ext.next('state');
  const created = await seedChange(page.url);
  process.env.FAKE_MODE = 'nodone';
  try {
    const ack = await ext.request({ type: 'pick', tabId: 7, url: page.url, prompt: 'also hide it on print', elements: [element], page, changeId: created.changeId });
    const job = await ext.next('job', (m) => m.job.id === ack.jobId && ['done', 'failed'].includes(m.job.status), 15000);
    assert.equal(job.job.status, 'done', job.job.error);
    assert.equal(job.job.kind, 'edit');
    assert.equal(job.job.baseVersion, 1);
    assert.equal(job.job.version, 2);
    const timeline = await ext.request({type:'history', changeId:created.changeId});
    assert.deepEqual(timeline.history.map(v => v.prompt), ['Hide Buy', 'also hide it on print']);
    assert.equal(timeline.history[1].costUsd, .0123);
    assert.ok(timeline.history.every(v => !('script' in v) && !('check' in v)));
    assert.equal(job.job.summary, 'Hid the ad box.', 'summary from the agent’s last message');
    const prompt = fs.readFileSync(path.join(home, 'jobs', ack.jobId, 'prompt.md'), 'utf8');
    assert.match(prompt, /Change to update/);
    assert.equal(job.job.costUsd, 0.0123, 'cost from the agent result');
    assert.deepEqual(job.job.tokens, { input: 1000, output: 50 });
    const st = await ext.next('state', (s) => s.changes.some((c) => c.id === created.changeId && c.costUsd != null));
    assert.equal(st.changes.find((c) => c.id === created.changeId).costUsd, 0.0123);
    assert.ok(st.costs.today >= 0.0123);
    // A follow-up turn sees what was asked before.
    const ack2 = await ext.request({ type: 'pick', tabId: 7, url: page.url, prompt: 'and make it blue', elements: [element], page, changeId: created.changeId });
    const job2 = await ext.next('job', (m) => m.job.id === ack2.jobId && ['done', 'failed'].includes(m.job.status), 15000);
    assert.match(fs.readFileSync(path.join(home, 'jobs', ack2.jobId, 'prompt.md'), 'utf8'), /Earlier requests on this change[\s\S]*"also hide it on print"/);
    assert.equal(job2.job.status, 'failed', 'same files twice: no change');
    const c = await http(daemon.port, token, 'GET', `/changes/${created.changeId}`);
    assert.equal(c.body.version, 2);
    assert.deepEqual(c.body.versions, [1, 2]);
    assert.equal(c.body.name, 'Hide ads');
    assert.equal((await ext.request({ type: 'revert', changeId: created.changeId, version: 1 })).ok, true);
    assert.equal((await http(daemon.port, token, 'GET', `/changes/${created.changeId}`)).body.version, 3);
    const restored = await ext.request({type:'history', changeId:created.changeId});
    assert.equal(restored.history.at(-1).restoredFrom, 1);
    assert.equal(restored.history.at(-1).prompt, null);
  } finally {
    delete process.env.FAKE_MODE;
    ext.close();
  }
});

test('a job fails honestly: bad draft, agent wrote nothing, failing check', async () => {
  let status = 'fail';
  const ext = await connectExt(daemon.port, {
    onRpc: (method, params) => (method === 'preview' ? passResult(params, status, { failures: [{ index: 0, assertion: { hidden: '.ad' }, detail: '1 visible match' }] }) : { ok: true }),
  });
  await ext.next('state');
  const run = async (mode) => {
    process.env.FAKE_MODE = mode;
    const ack = await ext.request({ type: 'pick', tabId: 7, url: page.url, prompt: `try ${mode}`, elements: [element], page });
    return (await ext.next('job', (m) => m.job.id === ack.jobId && ['done', 'failed'].includes(m.job.status), 15000)).job;
  };
  try {
    assert.match((await run('syntax')).error, /draft\/script\.js: SyntaxError/);
    assert.match((await run('nothing')).error, /exited with code 3|without writing/);
    const failed = await run('nodone');
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /Check fails: hidden "\.ad" → 1 visible match/);
    const list = await http(daemon.port, token, 'GET', '/changes');
    assert.ok(!list.body.some((c) => c.prompt?.startsWith('try')), 'nothing committed');
  } finally {
    delete process.env.FAKE_MODE;
    ext.close();
  }
});

test('an agent stopped by the sandbox gets one retry that knows why', async () => {
  const ext = await connectExt(daemon.port, { onRpc: (method, params) => (method === 'preview' ? passResult(params) : { ok: true }) });
  await ext.next('state');
  const run = async (mode) => {
    process.env.FAKE_MODE = mode;
    const ack = await ext.request({ type: 'pick', tabId: 7, url: page.url, prompt: `retry ${mode}`, elements: [element], page });
    return (await ext.next('job', (m) => m.job.id === ack.jobId && ['done', 'failed'].includes(m.job.status), 15000)).job;
  };
  try {
    const ok = await run('denied');
    assert.equal(ok.status, 'done', ok.error);
    const sent = fs.readFileSync(path.join(home, 'jobs', ok.id, 'received-prompt.md'), 'utf8');
    assert.match(sent, /^A previous attempt[\s\S]*cat > draft\/script\.js[\s\S]*Write tool/);
    await http(daemon.port, token, 'DELETE', `/changes/${ok.changeId}`);
    const bad = await run('denied-always');
    assert.equal(bad.status, 'failed');
    assert.match(bad.error, /without writing/);
  } finally {
    delete process.env.FAKE_MODE;
    ext.close();
  }
});

test('cancel kills the agent; a dead extension fails RPCs fast', async () => {
  const ext = await connectExt(daemon.port, { onRpc: () => new Promise(() => {}) });
  await ext.next('state');
  process.env.FAKE_MODE = 'sleep';
  try {
    const ack = await ext.request({ type: 'pick', tabId: 7, url: page.url, prompt: 'wait', elements: [element], page });
    await ext.next('job', (m) => m.job.id === ack.jobId && m.job.step === 'Starting');
    assert.equal((await ext.request({ type: 'cancelJob', jobId: ack.jobId })).ok, true);
    await ext.next('job', (m) => m.job.id === ack.jobId && m.job.status === 'cancelled');
  } finally {
    delete process.env.FAKE_MODE;
  }

  // An RPC in flight when the extension goes away is rejected at once.
  const pending = http(daemon.port, token, 'POST', '/rpc', { method: 'query', params: { tabId: 1, selector: 'a' } });
  await waitFor(() => ext.rpcs.length);
  const t0 = Date.now();
  ext.ws.terminate();
  const res = await pending;
  assert.equal(res.status, 502);
  assert.match(res.body.error, /disconnected/);
  assert.ok(Date.now() - t0 < 1000);
  await waitFor(async () => !(await (await fetch(`http://127.0.0.1:${daemon.port}/health`)).json()).extConnected);
  const none = await http(daemon.port, token, 'POST', '/rpc', { method: 'tabs', params: {} });
  assert.match(none.body.error, /not connected/);
});

test('job timeout kills the agent process group', async () => {
  const { loadConfig } = await import('../src/config.js');
  const cfgFile = path.join(home, 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, jobTimeoutMs: 800 }));
  assert.equal(loadConfig().jobTimeoutMs, 800);
  const ext = await connectExt(daemon.port);
  await ext.next('state');
  process.env.FAKE_MODE = 'sleep';
  try {
    const ack = await ext.request({ type: 'pick', tabId: 7, url: page.url, prompt: 'slow', elements: [element], page });
    const job = await ext.next('job', (m) => m.job.id === ack.jobId && m.job.status === 'failed', 5000);
    assert.match(job.job.error, /Timed out/);
  } finally {
    delete process.env.FAKE_MODE;
    fs.writeFileSync(cfgFile, JSON.stringify(cfg));
    ext.close();
  }
});

test('an edit that changes nothing fails; a missing agent command fails clearly', async () => {
  const ext = await connectExt(daemon.port, { onRpc: (method, params) => (method === 'preview' ? passResult(params) : {}) });
  await ext.next('state');
  const created = await seedChange('https://noop.example/');
  process.env.FAKE_MODE = 'noop';
  const cfgFile = path.join(home, 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  try {
    const ack = await ext.request({ type: 'pick', tabId: 7, url: 'https://noop.example/', prompt: 'do nothing', elements: [element], page, changeId: created.changeId });
    const job = await ext.next('job', (m) => m.job.id === ack.jobId && ['done', 'failed'].includes(m.job.status), 15000);
    assert.equal(job.job.error, 'The agent made no change');
    assert.equal((await http(daemon.port, token, 'GET', `/changes/${created.changeId}`)).body.version, 1);

    fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, agent: 'ghost', agents: { ghost: { command: '/nonexistent/ghost-agent' } } }));
    const ack2 = await ext.request({ type: 'pick', tabId: 7, url: 'https://noop.example/', prompt: 'x', elements: [element], page, changeId: created.changeId });
    const job2 = await ext.next('job', (m) => m.job.id === ack2.jobId && ['done', 'failed'].includes(m.job.status), 15000);
    assert.equal(job2.job.error, 'Agent command not found: /nonexistent/ghost-agent');
  } finally {
    delete process.env.FAKE_MODE;
    fs.writeFileSync(cfgFile, JSON.stringify(cfg));
    ext.close();
  }
});

test('an agent gets a job token: its own tab, preview and done, nothing else; revoked when the job ends', async () => {
  const seen = [];
  const ext = await connectExt(daemon.port, { onRpc: (method, params) => { seen.push({ method, params }); return method === 'preview' ? passResult(params) : { count: 0, items: [] }; } });
  await ext.next('state');
  process.env.FAKE_MODE = 'probe';
  try {
    const ack = await ext.request({ type: 'pick', tabId: 7, url: page.url, prompt: 'probe the token', elements: [element], page });
    const job = (await ext.next('job', (m) => m.job.id === ack.jobId && ['done', 'failed'].includes(m.job.status), 15000)).job;
    assert.equal(job.status, 'done', job.error);
    const probe = JSON.parse(fs.readFileSync(path.join(home, 'jobs', job.id, 'probe.json'), 'utf8'));
    assert.notEqual(probe.token, token, 'the master token never reaches the agent');
    assert.deepEqual(
      { changes: probe.changes, jobs: probe.jobs, tabs: probe.tabs, preview: probe.preview, otherTab: probe.otherTab, otherJob: probe.otherJob },
      { changes: 403, jobs: 403, tabs: 403, preview: 403, otherTab: 403, otherJob: 403 },
    );
    assert.equal(probe.ownTab, 200);
    const query = seen.find((r) => r.method === 'query');
    assert.deepEqual([query.params.tabId, query.params.url, query.params.changeId], [7, page.url, null], 'pinned to the job, whatever the agent passed');
    assert.equal(probe.cliLs, 2, 'mafw ls is refused inside a job');
    // The job is over: its token is dead.
    const after = await http(daemon.port, probe.token, 'POST', '/rpc', { method: 'query', params: { selector: 'a' } });
    assert.equal(after.status, 401);
    // The master token may still pin RPCs to a job, but not to another tab than the job's.
    const other = await http(daemon.port, token, 'POST', '/rpc', { method: 'query', params: { tabId: 999, selector: 'a' } }, { 'x-mafw-job': job.id });
    assert.equal(other.status, 403);
  } finally {
    delete process.env.FAKE_MODE;
    ext.close();
  }
});

test('delete, revert and save are refused while an agent works on that change', async () => {
  const ext = await connectExt(daemon.port, { onRpc: (method, params) => (method === 'preview' ? passResult(params) : {}) });
  await ext.next('state');
  const created = await seedChange('https://busy.example/');
  process.env.FAKE_MODE = 'sleep';
  try {
    const ack = await ext.request({ type: 'pick', tabId: 7, url: 'https://busy.example/', prompt: 'slow edit', elements: [element], page, changeId: created.changeId });
    await ext.next('job', (m) => m.job.id === ack.jobId && m.job.status === 'running');
    const del = await ext.request({ type: 'deleteChange', changeId: created.changeId });
    assert.equal(del.ok, false);
    assert.match(del.error, /agent is working on this change; cancel its job first/);
    assert.equal((await ext.request({ type: 'revert', changeId: created.changeId, version: 1 })).ok, false);
    const save = await http(daemon.port, token, 'POST', '/changes', { id: created.changeId, script: 'mafw.css("x{}")', check: { assert: [{ exists: 'html' }] } });
    assert.equal(save.status, 409);
    assert.equal((await http(daemon.port, token, 'DELETE', `/changes/${created.changeId}`)).status, 409);
    assert.equal((await ext.request({ type: 'cancelJob', jobId: ack.jobId })).ok, true);
    await ext.next('job', (m) => m.job.id === ack.jobId && m.job.status === 'cancelled');
    assert.equal((await ext.request({ type: 'deleteChange', changeId: created.changeId })).ok, true);
  } finally {
    delete process.env.FAKE_MODE;
    ext.close();
  }
});

test('old job dirs are pruned to the newest 100; active ones are kept', async () => {
  const { JobManager } = await import('../src/jobs.js');
  const dir = path.join(home, 'jobs');
  const mk = (id, status) => {
    fs.mkdirSync(path.join(dir, id), { recursive: true });
    fs.writeFileSync(path.join(dir, id, 'job.json'), JSON.stringify({ id, status, kind: 'create' }));
  };
  mk('19990101-000000-aaaa', 'awaiting_approval'); // oldest of all, but waiting for the user
  for (let i = 0; i < 120; i++) mk(`19990102-${String(i).padStart(6, '0')}-bbbb`, 'done');
  const jm = new JobManager({ hub: daemon.engine.hub, results: new Map(), env: {} });
  jm.load();
  const left = fs.readdirSync(dir);
  assert.ok(left.includes('19990101-000000-aaaa'), 'awaiting job kept');
  assert.ok(!left.includes('19990102-000000-bbbb'), 'oldest finished job pruned');
  assert.equal(left.filter((id) => id !== '19990101-000000-aaaa').length, 100);
});

test('undo walks back through restored turns and stops at an unrelated revert', async () => {
  const ext = await connectExt(daemon.port, {onRpc:(method, params) => passResult(params)});
  await ext.next('state');
  async function turn(changeId) {
    const ack = await ext.request({type:'pick',tabId:7,url:'https://undo.example/',title:page.title,prompt:'hide the ad box',elements:[element],page,changeId});
    const {job} = await ext.next('job', m => m.job.id === ack.jobId && ['done','failed'].includes(m.job.status),15000);
    assert.equal(job.status,'done',job.error);
    return job;
  }
  try {
    const first = await turn();
    process.env.FAKE_MODE = 'repair';
    const second = await turn(first.changeId);
    delete process.env.FAKE_MODE;
    const third = await turn(first.changeId);
    for (const job of [third,second]) {
      const undo = await ext.request({type:'undo',jobId:job.id});
      assert.equal(undo.ok,true,undo.error);
    }
    const revert = await ext.request({type:'revert',changeId:first.changeId,version:2});
    assert.equal(revert.ok,true);
    const stale = await ext.request({type:'undo',jobId:first.id});
    assert.equal(stale.ok,false);
    await ext.request({type:'deleteChange',changeId:first.changeId});
  } finally { delete process.env.FAKE_MODE; ext.close(); }
});

test('done requires the last passing visual preview of these files or an explicit nonvisual reason', async () => {
  let capture = true;
  process.env.FAKE_MODE = 'sleep';
  const ext = await connectExt(daemon.port, { onRpc: (_, params) => passResult(params, 'pass', capture ? {} : {image:null}) });
  const start = async () => {
    const {jobId:id} = await ext.request({type:'pick', tabId:17, url:page.url, prompt:'check this draft'});
    await ext.next('job', m => m.job.id === id && m.job.status === 'running');
    const dir = path.join(home, 'jobs', id, 'draft');
    const write = (name, value) => fs.writeFileSync(path.join(dir,name), value);
    write('script.js', 'void 0;');
    write('check.json', JSON.stringify({assert:[{exists:'body'}]}));
    const post = (action, data) => http(daemon.port, token, 'POST', '/jobs/'+id+'/'+action, data);
    return { id, write, preview:(visual=true)=>post('preview',{visual}), done:()=>post('done',{}) };
  };
  try {
    const j = await start();
    j.write('change.json', JSON.stringify({matches:['<all_urls>']}));
    assert.match((await j.preview()).body.error, /cannot widen/);
    j.write('change.json', JSON.stringify({matches:[`${new URL(page.url).origin}/*`]}));
    assert.equal((await j.done()).status,409);
    assert.equal((await j.preview()).status,200);
    j.write('script.js','void 1;');
    assert.equal((await j.done()).status,409);
    await j.preview();
    j.write('script.js','void 2;');
    j.write('script.js','void 1;');
    assert.equal((await j.done()).status,409);
    await j.preview();
    await j.preview(false);
    assert.equal((await j.done()).status,409);
    capture = false;
    assert.equal((await j.preview()).status,409);
    assert.equal((await j.done()).status,409);
    capture = true;
    await j.preview();
    assert.equal((await j.done()).body.ok,true);
    await ext.request({type:'undo',jobId:j.id});
    const k = await start();
    k.write('change.json', '{"nonvisualReason":"  "}');
    await k.preview(false);
    assert.equal((await k.done()).status,409);
    k.write('change.json', '{"nonvisualReason":"Keyboard binding with no page changes"}');
    assert.equal((await k.done()).status,409);
    await k.preview(false);
    assert.equal((await k.done()).body.ok,true);
    await ext.request({type:'undo',jobId:k.id});
  } finally { delete process.env.FAKE_MODE; ext.close(); }
});
