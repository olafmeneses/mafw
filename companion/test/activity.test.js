import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { tempHome, startTestDaemon, connectExt, passResult, waitFor } from './helpers.js';

const home = tempHome({ jobIdleTimeoutMs: 600, jobTimeoutMs: 6000 });
const file = path.join(home, 'config.json');
const config = JSON.parse(fs.readFileSync(file));
let daemon, ext;
before(async () => {
  daemon = await startTestDaemon();
  ext = await connectExt(daemon.port, { onRpc: async (method, params) => {
    if (method === 'preview') {
      await delay(800); // a preview can outlast the silence limit
      return passResult(params);
    }
    return { count: 0, items: [] };
  } });
  await ext.next('state');
});
after(async () => { ext.close(); await daemon.close(); });

async function start(mode, overrides = {}) {
  fs.writeFileSync(file, JSON.stringify({ ...config, ...overrides }));
  process.env.FAKE_MODE = mode;
  const ack = await ext.request({ type: 'pick', tabId: 7, url: 'https://example.com/', prompt: 'hide ads' });
  assert.equal(ack.ok, true, ack.error);
  return ack.jobId;
}

const until = async (id, pred) => (await ext.next('job', m => m.job.id === id && pred(m.job))).job;

test('thinking events and a quiet preview both keep a job alive', async () => {
  const id = await start('thinking');
  await until(id, j => j.step === 'Thinking');
  const job = await until(id, j => j.endedAt);
  assert.equal(job.status, 'done', job.error);
  assert.ok(Date.parse(job.endedAt) - Date.parse(job.startedAt) > 2 * config.jobIdleTimeoutMs);
});

test('page calls keep an otherwise quiet agent alive', async () => {
  const id = await start('queries');
  const job = await until(id, j => j.endedAt);
  assert.equal(job.status, 'done', job.error);
  assert.equal(ext.rpcs.filter(r => r.params.jobId === id && r.method === 'query').length, 4);
});

test('silence stops the process at the idle timeout', async () => {
  const id = await start('sleep');
  const job = await until(id, j => j.endedAt);
  assert.equal(job.status, 'failed');
  assert.match(job.error, /No activity/);
  await waitFor(() => !daemon.engine.jobs.procs.has(id));
});

test('the ceiling stops even a continuously thinking agent', async () => {
  const id = await start('thinking', { jobTimeoutMs: 850 });
  await until(id, j => j.step === 'Thinking');
  const job = await until(id, j => j.endedAt);
  assert.equal(job.status, 'failed');
  assert.match(job.error, /Timed out/);
  await waitFor(() => !daemon.engine.jobs.procs.has(id));
});

