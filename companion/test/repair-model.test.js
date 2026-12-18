import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FAKE_AGENT, tempHome, startTestDaemon, connectExt, passResult, waitFor } from './helpers.js';
import * as store from '../src/store.js';

const home = tempHome({
  agent: 'routeB',
  model: 'route-b',
  agents: {
    routeA: { command: process.execPath, args: [FAKE_AGENT, 'provider-a'] },
    routeB: { command: process.execPath, args: [FAKE_AGENT, 'provider-b'] },
  },
  models: { custom: [
    { id: 'route-a', agent: 'routeA', model: 'alpha', label: 'Alpha', efforts: ['low', 'high'], effort: 'low' },
    { id: 'route-b', agent: 'routeB', model: 'beta', label: 'Beta' },
  ] },
});
const url = 'https://news.example/today';
let daemon, ext;

before(async () => {
  daemon = await startTestDaemon();
  ext = await connectExt(daemon.port, {
    onRpc(method, params) {
      if (method === 'preview') return passResult(params);
      if (method === 'html') return '<main><div class="ad-new">Buy</div></main>';
      if (method === 'query') return { count: 0, items: [] };
      return { ok: true };
    },
  });
  await ext.next('state');
});
after(async () => {
  ext?.close();
  await daemon?.close();
});

const settled = pred => ext.next('job', ({ job }) =>
  ['done', 'failed', 'awaiting_approval'].includes(job.status) && pred(job), 15000).then(({ job }) => job);
const calledProvider = job => fs.readFileSync(path.join(home, 'jobs', job.id, 'called-provider.txt'), 'utf8');
const changeState = (id, pred) => ext.next('state', s => s.changes.some(c => c.id === id && pred(c))).then(s => s.changes.find(c => c.id === id));

async function create(model) {
  process.env.FAKE_MODE = 'done';
  const pick = await ext.request({ type: 'pick', url, tabId: 3, prompt: 'Hide the ad', model, effort: 'high' });
  assert.equal(pick.ok, true, pick.error);
  const job = await settled(j => j.id === pick.jobId);
  assert.equal(job.status, 'done', job.error);
  return store.getChange(job.changeId).change;
}

function checkFailure(change) {
  return ext.request({ type: 'checkResult', tabId: 3, result: {
    url, changeId: change.id, version: change.version, status: 'fail',
    failures: [{ assertion: { hidden: '.ad' }, detail: 'Moved to .ad-new' }],
  } });
}

test('the automatic check and Repair now both run the saved model, not the global model', async () => {
  const automatic = await create('route-a');
  const manual = await create('route-a');
  assert.equal(daemon.engine.state().config.model, 'route-b');
  assert.equal(automatic.repairModel.id, 'route-a');
  assert.equal(automatic.repairModel.effort, 'high');

  process.env.FAKE_MODE = 'repair';
  store.patchChange(automatic.id, { repair: 'ask' });
  await checkFailure(automatic);
  const autoJob = await settled(j => j.changeId === automatic.id && j.kind === 'repair');
  assert.equal(autoJob.status, 'awaiting_approval', autoJob.error);
  assert.equal(autoJob.model, 'route-a');
  assert.equal(calledProvider(autoJob), 'provider-a');
  assert.equal(store.getChange(automatic.id).change.version, 1, 'Ask has spent a turn but not applied the draft');

  const ack = await ext.request({ type: 'repairNow', changeId: manual.id, tabId: 3 });
  assert.equal(ack.ok, true, ack.error);
  const manualJob = await settled(j => j.id === ack.jobId);
  assert.equal(manualJob.status, 'awaiting_approval', manualJob.error);
  assert.equal(manualJob.model, 'route-a');
  assert.equal(calledProvider(manualJob), 'provider-a');
});

test('legacy changes and unavailable saved models pause before sending any browser context', async () => {
  const unavailable = await create('route-a');
  const legacy = store.createChange({
    site: unavailable.site, meta: { ...unavailable, name: 'Legacy change' },
    script: "mafw.css('.ad{display:none}');", check: { assert: [{ hidden: '.ad' }] },
    prompt: 'Hide the ad', source: 'agent', repair: 'ask',
  });
  assert.equal((await ext.request({ type: 'models', action: 'visibility', id: 'route-a', hidden: true })).ok, true);
  process.env.FAKE_MODE = 'repair';
  const rpcs = ext.rpcs.length;
  for (const [change, issue] of [[legacy, /choose a repair model in History/i], [unavailable, /Alpha is unavailable/i]]) {
    await checkFailure(change);
    const broken = await changeState(change.id, c => c.status === 'broken');
    assert.match(broken.repairIssue, issue);
    const ack = await ext.request({ type: 'repairNow', changeId: change.id, tabId: 3 });
    assert.equal(ack.ok, false);
    assert.match(ack.error, issue);
    assert.ok(!daemon.engine.jobs.list().some(j => j.changeId === change.id && j.kind === 'repair'));
  }
  assert.equal(ext.rpcs.length, rpcs, 'no repair read the page');

  const selected = await ext.request({ type: 'setRepairModel', changeId: legacy.id, model: 'route-b' });
  assert.equal(selected.ok, true, selected.error);
  const ready = await changeState(legacy.id, c => c.repairModel?.id === 'route-b');
  assert.equal(ready.repairIssue, null);
  assert.equal(ready.version, 1, 'choosing a repair model did not change the script version');
  await checkFailure(legacy);
  const job = await settled(j => j.changeId === legacy.id && j.kind === 'repair');
  assert.equal(job.status, 'awaiting_approval', job.error);
  assert.equal(calledProvider(job), 'provider-b');
  assert.equal((await ext.request({ type: 'models', action: 'visibility', id: 'route-a', hidden: false })).ok, true);
});

test('continuing a stopped repair cannot use a provider the user has replaced', async () => {
  const change = await create('route-a');
  process.env.FAKE_MODE = 'sleep';
  const repair = await ext.request({ type: 'repairNow', changeId: change.id, tabId: 3 });
  assert.equal(repair.ok, true, repair.error);
  await waitFor(() => fs.existsSync(path.join(home, 'jobs', repair.jobId, 'called-provider.txt')));
  assert.equal((await ext.request({ type: 'cancelJob', jobId: repair.jobId })).ok, true);
  assert.equal((await ext.request({ type: 'setRepairModel', changeId: change.id, model: 'route-b' })).ok, true);

  const resumed = await ext.request({ type: 'resumeJob', jobId: repair.jobId, tabId: 3, url });
  assert.equal(resumed.ok, false);
  assert.match(resumed.error, /start a new repair in History/i);
  assert.equal(daemon.engine.jobs.get(repair.jobId).status, 'cancelled');
});

test('successful edits update the pinned repair choice', async () => {
  const change = await create('route-b');
  process.env.FAKE_MODE = 'repair';
  const ack = await ext.request({ type: 'pick', url, tabId: 3, changeId: change.id, prompt: 'Update the rule', model: 'route-a' });
  assert.equal(ack.ok, true, ack.error);
  const edited = await settled(j => j.id === ack.jobId);
  assert.equal(edited.status, 'done', edited.error);
  assert.equal(calledProvider(edited), 'provider-a');
  const saved = store.getChange(change.id).change;
  assert.equal(saved.repairModel.id, 'route-a');
  assert.equal(saved.version, 2);
  assert.equal(store.getVersion(change.id, 1).change.repairModel.id, 'route-b');
});
