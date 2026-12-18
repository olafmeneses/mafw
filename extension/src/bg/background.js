import { changeMatchesUrl } from './match.js';
import { voice, discardVoice, voiceLevel } from './voice.js';
// MAFW service worker: companion link, userScripts registry, check results, badge, picker/popup messages.
// All listeners are registered synchronously at top level (MV3); handlers await `ready`.
import { createLink } from './link.js';
import { nativeHostMissing, randomHex } from './auth.js';
import { registrationError, syncChanges, userScriptsAvailable } from './registry.js';
import { recordResult, forgetTab, refreshBadge, refreshAllBadges } from './badge.js';
import { handleRpc, finishPreview, settlePreview, captureTab, swapInPage } from './rpc.js';
import { releaseJobTab } from './tabs.js';

const ACTIVE_JOB = new Set(['queued', 'running', 'previewing']);
const PICKER_FILES = ['src/shared/selector.js', 'src/shared/context.js', 'src/shared/metal.js', 'src/shared/controls.js', 'src/shared/providers.js', 'src/picker/picker.js'];
const WORLD = { messaging: true, csp: "script-src 'self' 'unsafe-eval'" }; // eval for check `js` assertions

let state = { changes: [], jobs: [], config: {}, costs: null }; // last `state` from the companion, also in storage.local
const popups = new Set();     // runtime ports named mafw-popup
const pickerTabs = new Set(); // tabs where the picker was injected (they get mafw/state too)
const unsent = new Map();     // latest check result per tab+change while the companion is away
const requests = new Map(); // jobId -> {prompt, changeId, selectors}: what the picker sent, for a picker reopened after a reload
let worldReady = false;
let permissionRetry;
let retryDelay = 500;
let messagesHooked = false;

let link;

function onStatus(up) {
  if (!up) voiceLevel({ error: 'Companion disconnected.' });
  if (up) for (const [key, msg] of unsent) if (link.send(msg)) unsent.delete(key);
  broadcast();
}

hookUserScriptMessages(); // synchronously at top level, so a check result can wake the worker

const ready = (async () => {
  const saved = await chrome.storage.local.get(['state', 'port', 'profileId']);
  let profileId = saved.profileId;
  if (typeof profileId !== 'string' || !/^[0-9a-f]{64}$/.test(profileId)) {
    // Not synced between profiles. Before pairing existed, a cached script could belong
    // to any browser; don't reinstall it until this profile gets authenticated state.
    profileId = randomHex();
    await chrome.storage.local.set({ profileId, state: null });
  } else if (saved.state) state = saved.state;
  link = createLink({ onMessage: onCompanionMessage, onStatus, profileId });
  link.setPort(saved.port);
  if (await ensureUserScripts()) await syncChanges(state.changes);
  await chrome.action.setBadgeTextColor({ color: '#ffffff' });
  await refreshAllBadges(state.changes);
})().catch((err) => console.error('mafw: startup', err));

function hookUserScriptMessages() {
  if (messagesHooked || !chrome.runtime.onUserScriptMessage) return;
  chrome.runtime.onUserScriptMessage.addListener(onUserScriptMessage);
  messagesHooked = true;
}

// "Allow user scripts" can be switched on while the worker runs; set the world up once it is.
async function ensureUserScripts() {
  if (!await userScriptsAvailable()) {
    worldReady = false;
    // The Details switch can become available without restarting this worker
    // or causing another state message. Back off to the existing link alarm.
    if (state.changes.length && !permissionRetry && retryDelay < 16000) {
      permissionRetry = setTimeout(() => {
        permissionRetry = null;
        void restoreAfterGrant();
      }, retryDelay);
      retryDelay *= 2;
    }
    return false;
  }
  clearTimeout(permissionRetry);
  permissionRetry = null;
  retryDelay = 500;
  if (!worldReady) {
    hookUserScriptMessages();
    await chrome.userScripts.configureWorld(WORLD);
    worldReady = true;
  }
  return true;
}

async function restoreAfterGrant() {
  if (worldReady || !state.changes.length || !await ensureUserScripts()) return;
  await syncChanges(state.changes);
  await broadcast();
}

// ---- companion ----

async function onCompanionMessage(msg) {
  await ready;
  switch (msg.type) {
    case 'voiceLevel': return voiceLevel(msg);
    case 'state': return applyState(msg);
    case 'job': return applyJob(msg.job ?? msg);
    case 'rpc': {
      try {
        // A provider can ask for preview as soon as the user grants access.
        // Configure messaging before any injection creates the document's world.
        if (!worldReady && await ensureUserScripts()) await syncChanges(state.changes);
        link.send({ type: 'rpcResult', id: msg.id, result: await handleRpc(msg, state) });
      } catch (err) {
        link.send({ type: 'rpcResult', id: msg.id, error: err?.message ?? String(err) });
      }
    }
  }
}