for (const agent of ['claude', 'codex']) {
  test(`${agent} continues a stopped session with the same draft and fresh permissions`, async () => {
    const command = path.join(home, agent);
    const model = { agent, id: agent + ':test', model: 'test', label: 'Test' };
    const sessionId = 'c347f9ce-eb21-4f2c-bb64-896691df4704';
    const event = agent === 'claude' ? { type: 'system', subtype: 'init', session_id: sessionId }
      : { type: 'thread.started', thread_id: sessionId };
    fs.writeFileSync(command, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const resume = args.indexOf('${agent === 'claude' ? '--resume' : 'resume'}');
if (args.includes('--no-session-persistence') || args.includes('--ephemeral')) process.exit(1);
if (!(args.includes('dontAsk') || args.includes('approval_policy="never"'))) process.exit(2);
if (resume < 0) {
  fs.writeFileSync('draft/script.js', '// partial');
  fs.writeFileSync('first-key', process.env.MAFW_TOKEN);
  console.log(JSON.stringify(${JSON.stringify(event)}));
  console.log(JSON.stringify({type:'system',subtype:'thinking_tokens'}));
  setInterval(()=>{},1000);
} else {
  if (args[resume+1] !== '${sessionId}' || fs.readFileSync('draft/script.js','utf8') !== '// partial') process.exit(3);
  if (fs.readFileSync('first-key','utf8') === process.env.MAFW_TOKEN) process.exit(4);
  import('${config.agents.testfake.args[0]}');
}
`, { mode: 0o700 });
    const id = await start('done', { agent, agents: { [agent]: { command } }, models: { custom: [model] } });
    await until(id, j => j.step === 'Thinking');
    await ext.request({ type: 'cancelJob', jobId: id });
    const stopped = await until(id, j => j.status === 'cancelled');
    assert.equal(stopped.stopReason, 'user');
    assert.equal(stopped.sessionId, undefined);
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'jobs', id, 'job.json')));
    assert.equal(saved.sessionId, sessionId);
    const msg = { type: 'resumeJob', jobId: id, url: stopped.url, tabId: 7 };
    assert.equal((await ext.request({ ...msg, url: 'https://other.example/' })).ok, false);
    assert.equal((await ext.request(msg)).ok, true);
    assert.equal((await ext.request(msg)).ok, false);
    await until(id, j => j.status === 'queued' && !j.endedAt);
    const completed = await until(id, j => j.status === 'done' || j.status === 'failed');
    assert.equal(completed.status, 'done', completed.error);
    assert.equal(completed.stopReason, null);
    assert.equal(completed.visualChecked, true);
  });
}

test('a timed-out adapter without sessions receives the request and unfinished draft', async () => {
  const id = await start('sleep');
  const job = await until(id, j => j.status === 'failed');
  assert.equal(job.stopReason, 'idle');
  const dir = path.join(home, 'jobs', id);
  fs.writeFileSync(path.join(dir, 'draft/script.js'), '// unfinished');
  process.env.FAKE_MODE = 'done';
  const ack = await ext.request({ type: 'resumeJob', jobId: id, tabId: 8, url: job.url });
  assert.equal(ack.ok, true, ack.error);
  const completed = await until(id, j => j.status === 'done' || (j.status === 'failed' && j.startedAt !== job.startedAt));
  assert.equal(completed.status, 'done', completed.error);
  assert.equal(completed.tabId, 8);
  assert.match(fs.readFileSync(path.join(dir, 'received-prompt.md'), 'utf8'), /hide ads[\s\S]*Continue the interrupted[\s\S]*unfinished/);
});

for (const agent of ['agy', 'opencode']) {
  test(`${agent} continues draft generation without passing the session or a job token to review`, async () => {
    const command = path.join(home, agent);
    const model = { agent, id: agent + ':test', model: 'vendor/test', label: 'Test' };
    const flag = agent === 'agy' ? '--conversation' : '--session';
    const event = agent === 'agy' ? { event: 'init', conversation_id: 'conv123' } :
      { type: 'step_start', sessionID: 'conv123' };
    fs.writeFileSync(command, `#!/usr/bin/env node
const args = process.argv.slice(2);
const resume = args.indexOf('${flag}');
const review = args.includes('--file') || args.some(a => a.includes('verdict'));
if (process.env.MAFW_TOKEN || (review && resume >= 0)) process.exit(1);
if (!review && resume < 0) {
  console.log(JSON.stringify(${JSON.stringify(event)}));
  setInterval(()=>{},1000);
} else {
  if (!review && args[resume+1] !== 'conv123') process.exit(2);
  const draft = { script:'mafw.css("body{color:red}")',checkJson:'{"assert":[{"exists":"body"}]}',
    changeJson:'{"name":"Red"}',summary:'Changed the text' };
  const output = review ? {verdict:'pass',reason:'OK'} : draft;
  console.log(JSON.stringify('${agent}' === 'agy' ? {event:'result',result:{structured_output:output}} :
    {type:'text',part:{text:JSON.stringify(output)}}));
}
`, { mode: 0o700 });
    const id = await start('done', { agent, agents: { [agent]: { command } }, models: { custom: [model] } });
    await until(id, j => j.step === 'Thinking');
    await ext.request({ type: 'cancelJob', jobId: id });
    const stopped = await until(id, j => j.status === 'cancelled');
    const ack = await ext.request({ type: 'resumeJob', jobId: id, url: stopped.url, tabId: 7 });
    assert.equal(ack.ok, true, ack.error);
    const completed = await until(id, j => j.status === 'done' || j.status === 'failed');
    assert.equal(completed.status, 'done', completed.error);
    assert.equal(completed.visualChecked, true);
  });
}
