import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { connectExt, http, startTestDaemon, tempHome, waitFor } from './helpers.js';

const first = '1'.repeat(64);
const other = '2'.repeat(64);

test('only a valid hello can pair a profile, and a second profile gets no state', async t => {
  const home = tempHome();
  const marker = path.join(home, 'browser-profile');
  const daemon = await startTestDaemon();
  t.after(() => daemon.close());
  const token = fs.readFileSync(path.join(home, 'token'), 'utf8').trim();

  // Neither a legacy client nor one that changes the signed profile may claim the store.
  for (const suffix of ['', '|' + first]) {
    const ext = await connectExt(daemon.port, { proof: 'none' });
    const challenge = await ext.next('challenge');
    const nonce = '3'.repeat(64);
    const proof = crypto.createHmac('sha256', token).update(`ext|${daemon.port}|${challenge.nonce}|${nonce}${suffix}`).digest('hex');
    ext.send({ type: 'hello', nonce, proof, profileId: suffix ? other : undefined });
    assert.equal(await ext.closed, 4401);
    assert.deepEqual(ext.received, []);
    assert.equal(fs.existsSync(marker), false);
  }

  const owner = await connectExt(daemon.port, { profileId: first });
  await owner.next('state');
  assert.equal(fs.readFileSync(marker, 'utf8').trim(), first);
  await assert.rejects(connectExt(daemon.port, { profileId: other }), { code: 4403 });
  assert.equal(daemon.engine.hub.conns.size, 1);
  owner.send({ type: 'ping' });
  await owner.next('pong');
});

test('reconnect restores state, not the authority of an old tab connection', async t => {
  tempHome();
  const daemon = await startTestDaemon();
  t.after(() => daemon.close());
  const hub = daemon.engine.hub;
  const owner = await connectExt(daemon.port, { profileId: first });
  await owner.next('state');
  const [original] = hub.conns.keys();
  owner.close();
  await waitFor(() => !hub.connected);
  await assert.rejects(connectExt(daemon.port, { profileId: other }), { code: 4403 });
  const next = await connectExt(daemon.port, { profileId: first });
  await next.next('state');
  await assert.rejects(hub.rpc('query', { tabId: 7 }, original), /not connected/);
  const tabs = await http(daemon.port, daemon.engine.token, 'POST', '/rpc', { method: 'tabs' });
  assert.equal(tabs.status, 200);
  assert.deepEqual(next.rpcs.map(r => r.method), ['tabs']);
});

test('pairing survives a daemon restart until explicitly reset', async t => {
  const home = tempHome();
  const marker = path.join(home, 'browser-profile');
  const daemon = await startTestDaemon();
  try {
    await connectExt(daemon.port, { profileId: first });
  } finally { await daemon.close(); }
  const again = await startTestDaemon();
  try {
    await assert.rejects(connectExt(again.port, { profileId: other }), { code: 4403 });
    assert.equal(again.engine.hub.connected, false);
    await connectExt(again.port, { profileId: first });
  } finally { await again.close(); }
  fs.renameSync(marker, marker + '.bak');
  const reset = await startTestDaemon();
  t.after(() => reset.close());
  const replacement = await connectExt(reset.port, { profileId: other });
  await replacement.next('state');
  await assert.rejects(connectExt(reset.port, { profileId: first }), { code: 4403 });
});
