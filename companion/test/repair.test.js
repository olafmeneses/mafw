import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome, startTestDaemon, connectExt, passResult } from './helpers.js';
import * as store from '../src/store.js';
import { JobManager } from '../src/jobs.js';
import { ExtensionHub } from '../src/ext.js';
import { loadConfig, pinRepairModel, resolveModel } from '../src/config.js';

const home = tempHome();
process.env.FAKE_MODE = 'repair';
let daemon;
let ext;
const meta = { name: 'Hide ads', matches: ['https://news.example/*'], excludeMatches: [], world: 'USER_SCRIPT', runAt: 'document_idle' };
const fail = (change, extra = {}) => ({
  changeId: change.id, version: change.version, url: 'https://news.example/today', status: 'fail',
  failures: [{ index: 0, assertion: { hidden: '.ad' }, detail: '0 matches; the page has .ad-new now' }], ...extra,
});

function makeChange(name, repair) {
  const config = loadConfig();
  const repairModel = pinRepairModel(config, resolveModel(config));
  return store.createChange({ site: 'news.example', meta: { ...meta, name }, script: "mafw.css('.ad{display:none!important}');", check: { assert: [{ hidden: '.ad' }] }, prompt: 'hide ads', source: 'agent', repair, repairModel });
}

before(async () => {
  daemon = await startTestDaemon();
  ext = await connectExt(daemon.port, {
    onRpc(method, params) {
      if (method === 'preview') return passResult(params, params.script.includes('.ad-new') ? 'pass' : 'fail');
      if (method === 'html') return '<main><div class="ad-new">Buy</div></main>';
      if (method === 'query') return { count: 0, items: [] };
      return { ok: true };
    },
  });
  await ext.next('state');
});
after(async () => {
  ext.close();
  await daemon.close();
});

const settled = (change) => ext.next('job', (m) => m.job.changeId === change.id && ['done', 'failed', 'awaiting_approval'].includes(m.job.status), 15000);

test('ask: a failing check starts a repair that waits for approval', async () => {
  const change = makeChange('Ask one', 'ask');
  ext.send({ type: 'checkResult', tabId: 3, result: fail(change) });
  const { job } = await settled(change);
  assert.equal(job.status, 'awaiting_approval', job.error);
  assert.equal(job.kind, 'repair');
  assert.equal(job.tabId, 3);
  assert.match(job.draft.script, /\.ad-new/);
  const review = await ext.next('state', (s) => s.changes.find((c) => c.id === change.id)?.status === 'review');
  assert.equal(review.changes.find((c) => c.id === change.id).version, 1, 'nothing committed yet');

  const prompt = fs.readFileSync(path.join(home, 'jobs', job.id, 'prompt.md'), 'utf8');
  assert.match(prompt, /stopped working/);
  assert.match(prompt, /0 matches; the page has \.ad-new now/);
  assert.match(prompt, /Change as little as possible/);
  assert.match(prompt, /class="ad-new"/, 'live page HTML fetched up front');
  assert.match(prompt, /\.ad: 0 matches/);

  assert.equal((await ext.request({ type: 'approve', jobId: job.id })).ok, true);
  const ok = await ext.next('state', (s) => s.changes.find((c) => c.id === change.id)?.status === 'ok');
  assert.equal(ok.changes.find((c) => c.id === change.id).version, 2);
  assert.equal(store.getChange(change.id).change.repair, 'ask');
});

test('auto: a passing repair is committed without asking', async () => {
  const change = makeChange('Auto one', 'auto');
  ext.send({ type: 'checkResult', tabId: 3, result: fail(change, { status: 'error', error: 'TypeError: x is null', failures: [] }) });
  const { job } = await settled(change);
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.version, 2);
  assert.match(store.getChange(change.id).script, /\.ad-new/);
});

