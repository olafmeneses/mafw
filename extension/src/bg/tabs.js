// Finding the tab an RPC is about, and the background tabs opened for jobs whose tab is gone.
import { changeMatchesUrl } from './match.js';

const TERMINAL = new Set(['done', 'failed', 'cancelled']);
let jobTabs = null; // { [jobId]: tabId } tabs we opened; persisted in storage.session

let loading;
function loadJobTabs() {
  return loading ??= chrome.storage.session.get('jobTabs').then(saved => jobTabs = saved.jobTabs ?? {});
}
const saveJobTabs = () => chrome.storage.session.set({ jobTabs });

const getTab = (tabId) => (tabId == null ? Promise.resolve(null) : chrome.tabs.get(tabId).catch(() => null));

// Resolves with the tab when its next load completes (or now, with `orNow`, if it already has).
function waitForComplete(tabId, { orNow = false, reload = false, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const done = (fn, arg) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      if (reload) chrome.webNavigation.onCommitted.removeListener(onCommitted);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      fn(arg);
    };
    // A just-opened tab can finish its first load after we request a reload. Never
    // inject a draft into the disappearing frame while waiting for the new document.
    let committed = !reload;
    const onCommitted = event => {
      if (event.tabId === tabId && event.frameId === 0) committed = true;
    };
    if (reload) chrome.webNavigation.onCommitted.addListener(onCommitted);
    const onUpdated = (id, info, tab) => { if (committed && id === tabId && info.status === 'complete') done(resolve, tab); };
    const onRemoved = (id) => { if (id === tabId) done(reject, new Error('The tab was closed')); };
    const timer = setTimeout(() => done(reject, new Error('The page did not finish loading')), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    if (orNow) getTab(tabId).then((tab) => { if (tab?.status === 'complete') done(resolve, tab); });
  });
}

export async function reloadTab(tabId) {
  const loaded = waitForComplete(tabId, { reload:true });
  await chrome.tabs.reload(tabId);
  return loaded;
}

// params.tabId if it still exists; else, for the job behind the request (params.jobId, or the job
// that was using that tabId), the tab we opened for it, an open tab where its change runs or with
// its URL, or a new background tab with its URL (closed when the job ends).
const opening = new Map();
export function resolveTab(params, state, isolated = false) {
  // A repair fetches HTML and several selectors in parallel. All share one fully loaded tab.
  if (!isolated) return findTab(params, state, false);
  const id = params.jobId;
  if (!opening.has(id)) opening.set(id, findTab(params, state, true).finally(() => opening.delete(id)));
  return opening.get(id);
}

async function findTab(params, state, isolated) {
  const tab = await getTab(params.tabId);
  if (tab && !isolated) return tab;
  const job = state.jobs?.find((j) => j.id === params.jobId)
    ?? state.jobs?.find((j) => params.tabId != null && j.tabId === params.tabId && !TERMINAL.has(j.status));
  const url = params.url ?? job?.url;
  const tabs = await loadJobTabs();
  const own = job && await getTab(tabs[job.id]);
  if (own) return own;
  const change = state.changes?.find((c) => c.id === (params.changeId ?? job?.changeId));
  const open = (await chrome.tabs.query({})).filter((t) => /^https?:/.test(t.url ?? ''));
  const found = open.find((t) => url && t.url === url)
    ?? (change && open.find((t) => changeMatchesUrl(change, t.url)))
    ?? (url && open.find((t) => new URL(t.url).origin === new URL(url).origin));
  if (found && !isolated) return found;
  if (!url) throw new Error(params.tabId == null ? 'No tab given' : `Tab ${params.tabId} is gone`);
  // A capture only sees the active tab in its own window. Never activate a draft in the user's window.
  const created = isolated ? (await chrome.windows.create({ url, focused:false, type:'popup',
    width:tab?.width || 1280, height:tab?.height || 800 })).tabs[0] : await chrome.tabs.create({ url, active: false });
  if (job) {
    tabs[job.id] = created.id;
    await saveJobTabs();
  }
  return waitForComplete(created.id, { orNow: true });
}

// Close the background tab a job borrowed once the job is over.
export async function releaseJobTab(job) {
  if (!TERMINAL.has(job.status) && job.status !== 'awaiting_approval') return;
  await opening.get(job.id)?.catch(() => {});
  const tabs = await loadJobTabs();
  const tabId = tabs[job.id];
  if (tabId == null) return;
  delete tabs[job.id];
  await saveJobTabs();
  await chrome.tabs.remove(tabId).catch(() => {});
}
