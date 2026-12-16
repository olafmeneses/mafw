// Per-tab badge: red "!" if a change broke in this tab, yellow "•" if a fix waits for approval,
// else the number of enabled changes that run on the tab. Latest check results per tab live in
// storage.session so a restarted worker still knows them; they are dropped on navigation.
import { changeMatchesUrl } from './match.js';

const COLORS = { broken: '#d64545', review: '#d69e2e', count: '#6b6b6b' };
let results = null; // { [tabId]: { [changeId]: {status, version} } }

async function load() {
  results ??= (await chrome.storage.session.get('tabResults')).tabResults ?? {};
  return results;
}
const save = () => chrome.storage.session.set({ tabResults: results });

export async function recordResult(tabId, result) {
  if (result.status === 'skipped') return;
  await load();
  (results[tabId] ??= {})[result.changeId] = { status: result.status, version: result.version };
  await save();
}

export async function forgetTab(tabId) {
  await load();
  if (!(tabId in results)) return false;
  delete results[tabId];
  await save();
  return true;
}

export function badgeFor(url, changes, tabResults = {}) {
  const active = changes.filter((c) => c.enabled !== false && changeMatchesUrl(c, url));
  const broken = active.some((c) => {
    if (['fixing','review'].includes(c.status)) return false;
    const r = tabResults[c.id];
    return r && r.version >= (c.version ?? 0) && (r.status === 'fail' || r.status === 'error');
  });
  if (broken) return { text: '!', color: COLORS.broken };
  if (active.some((c) => c.status === 'review')) return { text: '•', color: COLORS.review };
  if (active.some(c => c.status === 'fixing')) return { text: '…', color: COLORS.review };
  return { text: active.length ? String(active.length) : '', color: COLORS.count };
}

export async function refreshBadge(tab, changes) {
  if (!tab?.id || tab.id < 0) return;
  await load();
  const { text, color } = badgeFor(tab.url, changes, results[tab.id]);
  try {
    await Promise.all([
      chrome.action.setBadgeText({ tabId: tab.id, text }),
      chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color }),
    ]);
  } catch {
    // tab closed meanwhile
  }
}

export async function refreshAllBadges(changes) {
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.map((t) => refreshBadge(t, changes)));
}