async function applyState({ changes = [], jobs = [], config = {}, costs = null }) {
  const previous = state.changes;
  state = { changes, jobs, config, costs };
  await chrome.storage.local.set({ state });
  if (await ensureUserScripts()) await syncChanges(state.changes);
  for (const job of jobs) releaseJobTab(job);
  for (const old of previous) {
    const next = changes.find(c => c.id === old.id);
    if (!next || next.enabled !== old.enabled || old.version !== next.version) {
      // A successful edit is already live in its preview tab. Other tabs need the new version too.
      const edited = old.version !== next?.version && jobs.find(j => j.kind === 'edit' && j.changeId === old.id && j.version === next?.version && j.status === 'done' && !j.undone);
      updatePages(old, next, edited?.tabId);
    }
  }
  broadcast();
  await refreshAllBadges(changes);
}

// All mutations (including CLI changes) converge here after the registry receives the new state.
const pageQueue = new Map();
function updatePages(old, next, skipTab) {
  const ids = [old.id, ...state.jobs.filter(j => j.changeId === old.id && j.kind === 'create').map(j => 'draft--' + j.id)];
  chrome.tabs.query({}).then(tabs => {
    for (const tab of tabs) {
      if (tab.id === skipTab || !/^https?:/.test(tab.url)) continue;
      const remove = old.enabled && changeMatchesUrl(old, tab.url);
      const add = next?.enabled && changeMatchesUrl(next, tab.url);
      if (!remove && !add) continue;
      const queued = (pageQueue.get(tab.id) || Promise.resolve()).then(() => swapInPage(tab.id, {
        ids, was: remove ? [old.script] : [], next: add ? next : null, url: tab.url,
      })).catch(err => console.warn('mafw: page update failed', err));
      pageQueue.set(tab.id, queued);
      queued.finally(() => { if (pageQueue.get(tab.id) === queued) pageQueue.delete(tab.id); });
    }
  });
}

async function applyJob(job) {
  const i = state.jobs.findIndex((j) => j.id === job.id);
  if (i >= 0) state.jobs[i] = job;
  else state.jobs.unshift(job);
  const restored = await finishPreview(job, state.changes).catch(err => console.warn('mafw: preview cleanup failed', err));
  if (restored === 'reloaded' && job.status !== 'done') await reattachPicker(job.tabId, job);
  const msg = { type: 'mafw/job', job };
  if (job.tabId != null) chrome.tabs.sendMessage(job.tabId, msg).catch(() => {});
  for (const port of popups) port.postMessage(msg);
  await releaseJobTab(job);
}

// ---- check results from pages ----

async function onUserScriptMessage(msg, sender) {
  if (msg?.type !== 'mafw/checkResult' || !msg.result) return;
  if (msg.previewId) { settlePreview(msg.previewId, msg.result); return; }
  await ready;
  const tabId = sender.tab?.id;
  if (tabId == null) return;
  await recordResult(tabId, msg.result);
  await refreshBadge(sender.tab, state.changes);
  const out = { type: 'checkResult', result: msg.result, tabId };
  if (!link.send(out)) unsent.set(`${tabId} ${msg.result.changeId}`, out);
}

// ---- picker and popup ----

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab ?? null;
}

async function snapshot(tab) {
  return {
    connected: link.connected(),
    profileMismatch: link.profileMismatch(),
    hostMissing: !link.connected() && nativeHostMissing(), // popup: "Run mafw install"
    userScriptsAvailable: await userScriptsAvailable(),
    changes: state.changes.map(change => {
      const error = change.enabled && registrationError(change.id);
      return error ? { ...change, status: 'broken', registrationError: error } : change;
    }),
    jobs: state.jobs,
    config: state.config,
    costs: state.costs,
    tab: tab ? { id: tab.id, url: tab.url } : null,
  };
}

async function broadcast() {
  if (popups.size) {
    const msg = { type: 'mafw/state', ...await snapshot(await activeTab()) };
    for (const port of popups) port.postMessage(msg);
  }
  for (const tabId of pickerTabs) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) { pickerTabs.delete(tabId); continue; }
    chrome.tabs.sendMessage(tabId, { type: 'mafw/state', ...await snapshot(tab) }).catch(() => pickerTabs.delete(tabId));
  }
}

