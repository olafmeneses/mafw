// E2E harness: fixture site + companion daemon (temp MAFW_HOME, agent "fake") + Chrome for Testing with
// the unpacked extension, driven with puppeteer-core over CDP.
//
// FINDINGS (Chrome for Testing 159.0.8154.6, measured 2026-12-12 with a throwaway userScripts extension):
// * "Allow user scripts" (per-extension toggle, Chrome 138+): set it over CDP from a chrome://extensions
//   page target: `chrome.developerPrivate.updateExtensionConfiguration({extensionId, userScriptsAccess:
//   true})`. Its callback fires with no lastError; Chrome restarts the extension's service worker and
//   `chrome.userScripts` is defined in the new worker (re-acquire the worker target afterwards).
//   Registered scripts then inject on http pages, including pages with `script-src 'self'` CSP.
//   No command-line flags or --enable-features are needed. The pref is stored in the profile
//   (extensions.settings.<id>), so it survives restarts of the same profile; we don't edit Preferences
//   files by hand (Secure Preferences is MAC-protected, so the developerPrivate route is the reliable one).
// * Headless: the new headless mode (`headless: true` in puppeteer >= 22, i.e. --headless=new) loads
//   unpacked extensions, runs their service worker, and runs userScripts. So the tests run headless;
//   set MAFW_E2E_HEADFUL=1 to watch them on the current DISPLAY/WAYLAND_DISPLAY.
//   Keyboard shortcuts from chrome.commands (Alt+M) are not delivered to headless windows by synthetic
//   key events, so tests open the picker with the `mafw/openPicker` runtime message instead.
// * Extension messaging: a service worker can't chrome.runtime.sendMessage to itself, so tests send
//   `mafw/*` messages from an extension page: the popup opened as a normal tab
//   (chrome-extension://<id>/src/popup/popup.html), which is also how the popup UI is inspected.
// * Key: the extension gets the companion's token from the native messaging host. Chrome on Linux reads
//   host manifests from <user-data-dir>/NativeMessagingHosts, so the harness installs the host into the
//   temp profile (pointing at the temp MAFW_HOME) before Chrome starts, and runs the companion with
//   MAFW_NATIVE_DIRS set to that dir so `mafw start` never writes into the user's real browsers.
// * Port: the extension reads `port` from chrome.storage.local. We set it from the worker over CDP; if the
//   worker doesn't connect within a few seconds we reload the extension (chrome.runtime.reload) so it
//   reads the key at startup. Default port 47771 is never used by the tests (a real daemon could be there).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startFixtureServer } from '../fixtures/server.js';
import { registerHost } from '../../companion/src/windows.js';
import { installNative, HOST_NAME } from '../../companion/src/native.js';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const EXT_DIR = path.join(REPO, 'extension');
export const CLI = path.join(REPO, 'companion/bin/mafw.js');
import { chromePath as CHROME } from '../chrome.js';
export { CHROME };

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Poll fn until it returns a truthy value (returned) or time runs out (throws with the last value). */
export async function waitFor(fn, { timeout = 10000, interval = 100, message = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let last, lastErr;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) { lastErr = e; }
    await sleep(interval);
  }
  throw new Error(`Timed out after ${timeout} ms waiting for ${message}; last=${JSON.stringify(last)?.slice(0, 500)}${lastErr ? ` err=${lastErr.message}` : ''}`);
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

