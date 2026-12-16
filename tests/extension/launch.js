// Launch Chrome for Testing with the MAFW extension loaded, over plain CDP (no dependencies).
//
//   const chrome = await launchChrome({ port });   // port = companion WebSocket port the extension uses
//   chrome.extensionId, chrome.cdp.send(method, params, sessionId), chrome.evalInWorker(expr), chrome.close()
//
// `mafwHome` (a MAFW home with a token): the native messaging host is installed into the temp profile
// (Chrome on Linux reads <user-data-dir>/NativeMessagingHosts), so the extension gets that token the
// same way it does for real, and nothing is written to the user's own browsers.
//
// The "Allow user scripts" toggle is switched on by calling
// chrome.developerPrivate.updateExtensionConfiguration({extensionId, userScriptsAccess: true})
// from a chrome://extensions page; the extension's service worker then reloads with chrome.userScripts.

import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installNative } from '../../companion/src/native.js';

const EXTENSION_DIR = resolve(fileURLToPath(new URL('../../extension/', import.meta.url)));
import { chromePath as DEFAULT_CHROME } from '../chrome.js';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchChrome({ port, profileDir, headless = true, chromePath, extensionDir = EXTENSION_DIR, mafwHome } = {}) {
  const ownProfile = !profileDir;
  profileDir ??= await mkdtemp(join(tmpdir(), 'mafw-chrome-'));
  if (mafwHome) installNative({ dirs: [join(profileDir, 'NativeMessagingHosts')], mafwHome });
  const bin = chromePath ?? process.env.MAFW_CHROME ?? DEFAULT_CHROME;
  const args = [
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-port=0',
    `--load-extension=${extensionDir}`,
    `--disable-extensions-except=${extensionDir}`,
    '--no-first-run', '--no-default-browser-check', '--disable-search-engine-choice-screen',
    '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--disable-features=Translate,MediaRouter,OptimizationHints',
    '--window-size=1280,900',
    ...(headless ? ['--headless=new'] : []),
    'about:blank',
  ];
  const proc = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });

  const cdp = await connect(await devtoolsUrl(profileDir, proc, () => stderr));
  const close = async () => {
    cdp.close();
    proc.kill('SIGTERM');
    await Promise.race([new Promise((r) => proc.once('exit', r)), sleep(3000)]);
    if (proc.exitCode === null) proc.kill('SIGKILL');
    if (ownProfile) await rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };

  try {
    const extensionId = (await waitForWorker(cdp)).match(/^chrome-extension:\/\/([a-p]{32})\//)[1];
    await allowUserScripts(cdp, extensionId);
    const handle = { cdp, extensionId, profileDir, close, proc };
    handle.evalInWorker = (expression) => evalInWorker(cdp, extensionId, expression);
    if (port) await handle.evalInWorker(`chrome.storage.local.set({ port: ${Number(port)} })`);
    if (process.env.MAFW_DEBUG) await logWorker(cdp, extensionId);
    return handle;
  } catch (err) {
    await close();
    throw err;
  }
}

async function devtoolsUrl(profileDir, proc, stderr) {
  const file = join(profileDir, 'DevToolsActivePort');
  for (let i = 0; i < 200; i++) {
    if (proc.exitCode !== null) throw new Error(`Chrome exited (${proc.exitCode}): ${stderr()}`);
    if (existsSync(file)) {
      const [p, path] = (await readFile(file, 'utf8')).trim().split('\n');
      if (p && path) return `ws://127.0.0.1:${p}${path}`;
    }
    await sleep(50);
  }
  throw new Error(`Chrome did not open its DevTools port: ${stderr()}`);
}

// Minimal CDP client over Node's global WebSocket, flat sessions.
export async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error(`CDP connect failed: ${url}`)); });
  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id !== undefined) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p?.reject(new Error(`${msg.error.message} ${msg.error.data ?? ''}`.trim()));
      else p?.resolve(msg.result);
    } else for (const fn of listeners) fn(msg);
  };
  return {
    send(method, params = {}, sessionId) {
      const id = ++nextId;
      ws.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    close() { ws.close(); },
  };
}

async function waitForWorker(cdp, previous) {
  for (let i = 0; i < 200; i++) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const sw = targetInfos.find((t) => t.type === 'service_worker' && t.url.endsWith('/src/bg/background.js')
      && t.targetId !== previous);
    if (sw) return sw.url;
    await sleep(50);
  }
  throw new Error('Extension service worker did not start');
}

// Evaluate an expression in a page target and return its value (awaits promises).
export async function evaluate(cdp, sessionId, expression) {
  const { result, exceptionDetails } = await cdp.send('Runtime.evaluate',
    { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

export async function openPage(cdp, url) {
  const { targetId } = await cdp.send('Target.createTarget', { url });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  return { targetId, sessionId, close: () => cdp.send('Target.closeTarget', { targetId }) };
}

async function allowUserScripts(cdp, extensionId) {
  const page = await openPage(cdp, 'chrome://extensions');
  try {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(cdp, page.sessionId, 'typeof chrome.developerPrivate === "object"')) break;
      await sleep(50);
    }
    await evaluate(cdp, page.sessionId, `chrome.developerPrivate.updateExtensionConfiguration(
      { extensionId: ${JSON.stringify(extensionId)}, userScriptsAccess: true })`);
  } finally {
    await page.close();
  }
  // The toggle restarts nothing; wait until the worker sees the API.
  for (let i = 0; i < 100; i++) {
    const ok = await evalInWorker(cdp, extensionId, 'typeof chrome.userScripts?.getScripts === "function"').catch(() => false);
    if (ok) return;
    await sleep(50);
  }
  throw new Error('chrome.userScripts did not become available');
}

// MAFW_DEBUG=1: print the service worker's console and uncaught errors.
async function logWorker(cdp, extensionId) {
  const { targetInfos } = await cdp.send('Target.getTargets');
  const sw = targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${extensionId}/`));
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true });
  cdp.on(({ method, params, sessionId: s }) => {
    if (s !== sessionId) return;
    if (method === 'Runtime.consoleAPICalled') {
      console.error(`[sw ${params.type}]`, ...params.args.map((a) => a.value ?? a.description));
    } else if (method === 'Runtime.exceptionThrown') {
      console.error('[sw exception]', params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    }
  });
  await cdp.send('Runtime.enable', {}, sessionId);
}

async function evalInWorker(cdp, extensionId, expression) {
  const { targetInfos } = await cdp.send('Target.getTargets');
  const sw = targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${extensionId}/`));
  if (!sw) throw new Error('Extension service worker not running');
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true });
  try {
    return await evaluate(cdp, sessionId, expression);
  } finally {
    await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
  }
}