async function openPicker(tabId, args = {}) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (a) => { globalThis.__mafwPickerArgs = a; },
    args: [{ changeId: null, ...args }],
  });
  await chrome.scripting.executeScript({ target: { tabId }, files: PICKER_FILES });
  pickerTabs.add(tabId);
}

// Waits for the companion's answer so the popup can show why something was refused.
const forward = (type, ...keys) => async (msg) => {
  const ack = await link.request({ type, ...Object.fromEntries(keys.map((k) => [k, msg[k]])) });
  return { ok: !!ack.ok, error: ack.error };
};

const handlers = {
  'mafw/manageModels': async () => { await chrome.runtime.openOptionsPage(); return { ok:true }; },
  'mafw/models': async ({ action, agent, id, model, hidden }, sender) => {
    if (sender.url !== chrome.runtime.getURL('src/models/models.html')) throw new Error('Open Models to manage providers.');
    if (!link.connected()) await link.connect();
    return link.request({ type:'models', action, agent, id, model, hidden }, 30000);
  },
  'mafw/voiceStatus': () => link.request({ type: 'voiceStatus' }),
  'mafw/voice': (msg, sender) => voice(link, msg.action, sender.tab.id),
  'mafw/getState': async (msg, sender) => {
    if (!worldReady && await ensureUserScripts()) await syncChanges(state.changes);
    if (!link.connected()) await link.connect(); // e.g. right after `mafw install`
    const tab = msg.tabId != null ? await chrome.tabs.get(msg.tabId).catch(() => null) : sender.tab ?? await activeTab();
    return snapshot(tab);
  },
  'mafw/pick': async (msg, sender) => {
    const tab = sender.tab ?? await activeTab();
    const screenshot = await captureTab(tab).catch(() => null);
    const ack = await link.request({
      type: 'pick', tabId: tab.id, url: tab.url, title: tab.title, prompt: msg.prompt,
      files: msg.files, elements: msg.elements, page: msg.page, screenshot, changeId: msg.changeId ?? null,
      effort: msg.effort, fast: msg.fast,
      model: typeof msg.model === 'string' ? msg.model : null,
    });
    if (ack.ok && ack.jobId) rememberRequest(ack.jobId, msg);
    return { ok: !!ack.ok, jobId: ack.jobId, error: ack.error };
  },
  'mafw/history': ({changeId}, sender) => {
    if (sender.url !== chrome.runtime.getURL('src/popup/popup.html')) throw new Error('Open history in the popup.');
    return link.request({type:'history', changeId});
  },
  'mafw/setChange': forward('setChange', 'changeId', 'patch'),
  'mafw/setRepairModel': ({ changeId, model }, sender) => {
    if (sender.url !== chrome.runtime.getURL('src/popup/popup.html')) throw new Error('Open History to choose a repair model.');
    return link.request({ type: 'setRepairModel', changeId, model });
  },
  'mafw/deleteChange': forward('deleteChange', 'changeId'),
  'mafw/revert': forward('revert', 'changeId', 'version'),
  'mafw/approve': forward('approve', 'jobId'),
  'mafw/reject': forward('reject', 'jobId'),
  'mafw/dock': async (msg, sender) => {
    const req = (await loadRequests()).get(msg.jobId);
    if (!req || !state.jobs.some(job => job.id === msg.jobId && job.tabId === sender.tab?.id)) return {ok:false};
    req.docked = msg.docked === true;
    await chrome.storage.session.set({pickRequests:Object.fromEntries(requests)});
    return {ok:true};
  },
  'mafw/previewImage': (msg, sender) => {
    const job = state.jobs.find(j => j.id === msg.jobId && j.tabId === sender.tab?.id);
    if (!job || new URL(job.url).origin !== sender.origin) throw new Error('No preview for this page');
    return link.request({ type:'previewImage', jobId:job.id, tabId:job.tabId });
  },
  'mafw/resumeJob': async (msg, sender) => {
    const popup = sender.url === chrome.runtime.getURL('src/popup/popup.html');
    const tab = popup ? await chrome.tabs.get(msg.tabId) : sender.tab;
    const job = state.jobs.find(j => j.id === msg.jobId);
    if (!job || !tab?.url || new URL(job.url).origin !== new URL(tab.url).origin ||
        (!popup && job.tabId !== tab.id)) throw new Error('Open the original site first.');
    const ack = await link.request({ type: 'resumeJob', jobId: job.id, tabId: tab.id, url: tab.url });
    if (ack.ok) {
      const req = (await loadRequests()).get(job.id);
      if (!req) await rememberRequest(job.id, job);
      if (popup && job.kind !== 'repair') await openPicker(tab.id, {
        jobId: job.id, prompt: job.prompt, changeId: job.changeId, selectors: req?.selectors,
      });
    }
    return ack;
  },
  'mafw/cancelJob': forward('cancelJob', 'jobId'),
  'mafw/repairNow': async msg => {
    const change = state.changes.find(c => c.id === msg.changeId);
    const tab = change && (await chrome.tabs.query({})).find(t => changeMatchesUrl(change, t.url));
    return link.request({ type: 'repairNow', changeId: msg.changeId, tabId: tab?.id });
  },
  'mafw/undo': forward('undo', 'jobId'),
  'mafw/openPicker': async (msg, sender) => {
    const tabId = msg.tabId ?? sender.tab?.id ?? (await activeTab())?.id;
    await openPicker(tabId, { changeId: msg.changeId ?? null });
    return { ok: true };
  },
};

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  if (sender.tab?.id != null && msg.type !== 'mafw/getState') pickerTabs.add(sender.tab.id);
  ready.then(() => handler(msg, sender))
    .then(respond, (err) => respond({ ok: false, error: err?.message ?? String(err) }));
  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'mafw-popup') return;
  popups.add(port);
  port.onDisconnect.addListener(() => popups.delete(port));
  ready.then(activeTab).then(async (tab) => port.postMessage({ type: 'mafw/state', ...await snapshot(tab) }));
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'toggle-picker') return;
  const id = tab?.id ?? (await activeTab())?.id;
  if (id != null) openPicker(id).catch(() => {}); // chrome:// and store pages cannot be scripted
});