// ---------------------------------------------------------------------------------------------------
// Companion
// ---------------------------------------------------------------------------------------------------
export async function startCompanion({ home, port, defaultRepair, agent = 'fake', extraConfig = {}, nativeDir } = {}) {
  home ||= fs.mkdtempSync(path.join(os.tmpdir(), 'mafw-home-'));
  port ||= await freePort();
  const cfgFile = path.join(home, 'config.json');
  if (!fs.existsSync(cfgFile)) {
    fs.writeFileSync(cfgFile, JSON.stringify({ port, agent, defaultRepair, maxConcurrentJobs: 3, ...extraConfig }, null, 2));
  }
  const logFile = path.join(home, 'companion.log');
  const log = fs.openSync(logFile, 'a');
  const env = { ...process.env, MAFW_TEST_NO_PROBES: '1', MAFW_HOME: home, MAFW_AGENT: agent, MAFW_PORT: String(port), FAKE_AGENT_LOG: path.join(home, 'fake-agent.log') };
  // Never let a test daemon install its host into the real browsers.
  env.MAFW_NATIVE_DIRS = nativeDir || path.join(home, 'NativeMessagingHosts-unused');
  delete env.MAFW_TOKEN;
  // `mafw start` runs the daemon in the foreground.
  const args = (process.env.MAFW_E2E_DAEMON_ARGS || 'start').split(' ');
  const proc = spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', log, log] });
  const base = `http://127.0.0.1:${port}`;
  const c = {
    home, port, base, proc, logFile,
    get token() { return fs.readFileSync(path.join(home, 'token'), 'utf8').trim(); },
    log: () => { try { return fs.readFileSync(logFile, 'utf8'); } catch { return ''; } },
    agentLog: () => { try { return fs.readFileSync(path.join(home, 'fake-agent.log'), 'utf8'); } catch { return ''; } },
    async health() {
      const r = await fetch(base + '/health'); return r.json();
    },
    async api(method, p, body) {
      const r = await fetch(base + p, {
        method, headers: { 'content-type': 'application/json', authorization: `Bearer ${c.token}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const t = await r.text();
      let d; try { d = JSON.parse(t); } catch { d = t; }
      if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${t.slice(0, 300)}`);
      return d;
    },
    changesDir: path.join(home, 'changes'),
    jobsDir: path.join(home, 'jobs'),
    async stop() {
      if (proc.exitCode !== null || proc.signalCode) return;
      const gone = new Promise((r) => proc.once('exit', r));
      proc.kill('SIGTERM');
      await Promise.race([gone, sleep(3000)]);
      if (proc.exitCode === null && !proc.signalCode) { proc.kill('SIGKILL'); await gone; }
    },
  };
  let exited = null;
  proc.once('exit', (code, sig) => { exited = { code, sig }; });
  await waitFor(async () => {
    if (exited) throw new Error(`companion exited early ${JSON.stringify(exited)}:\n${c.log()}`);
    return (await c.health()).ok;
  }, { timeout: 10000, message: `companion /health on ${base}` }).catch((e) => { throw new Error(`${e.message}\n--- companion log ---\n${c.log()}`); });
  return c;
}

// ---------------------------------------------------------------------------------------------------
// Browser + extension
// ---------------------------------------------------------------------------------------------------
async function launchBrowser(profile, browserArgs) {
  const headful = !!process.env.MAFW_E2E_HEADFUL;
  return puppeteer.launch({
    executablePath: CHROME,
    headless: !headful,
    userDataDir: profile,
    pipe: true,
    enableExtensions: true, // drop puppeteer's default --disable-extensions
    defaultViewport: { width: 1280, height: 800 },
    args: [
      `--load-extension=${EXT_DIR}`,
      `--disable-extensions-except=${EXT_DIR}`,
      '--no-first-run', '--no-default-browser-check', '--disable-features=Translate,MediaRouter',
      '--window-size=1280,900', ...browserArgs,
    ],
  });
}

export async function startHarness({ defaultRepair, companion = true, fixtureVersion = 1, agent = 'fake', extraConfig, browserArgs = [] } = {}) {
  const fixture = await startFixtureServer();
  fixture.setVersion(fixtureVersion);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mafw-profile-'));
  const nativeDir = path.join(profile, 'NativeMessagingHosts');
  const comp = companion ? await startCompanion({ defaultRepair, agent, nativeDir, extraConfig }) : null;
  // Without a companion the extension still finds the host (it says "start the companion", not "install").
  const nativeHome = comp ? comp.home : fs.mkdtempSync(path.join(os.tmpdir(), 'mafw-home-'));
  installNative({ dirs: [nativeDir], mafwHome: nativeHome });
  // Only on a disposable hosted runner. Windows locates the manifest via HKCU.
  const ciRegistry = process.platform === 'win32' && process.env.RUNNER_ENVIRONMENT === 'github-hosted'
    && process.env.MAFW_TEST_REGISTRY === '1';
  if (ciRegistry) registerHost(HOST_NAME, path.join(nativeDir, HOST_NAME + '.json'));
  const browser = await launchBrowser(profile, browserArgs);

  const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith('chrome-extension://'), { timeout: 15000 });
  const extId = new URL(swTarget.url()).host;

  const h = {
    fixture, companion: comp, browser, extId, profile,
    popupUrl: `chrome-extension://${extId}/src/popup/popup.html`,
    waitFor, sleep,
    /** Current service worker (it restarts after the userScripts toggle and extension reloads). */
    async sw() {
      const t = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`chrome-extension://${extId}/`), { timeout: 15000 });
      return t.worker();
    },
    async swEval(fn, ...args) {
      for (let i = 0; ; i++) {
        try { return await (await h.sw()).evaluate(fn, ...args); } catch (e) {
          if (i >= 3 || !/Target closed|Session closed|detached|context/i.test(e.message)) throw e;
          await sleep(200);
        }
      }
    },
    _control: null,
    /** An extension page (the popup as a tab) to send runtime messages from. Kept in the background. */
    async control() {
      if (h._control && !h._control.isClosed()) return h._control;
      const front = (await browser.pages()).at(-1);
      const p = await browser.newPage();
      await p.goto(h.popupUrl, { waitUntil: 'domcontentloaded' });
      h._control = p;
      if (front && front !== p && !front.isClosed()) await front.bringToFront();
      return p;
    },
    /** chrome.runtime.sendMessage({type, ...payload}) from an extension page; returns the response. */
    async send(type, payload = {}) {
      const p = await h.control();
      return p.evaluate((msg) => chrome.runtime.sendMessage(msg), { type, ...payload });
    },
    async getState(tabId) { return h.send('mafw/getState', tabId == null ? {} : { tabId }); },
    async open(url, { waitUntil = 'load' } = {}) {
      const page = await browser.newPage();
      await page.goto(url, { waitUntil });
      await page.bringToFront();
      return page;
    },
    /** Chrome tab id of a puppeteer page (matched by a marker in window.name). */
    async tabId(page) {
      const mark = `mafw-e2e-${Math.random().toString(36).slice(2)}`;
      const old = await page.evaluate((m) => { const o = document.title; document.title = m; return o; }, mark);
      try {
        return await waitFor(() => h.swEval(async (m) => (await chrome.tabs.query({ title: m }))[0]?.id, mark), { timeout: 5000, message: 'tab id' });
      } finally {
        await page.evaluate((o) => { document.title = o; }, old).catch(() => {});
      }
    },
    async badge(tabId) {
      return h.swEval(async (tabId) => {
        const text = await chrome.action.getBadgeText({ tabId });
        const color = await chrome.action.getBadgeBackgroundColor({ tabId });
        return { text, color };
      }, tabId);
    },
    async registeredScripts() {
      return h.swEval(async () => (await chrome.userScripts.getScripts()).map((s) => ({ id: s.id, matches: s.matches, world: s.world })));
    },
    /** Wait until the registered user script of a change contains text (bg has synced the new version). */
    async waitRegistered(changeId, text, timeout = 5000) {
      return waitFor(() => h.swEval(async (id, text) => {
        const [s] = await chrome.userScripts.getScripts({ ids: [`mafw-${id}`] });
        return !!s && s.js.some((j) => (j.code || '').includes(text));
      }, changeId, text), { timeout, message: `registered mafw-${changeId} contains ${text}` });
    },
    async openPicker(page, changeId) {
      const tabId = await h.tabId(page);
      await page.bringToFront();
      const r = await h.send('mafw/openPicker', changeId ? { tabId, changeId } : { tabId });
      // The picker host element lives in the page; wait until it reacts to the mouse.
      await sleep(250);
      return { tabId, response: r };
    },
    /** Hover then click the centre of the first element matching selector, with real mouse events. */
    async pickElement(page, selector) {
      const box = await page.evaluate((s) => {
        const r = document.querySelector(s)?.getBoundingClientRect();
        return r && { x: r.x + Math.min(r.width / 2, 40), y: r.y + r.height / 2 };
      }, selector);
      if (!box) throw new Error(`pickElement: nothing matches ${selector}`);
      await page.mouse.move(box.x - 5, box.y - 5);
      await page.mouse.move(box.x, box.y, { steps: 4 });
      await sleep(60);
      await page.mouse.click(box.x, box.y);
      await sleep(100);
    },
    async isHidden(page, selector) {
      return page.evaluate((s) => {
        const el = document.querySelector(s);
        if (!el) return 'missing';
        const cs = getComputedStyle(el);
        return cs.display === 'none' || el.getClientRects().length === 0;
      }, selector);
    },
    async color(page, selector) { return page.evaluate((s) => document.querySelector(s) && getComputedStyle(document.querySelector(s)).color, selector); },
    async waitJob(pred, opts = {}) {
      return waitFor(async () => (await comp.api('GET', '/jobs')).find?.(pred) || (await comp.api('GET', '/jobs')).jobs?.find?.(pred), { timeout: 20000, ...opts });
    },
    async jobs() { const j = await comp.api('GET', '/jobs'); return Array.isArray(j) ? j : j.jobs || []; },
    async changes() { const c = await comp.api('GET', '/changes'); return Array.isArray(c) ? c : c.changes || []; },
    async change(id) { const c = await comp.api('GET', `/changes/${encodeURIComponent(id)}`); return c.change || c; },
    async waitConnected(timeout = 10000) {
      return waitFor(async () => (await comp.health()).extConnected, { timeout, message: 'extension connected to companion' });
    },
    async close() {
      await browser.close().catch(() => {});
      if (ciRegistry) registerHost(HOST_NAME, null);
      await comp?.stop().catch(() => {});
      await fixture.close().catch(() => {});
      if (!process.env.MAFW_E2E_KEEP) {
        fs.rmSync(profile, { recursive: true, force: true });
        fs.rmSync(nativeHome, { recursive: true, force: true });
      } else {
        console.log(`kept profile ${profile}${comp ? ` and MAFW_HOME ${comp.home}` : ''}`);
      }
    },
  };

  await enableUserScripts(browser, extId);
  const port = comp ? comp.port : await freePort(); // nothing listens there when there's no companion
  // Brave may resolve native hosts outside the throwaway profile. Only use this test daemon's key.
  if (comp && /brave/i.test(path.basename(CHROME))) {
    await h.swEval(key => chrome.storage.session.set({ companionKey: key }), { token: comp.token, port });
  }
  await h.swEval(async (port) => { await chrome.storage.local.set({ port }); }, port);
  if (comp) {
    try { await h.waitConnected(4000); } catch {
      // Worker may read the port only at startup: reload the extension and wait again.
      await h.swEval(() => { setTimeout(() => chrome.runtime.reload(), 10); });
      await sleep(800);
      await h.waitConnected(10000);
    }
  }
  return h;
}