test('reject: no new repair for the same version; off: never; skipped: no status change', async () => {
  const change = makeChange('Rejected one', 'ask');
  ext.send({ type: 'checkResult', tabId: 3, result: fail(change) });
  const { job } = await settled(change);
  assert.equal((await ext.request({ type: 'reject', jobId: job.id })).ok, true);
  assert.equal(daemon.engine.jobs.get(job.id).status, 'cancelled');
  assert.equal(daemon.engine.jobs.repairAllowed(change.id, 1), false);
  ext.send({ type: 'checkResult', tabId: 3, result: fail(change) });
  await ext.request({ type: 'hello' }); // round trip: the result before it was handled
  assert.equal(daemon.engine.jobs.activeFor(change.id), null);
  assert.equal(daemon.engine.changeStatus(store.getChange(change.id).change), 'broken');

  const off = makeChange('Off one', 'off');
  ext.send({ type: 'checkResult', tabId: 3, result: fail(off) });
  ext.send({ type: 'checkResult', tabId: 3, result: { ...fail(off), status: 'skipped' } });
  await ext.request({ type: 'hello' });
  assert.equal(daemon.engine.jobs.activeFor(off.id), null);
  assert.equal(daemon.engine.changeStatus(store.getChange(off.id).change), 'broken', 'skipped kept the status');

  const stale = makeChange('Stale one', 'auto');
  ext.send({ type: 'checkResult', tabId: 3, result: { ...fail(stale), version: 0 } });
  await ext.request({ type: 'hello' });
  assert.equal(daemon.engine.jobs.activeFor(stale.id), null, 'results for other versions are ignored');

  const repairNow = await ext.request({ type: 'repairNow', changeId: change.id, tabId: 3 });
  assert.equal(repairNow.ok, true, 'the user can always ask for a repair');
  assert.equal((await settled(change)).job.status, 'awaiting_approval');
});

test('repair backoff: 10 min after a failure, stop after two failures per version', () => {
  const jobs = new JobManager({ hub: new ExtensionHub({ token: 'x', port: 0 }), results: new Map(), env: {} });
  const now = Date.parse('2026-12-12T12:00:00Z');
  const add = (id, minutesAgo, status, baseVersion = 4) => jobs.jobs.set(id, { id, kind: 'repair', changeId: 'a--b', baseVersion, status, endedAt: new Date(now - minutesAgo * 60000).toISOString() });
  assert.equal(jobs.repairAllowed('a--b', 4, now), true);
  add('1', 30, 'failed');
  assert.equal(jobs.repairAllowed('a--b', 4, now), true);
  add('2', 5, 'failed', 3);
  assert.equal(jobs.repairAllowed('a--b', 4, now), false, 'backoff after the last failure');
  assert.equal(jobs.repairAllowed('a--b', 4, now + 6 * 60000), true);
  add('3', 1, 'failed');
  assert.equal(jobs.repairAllowed('a--b', 4, now + 60 * 60000), false, 'two failures for v4');
  assert.equal(jobs.repairAllowed('a--b', 5, now + 60 * 60000), true, 'a new version starts over');
  add('4', 1, 'done', 5); // "passes again; nothing to change": no version
  assert.equal(jobs.repairAllowed('a--b', 5, now), false, 'backoff after a repair that changed nothing');
  add('5', 0, 'done', 5);
  assert.equal(jobs.repairAllowed('a--b', 5, now + 60 * 60000), false, 'a flaky check stops after two no-op repairs');
  jobs.jobs.set('6', { id: '6', kind: 'repair', changeId: 'a--b', baseVersion: 6, status: 'done', version: 7, endedAt: new Date(now).toISOString() });
  assert.equal(jobs.repairAllowed('a--b', 7, now), true, 'a repair that committed needs no backoff');
  jobs.hub.close();
});

test('restart: in-flight jobs on disk become failed, approvals survive', () => {
  for (const [id, status] of [['20260101-000000-aaaa', 'running'], ['20260101-000001-bbbb', 'awaiting_approval']]) {
    fs.mkdirSync(path.join(home, 'jobs', id), { recursive: true });
    fs.writeFileSync(path.join(home, 'jobs', id, 'job.json'), JSON.stringify({ id, kind: 'repair', changeId: 'x--y', status }));
  }
  const jobs = new JobManager({ hub: new ExtensionHub({ token: 'x', port: 0 }), results: new Map(), env: {} });
  jobs.load();
  assert.equal(jobs.get('20260101-000000-aaaa').status, 'failed');
  assert.equal(jobs.get('20260101-000000-aaaa').error, 'Companion restarted');
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'jobs/20260101-000000-aaaa/job.json'))).status, 'failed');
  assert.equal(jobs.get('20260101-000001-bbbb').status, 'awaiting_approval');
  jobs.hub.close();
});
