// The userScripts registry applies minimal diffs (node:test with a mocked chrome.userScripts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ops = [];
const store = new Map();
globalThis.fetch = async (path) => ({ text: async () => readFileSync(new URL(`../../extension/${path}`, import.meta.url), 'utf8') });
const local = {};
globalThis.chrome = {
  runtime: { getURL: (p) => p },
  storage: { local: { get: async (k) => ({ [k]: local[k] }), set: async (o) => Object.assign(local, o) } },
  userScripts: {
    getScripts: async () => [...store.values()],
    register: async (list) => { ops.push(['register', ...list.map((s) => s.id)]); for (const s of list) store.set(s.id, s); },
    update: async (list) => { ops.push(['update', ...list.map((s) => s.id)]); for (const s of list) store.set(s.id, s); },
    unregister: async ({ ids }) => { ops.push(['unregister', ...ids]); for (const id of ids) store.delete(id); },
  },
};
const { syncChanges, suppressToken, rotateSuppressToken, registrationError, validateRegistration } = await import('../../extension/src/bg/registry.js');

const change = (id, over = {}) => ({
  id, matches: ['https://a.com/*'], world: 'USER_SCRIPT', runAt: 'document_idle', enabled: true, version: 1,
  script: `mafw.css('x{}')`, check: { assert: [{ hidden: 'x' }] }, ...over,
});

test('registers, then only touches what changed', async () => {
  await syncChanges([change('a.com--a'), change('a.com--b', { check: null })]);
  assert.deepEqual(ops.splice(0), [['register', 'mafw-a.com--a', 'mafw-check-a.com--a', 'mafw-a.com--b']]);

  await syncChanges([change('a.com--a'), change('a.com--b', { check: null })]);
  assert.deepEqual(ops.splice(0), [], 'same state: no calls');

  await syncChanges([change('a.com--a', { version: 2, script: 'x' }), change('a.com--b', { check: null, enabled: false }), change('a.com--c')]);
  assert.deepEqual(ops.splice(0), [
    ['unregister', 'mafw-a.com--b'],
    ['update', 'mafw-a.com--a', 'mafw-check-a.com--a'],
    ['register', 'mafw-a.com--c', 'mafw-check-a.com--c'],
  ]);
  const reg = store.get('mafw-a.com--a');
  assert.equal(reg.world, 'USER_SCRIPT');
  assert.match(reg.js[0].code, /^\/\/ mafw:\S+\n/);
  assert.equal(store.get('mafw-check-a.com--a').runAt, 'document_idle');
});

test('bursts coalesce to the newest state', async () => {
  const a = syncChanges([change('a.com--a', { version: 3 })]);
  syncChanges([change('a.com--a', { version: 4 })]);
  await syncChanges([change('a.com--a', { version: 5 }), change('a.com--c')]);
  await a;
  const flat = ops.splice(0).flat();
  assert.equal(flat.filter((x) => x === 'update').length, 2, JSON.stringify(flat)); // v3, then v5 (v4 skipped)
  assert.match(store.get('mafw-check-a.com--a').js[0].code, /"version":5/);
});

test('each change carries its own suppress token; rotating it re-registers that change only', async () => {
  await syncChanges([change('a.com--t'), change('a.com--u')]);
  ops.splice(0);
  const t1 = await suppressToken('a.com--t');
  assert.match(t1, /^[0-9a-f]{48}$/);
  assert.notEqual(t1, await suppressToken('a.com--u'));
  assert.ok(store.get('mafw-a.com--t').js[0].code.includes(JSON.stringify(t1)));
  assert.ok(store.get('mafw-check-a.com--t').js[0].code.includes(JSON.stringify(t1)));
  await rotateSuppressToken('a.com--t');
  const t2 = await suppressToken('a.com--t');
  assert.notEqual(t2, t1);
  assert.deepEqual(ops.splice(0), [['update', 'mafw-a.com--t', 'mafw-check-a.com--t']]);
  assert.ok(!store.get('mafw-a.com--t').js[0].code.includes(t1), 'the old token no longer works');
});

test('pure styles run before first paint while their checks wait for the page', async () => {
  await syncChanges([change('a.com--style', {script:'mafw.css("body{color:red}")'})]);
  assert.equal(store.get('mafw-a.com--style').runAt, 'document_start');
  assert.equal(store.get('mafw-check-a.com--style').runAt, 'document_idle');
});

test('permission probe detects revocation even when the API object survives', async () => {
  const { userScriptsAvailable } = await import('../../extension/src/bg/registry.js');
  const get = chrome.userScripts.getScripts;
  try {
    chrome.userScripts.getScripts = async () => { throw new Error('Permission revoked'); };
    assert.equal(await userScriptsAvailable(), false);
  } finally { chrome.userScripts.getScripts = get; }
  assert.equal(await userScriptsAvailable(), true);
});

test('preflight registers only a no-op with the draft settings and unregisters it', async () => {
  const register = chrome.userScripts.register;
  let probe;
  chrome.userScripts.register = async (scripts) => { [probe] = scripts; await register(scripts); };
  const draft = change('a.com--preflight', { excludeMatches: ['https://a.com/private/*'], world: 'MAIN' });
  try { await validateRegistration(draft); } finally { chrome.userScripts.register = register; }
  assert.deepEqual(probe.matches, draft.matches);
  assert.deepEqual(probe.excludeMatches, draft.excludeMatches);
  assert.equal(probe.world, 'MAIN');
  assert.equal(probe.runAt, 'document_start');
  assert.deepEqual(probe.js, [{ code: 'void 0;' }]);
  assert.equal(store.has(probe.id), false);
});

test('failed registration is exposed per change and clears once Chrome accepts it', async () => {
  const register = chrome.userScripts.register;
  const invalid = change('a.com--rejected');
  const valid = change('a.com--accepted');
  chrome.userScripts.register = async (scripts) => {
    if (scripts.some(s => s.id === `mafw-${invalid.id}`)) throw new Error('Rejected test registration');
    return register(scripts);
  };
  try { await syncChanges([invalid, valid]); } finally { chrome.userScripts.register = register; }
  assert.match(registrationError(invalid.id), /Rejected test registration/);
  assert.equal(registrationError(valid.id), null);
  await syncChanges([invalid, valid]);
  assert.equal(registrationError(invalid.id), null);
});