/** Turn on "Allow user scripts" for the extension (see FINDINGS at the top). */
export async function enableUserScripts(browser, extId) {
  const page = await browser.newPage();
  try {
    await page.goto(`chrome://extensions/?id=${extId}`, { waitUntil: 'load' });
    const r = await page.evaluate((id) => new Promise((res) => {
      chrome.developerPrivate.updateExtensionConfiguration({ extensionId: id, userScriptsAccess: true },
        () => res(chrome.runtime.lastError?.message || 'ok'));
    }), extId);
    if (r !== 'ok') throw new Error(`updateExtensionConfiguration: ${r}`);
  } finally {
    await page.close();
  }
  // The worker restarts; wait until the new one sees chrome.userScripts.
  await waitFor(async () => {
    const t = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`chrome-extension://${extId}/`), { timeout: 5000 });
    const w = await t.worker();
    return w.evaluate(async () => { try { await chrome.userScripts.getScripts(); return true; } catch { return false; } });
  }, { timeout: 10000, message: 'chrome.userScripts available' });
}

/** Read every file of a change dir as {name: text}. */
export function readChangeFiles(dir) {
  const out = {};
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (f.isFile()) out[f.name] = fs.readFileSync(path.join(dir, f.name), 'utf8');
    else out[f.name + '/'] = fs.readdirSync(path.join(dir, f.name));
  }
  return out;
}