// ---- tabs ----

chrome.webNavigation.onCommitted.addListener(async ({ tabId, frameId }) => {
  if (frameId !== 0) return;
  discardVoice(tabId);
  pickerTabs.delete(tabId);
  await ready;
  await forgetTab(tabId);
});

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (info.status === 'complete') return reattachPicker(tabId);
  if (!info.url && info.status !== 'loading') return;
  await ready;
  await refreshBadge(tab, state.changes);
});

// A reload (preview does one) removes the picker; bring its progress pill back while the job runs,
// with the request (prompt, change, picked elements) so Try again can offer it again.
async function reattachPicker(tabId, finished) {
  await ready;
  if (pickerTabs.has(tabId)) return;
  const job = finished || state.jobs.find((j) => j.tabId === tabId && j.kind !== 'repair' && ACTIVE_JOB.has(j.status));
  if (!job) return;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.url || !job.url || new URL(tab.url).origin !== new URL(job.url).origin) return;
  const req = (await loadRequests()).get(job.id);
  await openPicker(tabId, {
    jobId: job.id, docked:req?.docked, startedAt: job.startedAt, prompt: req?.prompt ?? job.prompt ?? '', selectors: req?.selectors ?? [],
    changeId: req ? req.changeId : job.kind === 'edit' ? job.changeId : null,
  }).catch(() => {});
}

// Kept in storage.session too, so a worker restart during the job does not lose them.
let requestsLoaded = null;
function loadRequests() {
  requestsLoaded ??= chrome.storage.session.get('pickRequests').then((r) => {
    for (const [id, v] of Object.entries(r.pickRequests ?? {})) if (!requests.has(id)) requests.set(id, v);
    return requests;
  }).catch(() => requests);
  return requestsLoaded;
}

async function rememberRequest(jobId, msg) {
  await loadRequests();
  const selectors = (Array.isArray(msg.elements) ? msg.elements : []).map((e) => e?.selector).filter((s) => typeof s === 'string');
  requests.set(jobId, { prompt: String(msg.prompt ?? ''), changeId: msg.changeId ?? null, selectors });
  while (requests.size > 20) requests.delete(requests.keys().next().value);
  await chrome.storage.session.set({ pickRequests: Object.fromEntries(requests) }).catch(() => {});
}

chrome.tabs.onRemoved.addListener((tabId) => {
  discardVoice(tabId);
  pickerTabs.delete(tabId);
  for (const key of unsent.keys()) if (key.startsWith(`${tabId} `)) unsent.delete(key);
  forgetTab(tabId);
});

// Chrome clears user scripts when an extension updates. Wake the new worker
// immediately so its startup sync can restore registrations before the next visit.
chrome.runtime.onInstalled.addListener(() => { void ready; });
chrome.runtime.onStartup.addListener(() => { void ready; });

// ---- keeping the link up ----

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'port' in changes) ready.then(() => link.setPort(changes.port.newValue));
});

chrome.alarms.create('mafw-link', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== 'mafw-link') return;
  await ready;
  link.connect();
  await restoreAfterGrant();
});
