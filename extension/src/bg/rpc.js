// RPC methods the companion calls so agents can see and touch the live page.
// Page code runs through chrome.userScripts.execute in the USER_SCRIPT world, so page CSP does not
// block it; inspectCode wraps results as JSON so errors come back as messages.
import { loadRuntime, changeCode, checkerCode, inspectCode, cssOnly, takeBackCode } from './code.js';
import { changeMatchesUrl } from './match.js';
import { resolveTab, reloadTab } from './tabs.js';
import { userScriptsAvailable, suppressToken, rotateSuppressToken, synced, validateRegistration } from './registry.js';

const EXEC_TIMEOUT_MS = 15000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const drafts = new Map(); // job -> last live draft, for rollback on failure or cancellation
const previews = new Map(); // previewId -> resolve(result)
const previewTabs = new Set(); // one page mutation at a time per tab

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })])
    .finally(() => clearTimeout(timer));
}

async function execute(tabId, code, { world = 'USER_SCRIPT', timeoutMs = EXEC_TIMEOUT_MS, documentId } = {}) {
  const target = { tabId, ...(documentId && { documentIds: [documentId] }) };
  const run = chrome.userScripts.execute({ target, world, js: [{ code }] });
  const [res] = await withTimeout(run, timeoutMs, 'The page did not answer in time');
  if (res?.error) throw new Error(res.error);
  return res?.result;
}

async function inspect(tabId, expr) {
  const json = await execute(tabId, inspectCode(await loadRuntime(), expr));
  if (typeof json !== 'string') throw new Error('The code did not run');
  const out = JSON.parse(json);
  if ('error' in out) throw new Error(out.error);
  return out.ok;
}

// The checker reports preview results through onUserScriptMessage; background.js hands them here.
export function settlePreview(previewId, result) {
  const resolve = previews.get(previewId);
  previews.delete(previewId);
  resolve?.(result);
  return !!resolve;
}

let lastCapture = 0;
// captureVisibleTab allows 2 calls a second and only sees the active tab of a window.
export async function captureTab(tab) {
  const wait = lastCapture + 550 - Date.now();
  lastCapture = Date.now() + Math.max(wait, 0);
  if (wait > 0) await sleep(wait);
  // Do not steal focus or capture an unrelated tab if the user moved on during the throttle.
  async function checkActive() {
    const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    if (active?.id !== tab.id || active.url !== tab.url || active.pendingUrl)
      throw new Error('Bring the page back to the foreground for a screenshot.');
  }
  await checkActive();
  const hide = hide => chrome.tabs.sendMessage(tab.id, { type: 'mafw/capture', hide }).catch(() => {});
  try {
    await withTimeout(hide(true), 1500, 'The page is not visible.');
    await checkActive();
    const data = await chrome.tabs.captureVisibleTab(tab.windowId, { format:'png' });
    await checkActive();
    return data;
  } finally { await hide(false); }
}