/**
 * Find a control in the picker overlay by accessible name. ARIA queries go through the accessibility
 * tree, so they work for closed shadow roots too.
 */
export async function pickerControl(page, name, { timeout = 5000 } = {}) {
  return page.waitForSelector(`::-p-aria(${name})`, { timeout });
}

/**
 * All text inside shadow roots of the page (the picker overlay), including closed shadow roots and
 * input values/placeholders, via CDP DOM.getDocument({pierce:true}). Returns '' when there is none.
 */
export async function overlayText(page) {
  const s = await page.createCDPSession();
  try {
    const { root } = await s.send('DOM.getDocument', { depth: -1, pierce: true });
    const out = [];
    const walk = (n, inShadow) => {
      if (n.nodeName === 'STYLE' || n.nodeName === 'SCRIPT') return;
      if (n.attributes && n.attributes.some((a, i) => i % 2 === 0 && a === 'hidden')) return;
      if (inShadow) {
        if (n.nodeType === 3 && n.nodeValue.trim()) out.push(n.nodeValue.trim());
        if (n.attributes) {
          for (let i = 0; i < n.attributes.length; i += 2) {
            if (['placeholder', 'aria-label', 'title'].includes(n.attributes[i])) out.push(n.attributes[i + 1]);
          }
        }
      }
      for (const c of n.children || []) walk(c, inShadow);
      for (const sr of n.shadowRoots || []) walk(sr, true);
      if (n.contentDocument) walk(n.contentDocument, inShadow);
    };
    walk(root, false);
    return out.join(' | ');
  } finally { await s.detach().catch(() => {}); }
}

