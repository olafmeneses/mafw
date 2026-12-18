// (b) Agent create: pick, "make it red", Enter -> progress pill -> done -> red after reload; files on disk.
// (f) Undo after create; revert to a previous version; disable toggle unregisters.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHarness, agentFlow, overlayText, waitFor, sleep } from './harness.js';

const RED = 'rgb(255, 0, 0)';
let h, page, tabId, job, changeId;

before(async () => {
  h = await startHarness();
  page = await h.open(h.fixture.url('/'));
  tabId = await h.tabId(page);
});
after(() => h?.close());

test('make it red: progress pill, then done', async (t) => {
  let pill = '';
  job = await agentFlow(h, page, 'button.subscribe-btn', 'make it red', {
    onRunning: async () => {
      // The bar turns into a pill with a step line, elapsed seconds and Cancel.
      pill = await waitFor(async () => { const s = await overlayText(page); return /\d+\s*s\b/.test(s) && s; }, { timeout: 5000, interval: 50, message: 'progress pill with elapsed seconds' }).catch((e) => `ERR ${e.message}`);
    },
  });
  t.diagnostic(`pill: ${pill}`);
  assert.equal(job.status, 'done', `job ${JSON.stringify(job)}`);
  assert.equal(job.kind, 'create');
  assert.doesNotMatch(pill, /^ERR/, pill);
  changeId = job.changeId;
  assert.ok(changeId);
  assert.equal(await h.color(page, 'button.subscribe-btn'), RED, 'preview stays in the page');
  const done = await waitFor(async () => { const s = await overlayText(page); return /Done/.test(s) && s; }, { timeout: 5000, message: 'Done in the overlay' });
  assert.match(done, /Undo/);
});

test('red after reload, status ok, badge 1', async () => {
  await page.reload({ waitUntil: 'load' });
  await waitFor(async () => (await h.color(page, 'button.subscribe-btn')) === RED, { timeout: 3000, message: 'red after reload' });
  await waitFor(async () => (await h.change(changeId)).status === 'ok', { message: 'status ok' });
  await waitFor(async () => (await h.badge(tabId)).text === '1', { message: 'badge 1' });
});

test('change and job files on disk match the spec', async () => {
  assert.match(changeId, /^127\.0\.0\.1--[a-z0-9-]{1,40}$/);
  const dir = path.join(h.companion.changesDir, changeId);
  const c = JSON.parse(fs.readFileSync(path.join(dir, 'change.json'), 'utf8'));
  for (const k of ['id', 'name', 'site', 'matches', 'excludeMatches', 'world', 'runAt', 'enabled', 'repair', 'version', 'prompt', 'createdAt', 'updatedAt', 'source']) {
    assert.ok(k in c, `change.json has ${k}`);
  }
  assert.equal(c.id, changeId);
  assert.equal(c.site, '127.0.0.1');
  assert.equal(c.source, 'agent');
  assert.equal(c.prompt, 'make it red');
  assert.equal(c.version, 1);
  assert.equal(c.repair, 'off');
  assert.equal(c.world, 'USER_SCRIPT');
  assert.ok(!Number.isNaN(Date.parse(c.createdAt)));
  assert.match(fs.readFileSync(path.join(dir, 'script.js'), 'utf8'), /color:rgb\(255, 0, 0\)/);
  const check = JSON.parse(fs.readFileSync(path.join(dir, 'check.json'), 'utf8'));
  assert.ok(Array.isArray(check.assert) && check.assert.length >= 1);

  const jdir = path.join(h.companion.jobsDir, job.id);
  for (const f of ['job.json', 'context.json', 'prompt.md', 'log.jsonl', 'draft/script.js', 'draft/check.json', 'draft/change.json']) {
    assert.ok(fs.existsSync(path.join(jdir, f)), `job dir has ${f}`);
  }
  const ctx = JSON.parse(fs.readFileSync(path.join(jdir, 'context.json'), 'utf8'));
  const els = ctx.elements || ctx.pick?.elements;
  assert.ok(Array.isArray(els) && els[0]?.selector, 'context.json carries ElementContext[]');
  const prompt = fs.readFileSync(path.join(jdir, 'prompt.md'), 'utf8');
  assert.match(prompt, /make it red/);
  assert.ok(prompt.includes(els[0].selector), 'prompt includes the picked selector');
  const log = fs.readFileSync(path.join(jdir, 'log.jsonl'), 'utf8').trim().split('\n');
  assert.ok(log.length >= 5, 'agent stream logged');
  for (const l of log) JSON.parse(l);
  const jj = JSON.parse(fs.readFileSync(path.join(jdir, 'job.json'), 'utf8'));
  assert.equal(jj.status, 'done');
  assert.ok(jj.summary, 'summary saved');
  assert.ok(typeof jj.step !== 'string' || !jj.step.trim().startsWith('{'), `step is human: ${jj.step}`);
});