const methods = {
  async query(tab, { selector, limit = 20, html = true }) {
    if (!selector) throw new Error('query needs a selector');
    return inspect(tab.id, `queryElements(${JSON.stringify(selector)}, ${Number(limit) || 20}, ${html !== false})`);
  },

  async html(tab, { selector = 'body', max = 30000 }) {
    return inspect(tab.id, `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error(${JSON.stringify(`Nothing matches ${selector}`)});
      return cleanHtml(el, ${Number(max) || 30000});
    })()`);
  },

  async eval(tab, { code }) {
    try {
      return await inspect(tab.id, `(async function () {\n${code}\n}).call(undefined)`);
    } catch (err) {
      if (err.message !== 'The code did not run') throw err;
      // It did not parse; ask the page for the syntax error (the USER_SCRIPT world allows eval).
      throw new Error(await execute(tab.id, `try { new (async () => {}).constructor(${JSON.stringify(code)}); 'The code did not run' }
        catch (e) { \`\${e.name}: \${e.message}\` }`) ?? err.message);
    }
  },

  async screenshot(tab) {
    return { dataUrl: await captureTab(tab) };
  },

  async reload(tab) {
    await reloadTab(tab.id);
    return { ok: true };
  },

  // Reload without the committed version of this change (if any), inject the draft, run its check.
  // The flag carries the change's suppress token (see code.js); it is removed after the reload and the
  // token rotated, so the page, which can read sessionStorage, cannot replay it.
  async preview(tab, { script = '', check = {}, world, matches, excludeMatches, runAt, changeId, jobId, visual }, state) {
    const rt = await loadRuntime();
    const id = changeId ?? 'draft';
    const previous = drafts.get(jobId);
    const change = state.changes?.find(c => c.id === changeId);
    const repair = state.jobs?.some(j => j.id === jobId && j.kind === 'repair');
    const ids = [id, ...(state.jobs || []).filter(j => j.kind === 'create' && j.changeId === id).map(j => 'draft--' + j.id)];
    const transient = !jobId; // the standalone MCP/API preview has no job to roll it back later
    const frame = () => chrome.webNavigation.getFrame({ tabId:tab.id, frameId:0 });
    const checkScope = (f) => {
      if (!f?.documentId || origin(f.url) !== origin(tab.url)) throw new Error('The preview left the original site');
      if (matches && !changeMatchesUrl({ matches, excludeMatches }, f.url)) {
        throw new Error('The draft is not set to run on the preview page. Check its URL matches and exclusions.');
      }
    };
    checkScope(await frame());
    if (matches) {
      // Programmatic injection on a loaded document cannot verify early-JS execution.
      if (!cssOnly(script) && runAt && runAt !== 'document_idle') {
        throw new Error('This preview cannot verify JavaScript at document_start or document_end. Use document_idle.');
      }
      await validateRegistration({ script, world, matches, excludeMatches, runAt });
    }
    // A style-only draft can be replaced without losing scroll, form state or the running overlay.
    // Standalone edits restore by reloading the current registration, not by reinstalling
    // a stale snapshot of the old change if the user disabled or updated it during preview.
    const live = !repair && (!transient || !change) && cssOnly(script) && cssOnly(previous?.script ?? change?.script ?? '');
    let active = await frame();
    checkScope(active);
    let previewId;
    try {
      if (live) {
        await swapInPage(tab.id, { ids, url: active.url, documentId: active.documentId });
        active = await frame();
      } else {
        if (change) {
          const flag = JSON.stringify(JSON.stringify({ changeId, until: Date.now() + 30000, sig: await suppressToken(changeId) }));
          await execute(tab.id, `try { sessionStorage.setItem('mafw:suppress', ${flag}) } catch {}`, { documentId: active.documentId });
        }
        try {
          await reloadTab(tab.id);
          active = await frame();
        } finally {
          if (change) {
            if (active && origin(active.url) === origin(tab.url)) {
              await execute(tab.id, `try { sessionStorage.removeItem('mafw:suppress') } catch {}`, { documentId: active.documentId }).catch(() => {});
            }
            await rotateSuppressToken(changeId);
          }
        }
      }
      checkScope(active);
      if (jobId && !repair) drafts.set(jobId, { tabId:tab.id, ids, script, url:active.url, documentId:active.documentId });
      await execute(tab.id, changeCode(rt, id, script), { world: world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT', documentId:active.documentId });
      previewId = crypto.randomUUID();
      const result = new Promise((resolve) => previews.set(previewId, resolve));
      await execute(tab.id, checkerCode(rt, { changeId: id, version: null, check, previewId }), { documentId:active.documentId });
      const report = await withTimeout(result, (check.timeoutMs ?? 6000) + 5000, 'The check did not report');
      const before = await frame();
      if (!before || before.documentId !== active.documentId || before.url !== report.url) throw new Error('The preview page changed. Preview again.');
      checkScope(before);
      if (!visual || report.status !== 'pass') return report;
      const { dataUrl } = await methods.screenshot(await chrome.tabs.get(tab.id));
      if ((await frame())?.documentId !== before.documentId) throw new Error('The preview navigated. Preview again.');
      return { ...report, image:dataUrl };
    } finally {
      if (previewId) previews.delete(previewId);
      if (transient && active?.documentId && origin(active.url) === origin(tab.url)) {
        await swapInPage(tab.id, {
          ids, was: [script], forceReload: !live,
          url: active.url, documentId: active.documentId,
        });
      }
    }
  },
};

/**
 * Make an open tab show another version of a change without waiting for the user to reload: undo of a
 * done job, a fix that waits for approval (it must not stay on the page), an approved fix.
 * ids: change ids whose effects go (the committed id, a create's draft id); was: the scripts that may
 * be on the page; next: the change to run instead (null = nothing). CSS-only scripts are swapped in
 * place; anything else, or a page whose runtime predates `remove`, gets a reload once the
 * registrations are up to date. Returns 'live' | 'reloaded' | 'skipped'.
 */
export async function swapInPage(tabId, { ids, was = [], next = null, url = null, documentId = null, forceReload = false }) {
  const tab = tabId == null ? null : await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !await userScriptsAvailable() || !/^https?:/.test(tab.url ?? '')) return 'skipped';
  if (url && origin(tab.url) !== origin(url)) return 'skipped'; // the user went somewhere else
  if (documentId && (await chrome.webNavigation.getFrame({ tabId, frameId:0 }).catch(() => null))?.documentId !== documentId) return 'skipped';
  if (!forceReload && (!next?.enabled || cssOnly(next.script)) && was.filter((s) => s != null).every(cssOnly)) {
    const code = takeBackCode(ids);
    const gone = await Promise.all(['USER_SCRIPT', 'MAIN'].map((world) => execute(tab.id, code, { world, documentId }).catch(() => false)));
    if (gone.every((r) => r === true)) {
      if (next && next.enabled !== false && typeof next.script === 'string') {
        const rt = await loadRuntime();
        await execute(tab.id, changeCode(rt, next.id, next.script), { world: next.world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT', documentId });
        if (next.check) await execute(tab.id, checkerCode(rt, { changeId: next.id, version: next.version, check: next.check }), { documentId });
      }
      return 'live';
    }
  }
  await synced();
  if (documentId && (await chrome.webNavigation.getFrame({ tabId, frameId:0 }).catch(() => null))?.documentId !== documentId) return 'skipped';
  await reloadTab(tab.id);
  return 'reloaded';
}

function origin(url) {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

export async function finishPreview(job, changes) {
  const draft = drafts.get(job.id);
  if (!draft || !['failed','cancelled','done'].includes(job.status)) return;
  drafts.delete(job.id);
  const next = changes.find(c => c.id === job.changeId);
  if (job.status === 'done') {
    // Replace a create's temporary CSS id, so it remains reversible after the job leaves recent history.
    if (!next || !cssOnly(draft.script)) return;
    const tab = await chrome.tabs.get(draft.tabId).catch(() => null);
    if (!tab || origin(tab.url) !== origin(draft.url)) return;
    const target = { documentId: draft.documentId };
    const code = `globalThis[Symbol.for('mafw.core')]?.adopt?.(${JSON.stringify(draft.ids[0])}, ${JSON.stringify(next.id)})`;
    await execute(tab.id, code, { ...target, world: next.world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT' });
    return execute(tab.id, checkerCode(await loadRuntime(), { changeId: next.id, version: next.version, check: next.check }), target);
  }
  return swapInPage(draft.tabId, { ids:draft.ids, was:[draft.script], next, url:draft.url, documentId:draft.documentId });
}

export async function handleRpc({ method, params = {} }, state) {
  if (method === 'setupStatus') {
    const { version, version_name } = chrome.runtime.getManifest();
    return { version, display: version_name || version, scripts: await userScriptsAvailable() };
  }
  if (method === 'setupDetails') {
    await chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id });
    return { ok: true };
  }
  if (method === 'tabs') {
    const tabs = await chrome.tabs.query({});
    const onSite = (url) => {
      if (!params.site) return true;
      try {
        const host = new URL(url).hostname.replace(/^www\./, '');
        return host === params.site || host.endsWith(`.${params.site}`);
      } catch {
        return false;
      }
    };
    return tabs.filter((t) => /^https?:/.test(t.url ?? '') && onSite(t.url))
      .map((t) => ({ tabId: t.id, url: t.url, title: t.title, active: t.active }));
  }
  if (!Object.hasOwn(methods, method)) throw new Error(`Unknown method ${method}`);
  if (!await userScriptsAvailable()) throw new Error('Turn on "Allow user scripts" for MAFW in chrome://extensions');
  const repair = params.jobId && state.jobs?.find(j => j.id === params.jobId && j.kind === 'repair');
  if (repair && method === 'screenshot') throw new Error('Repair previews are off screen');
  const tab = await resolveTab(params, state, !!repair);
  // An agent works on one site: if its tab has gone somewhere else (the user navigated, or the agent
  // did), it must not read or script that other site.
  if ((params.jobId || method === 'preview') && params.url && origin(tab.url) !== origin(params.url)) {
    const target = params.jobId ? "The job's tab" : 'The target tab';
    throw new Error(`${target} is now on ${origin(tab.url) || 'another page'}, not ${origin(params.url)}`);
  }
  if (method !== 'preview') return methods[method](tab, params, state);
  if (previewTabs.has(tab.id)) throw new Error('Another preview is already running on this tab. Try again when it finishes.');
  previewTabs.add(tab.id);
  try {
    return await methods.preview(tab, params, state);
  } finally {
    previewTabs.delete(tab.id);
  }
}