/** Execution contexts created in a page while loading url (to see whether any extension code ran). */
export async function loadAndListContexts(page, url) {
  const s = await page.createCDPSession();
  const ctx = [];
  s.on('Runtime.executionContextCreated', (e) => ctx.push(e.context));
  s.on('Runtime.executionContextsCleared', () => { ctx.length = 0; });
  await s.send('Runtime.enable');
  const t0 = performance.now();
  await page.goto(url, { waitUntil: 'load' });
  const ms = performance.now() - t0;
  await sleep(300); // document_idle scripts
  await s.detach().catch(() => {});
  return { contexts: ctx.map((c) => ({ name: c.name, origin: c.origin, type: c.auxData?.type })), loadMs: ms };
}

// ---------------------------------------------------------------------------------------------------
// Flows shared by the tests
// ---------------------------------------------------------------------------------------------------
const FINAL = ['done', 'failed', 'cancelled', 'awaiting_approval'];

/** Focus the command bar input if we can find it by its accessible name, then type. */
export async function typeInBar(page, text) {
  try {
    const el = await page.waitForSelector('::-p-aria(What should happen?)', { timeout: 1500 });
    await el.focus();
  } catch { /* the bar focuses itself on selection */ }
  await page.keyboard.type(text, { delay: 5 });
}

/** Picker → select element → type prompt → Enter. Resolves with the job once it reaches a final state. */
export async function agentFlow(h, page, selector, prompt, { changeId, timeout = 30000, onRunning } = {}) {
  const before = new Set((await h.jobs()).map((j) => j.id));
  await h.openPicker(page, changeId);
  const preselected = changeId && /What should happen/.test(await overlayText(page));
  if (!preselected) await h.pickElement(page, selector);
  await typeInBar(page, prompt);
  await page.keyboard.press('Enter');
  const job = await waitFor(async () => (await h.jobs()).find((j) => !before.has(j.id)), { message: 'a new job', timeout: 10000 });
  if (onRunning) await onRunning(job);
  return waitFor(async () => {
    const j = (await h.jobs()).find((x) => x.id === job.id);
    return j && FINAL.includes(j.status) && j;
  }, { timeout, message: `job ${job.id} to finish` });
}

export async function requestHide(h, page, selector) {
  const job = await agentFlow(h, page, selector, 'hide this');
  if (job.status !== 'done') throw new Error(job.error || job.status);
  await h.waitRegistered(job.changeId, 'display:none');
  return {changeId:job.changeId, job};
}
