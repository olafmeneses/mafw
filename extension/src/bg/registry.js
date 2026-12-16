// Keeps chrome.userScripts registrations equal to the enabled changes, touching only what changed.
// Each registered code string starts with `// mafw:<fingerprint>`, so the registrations themselves
// are the record of what is installed (survives worker restarts, no extra storage).
import { loadRuntime, hash, changeCode, checkerCode, cssOnly } from './code.js';

const PREFIX = 'mafw-';
const PROBE_PREFIX = 'registration-probe-';
const activeProbes = new Set();
let installed = null; // Map scriptId -> fingerprint
let latest = null;
let running = null;
let lastApplied = [];  // the change list last applied (to re-register after a token rotation)
let tokens = null;     // changeId -> suppress token (storage.local "suppressTokens", see code.js)
const failed = new Map(); // scriptId -> { changeId, message }
let syncFailure = null;

export function registrationError(changeId) {
  return syncFailure ?? [...failed.values()].find((f) => f.changeId === changeId)?.message ?? null;
}

function newToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function loadTokens() {
  tokens ??= (await chrome.storage.local.get('suppressTokens')).suppressTokens ?? {};
  return tokens;
}

/** This change's current suppress token (created if it has none yet). */
export async function suppressToken(changeId) {
  const t = await loadTokens();
  if (!t[changeId]) {
    t[changeId] = newToken();
    await chrome.storage.local.set({ suppressTokens: t });
  }
  return t[changeId];
}

/** After a preview used the token: a new one, and the change re-registered with it. */
export async function rotateSuppressToken(changeId) {
  const t = await loadTokens();
  t[changeId] = newToken();
  await chrome.storage.local.set({ suppressTokens: t });
  return syncChanges(latest ?? lastApplied);
}

/** Resolves when the registrations match the last change list handed to syncChanges. */
export function synced() {
  return running ?? Promise.resolve();
}

export async function userScriptsAvailable() {
  try {
    // A worker can retain the API object after access is revoked. Probe a
    // nonexistent ID to avoid fetching the source of every registered script.
    await chrome.userScripts.getScripts({ ids: ['mafw-permission-probe'] });
    return true;
  } catch {
    return false;
  }
}

// Coalesces bursts: at most one sync runs, and only the newest change list is applied after it.
export function syncChanges(changes) {
  latest = changes;
  running ??= (async () => {
    try {
      while (latest) {
        const next = latest;
        latest = null;
        try {
          await apply(next);
          syncFailure = null;
        } catch (err) {
          installed = null; // re-read the real registrations next time
          syncFailure = `Chrome could not synchronize saved changes: ${err.message}`;
          console.error('mafw: userScripts sync failed', err);
        }
      }
    } finally {
      running = null;
    }
  })();
  return running;
}

function scope(change) {
  return {
    matches: change.matches,
    ...(change.excludeMatches?.length && { excludeMatches: change.excludeMatches }),
  };
}

function scriptOptions(change) {
  return {
    ...scope(change),
    world: change.world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT',
    // Style-only changes can paint with the page.
    runAt: cssOnly(change.script) ? 'document_start' : change.runAt ?? 'document_idle',
  };
}

// Let Chrome validate the same settings used at install time, without allowing the draft to run
// in other matching tabs. The probe is only a no-op, even if the worker stops before cleanup.
export async function validateRegistration(change) {
  const id = `${PROBE_PREFIX}${crypto.randomUUID()}`;
  activeProbes.add(id);
  try {
    try {
      await chrome.userScripts.register([{ id, ...scriptOptions(change), js: [{ code: 'void 0;' }] }]);
    } catch (err) {
      throw new Error(`Chrome rejected the draft's registration settings: ${err.message}`);
    }
    await chrome.userScripts.unregister({ ids: [id] });
  } finally {
    activeProbes.delete(id);
  }
}

function wanted(rt, change, suppressToken) {
  const inputs = JSON.stringify([rt.hash, cssOnly(change.script), change.script, change.check, change.matches, change.excludeMatches,
    change.world, change.runAt, change.version, suppressToken]);
  const fp = hash(inputs);
  const scripts = [{
    id: `${PREFIX}${change.id}`, changeId: change.id, fp, ...scriptOptions(change),
    code: () => changeCode(rt, change.id, change.script ?? '', { suppressToken }),
  }];
  if (change.check?.assert?.length) {
    scripts.push({
      id: `${PREFIX}check-${change.id}`, changeId: change.id, fp, ...scope(change), world: 'USER_SCRIPT', runAt: 'document_idle',
      code: () => checkerCode(rt, { changeId: change.id, version: change.version, check: change.check, suppressToken }),
    });
  }
  return scripts;
}

const toRegistration = ({ fp, code, changeId, ...s }) => ({ ...s, js: [{ code: `// mafw:${fp}\n${code()}` }] });

async function apply(changes) {
  if (!await userScriptsAvailable()) { installed = null; failed.clear(); return; }
  const rt = await loadRuntime();
  if (!installed) {
    installed = new Map();
    const staleProbes = [];
    for (const s of await chrome.userScripts.getScripts()) {
      if (s.id.startsWith(PREFIX)) installed.set(s.id, /^\/\/ mafw:(\S+)/.exec(s.js?.[0]?.code ?? '')?.[1]);
      else if (s.id.startsWith(PROBE_PREFIX) && !activeProbes.has(s.id)) staleProbes.push(s.id);
    }
    if (staleProbes.length) await chrome.userScripts.unregister({ ids: staleProbes });
  }
  lastApplied = changes;
  const t = await loadTokens();
  let newTokens = false;
  const want = new Map();
  for (const c of changes) {
    if (c.enabled === false || !c.matches?.length) continue;
    if (!t[c.id]) { t[c.id] = newToken(); newTokens = true; }
    for (const s of wanted(rt, c, t[c.id])) want.set(s.id, s);
  }
  for (const id of Object.keys(t)) if (!changes.some((c) => c.id === id)) { delete t[id]; newTokens = true; }
  if (newTokens) await chrome.storage.local.set({ suppressTokens: t });

  const remove = [...installed.keys()].filter((id) => !want.has(id));
  for (const id of failed.keys()) if (!want.has(id)) failed.delete(id);
  const add = [];
  const update = [];
  for (const [id, s] of want) {
    if (!installed.has(id)) add.push(s);
    else if (installed.get(id) !== s.fp) update.push(s);
    else failed.delete(id);
  }
  if (remove.length) {
    await chrome.userScripts.unregister({ ids: remove });
    for (const id of remove) installed.delete(id);
  }
  await batch('update', update);
  await batch('register', add);
}

// One call for the whole batch; if it is rejected (one bad match pattern fails it all), retry one by
// one so a single broken change cannot block the others.
async function batch(method, scripts) {
  if (!scripts.length) return;
  const done = (s) => { installed.set(s.id, s.fp); failed.delete(s.id); };
  try {
    await chrome.userScripts[method](scripts.map(toRegistration));
    scripts.forEach(done);
  } catch {
    for (const s of scripts) {
      try {
        await chrome.userScripts[method]([toRegistration(s)]);
        done(s);
      } catch (err) {
        failed.set(s.id, { changeId: s.changeId, message: `Chrome could not ${method} this change: ${err.message}` });
        console.warn(`mafw: could not ${method} ${s.id}:`, err.message);
      }
    }
  }
}