test('undo right after a create removes the new change', async () => {
  const j = await agentFlow(h, page, 'button.upload-btn', 'make it red');
  assert.equal(j.status, 'done');
  assert.equal(await h.color(page, 'button.upload-btn'), RED);
  let how = 'overlay';
  try {
    const undo = await page.waitForSelector('::-p-aria(Undo)', { timeout: 3000 });
    await undo.click();
  } catch {
    how = 'mafw/undo message (no Undo control found by accessible name)';
    await h.send('mafw/undo', { jobId: j.id });
  }
  await waitFor(async () => !(await h.changes()).some((c) => c.id === j.changeId), { message: `change ${j.changeId} deleted by undo (${how})` });
  await waitFor(async () => (await h.color(page, 'button.upload-btn')) !== RED, { timeout: 3000, message: 'undo takes the draft off the page without a reload' });
  assert.ok(!fs.existsSync(path.join(h.companion.changesDir, j.changeId)));
  await waitFor(async () => !(await h.registeredScripts()).some((s) => s.id.includes(j.changeId)), { message: 'user scripts of the undone change unregistered' });
  await page.reload({ waitUntil: 'load' });
  await sleep(300);
  assert.notEqual(await h.color(page, 'button.upload-btn'), RED);
  assert.equal(await h.color(page, 'button.subscribe-btn'), RED, 'the other change is untouched');
});

test('edit makes version 2, revert brings back version 1', async () => {
  const v1Script = fs.readFileSync(path.join(h.companion.changesDir, changeId, 'script.js'), 'utf8');
  const j = await agentFlow(h, page, 'button.subscribe-btn', 'hide it', { changeId });
  assert.equal(j.status, 'done', JSON.stringify(j));
  assert.equal(j.kind, 'edit');
  assert.equal(j.changeId, changeId);
  const c2 = await h.change(changeId);
  assert.equal(c2.version, 2);
  assert.ok(fs.existsSync(path.join(h.companion.changesDir, changeId, 'history/1/script.js')), 'v1 kept in history/1');
  await h.waitRegistered(changeId, 'display:none');
  await page.reload({ waitUntil: 'load' });
  await waitFor(() => h.isHidden(page, 'button.subscribe-btn'), { timeout: 3000, message: 'hidden by v2' });

  const r = await h.send('mafw/revert', { changeId, version: 1 });
  assert.equal(r?.ok, true, JSON.stringify(r));
  await waitFor(async () => fs.readFileSync(path.join(h.companion.changesDir, changeId, 'script.js'), 'utf8') === v1Script, { message: 'script.js back to v1' });
  // The ack now comes back as soon as the companion has reverted; the new registration follows the state.
  await h.waitRegistered(changeId, 'color:rgb(255, 0, 0)');
  await waitFor(async () => !(await h.isHidden(page, 'button.subscribe-btn')) && await h.color(page, 'button.subscribe-btn') === RED, { message: 'live revert' });
  await page.reload({ waitUntil: 'load' });
  await waitFor(async () => (await h.isHidden(page, 'button.subscribe-btn')) === false && (await h.color(page, 'button.subscribe-btn')) === RED, { timeout: 3000, message: 'visible and red again' });
});

test('disable unregisters the scripts; element back to normal after reload', async () => {
  const r = await h.send('mafw/setChange', { changeId, patch: { enabled: false } });
  assert.equal(r?.ok, true, JSON.stringify(r));
  await waitFor(async () => !(await h.registeredScripts()).some((s) => s.id.includes(changeId)), { message: 'user scripts unregistered' });
  await waitFor(async () => await h.color(page, 'button.subscribe-btn') !== RED, { message: 'live disable' });
  await page.reload({ waitUntil: 'load' });
  await sleep(300);
  assert.notEqual(await h.color(page, 'button.subscribe-btn'), RED);
  assert.equal((await h.change(changeId)).status, 'off');
  await waitFor(async () => (await h.badge(tabId)).text === '', { message: 'badge empty' });
  const disk = JSON.parse(fs.readFileSync(path.join(h.companion.changesDir, changeId, 'change.json'), 'utf8'));
  assert.equal(disk.enabled, false);
});

test('a draft whose check never passes: job failed, nothing committed, overlay offers Edit & retry', async () => {
  const before = (await h.changes()).length;
  const j = await agentFlow(h, page, 'header .logo', 'this will fail');
  assert.equal(j.status, 'failed', JSON.stringify(j));
  assert.ok(j.error, 'failure detail on the job');
  assert.equal((await h.changes()).length, before, 'nothing committed');
  const s = await waitFor(async () => { const s = await overlayText(page); return /Edit & retry/.test(s) && s; }, { timeout: 5000, message: 'Edit & retry in the overlay' });
  assert.ok(s);
});
