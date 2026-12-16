// Native messaging: how the extension gets the companion's key without the user copying anything.
// Chrome starts the host named HOST_NAME only for the origins in its manifest (our pinned extension id),
// so no web page, other extension or other local user can ask it for the key.
import { buildLauncher, registerHost } from './windows.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BIN_DIR, home } from './paths.js';

/** Derived from the public "key" in extension/manifest.json (sha256 of the DER, first 32 hex → a-p). */
export const EXTENSION_ID = 'alnanochaieobjjjpppombonnbcolbgn';
export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;
export const HOST_NAME = 'dev.mafw.companion';

/** User data dirs of Chromium-family browsers. Each reads <dir>/NativeMessagingHosts/<name>.json. */
export function browserDirs(platform = process.platform, homeDir = os.homedir()) {
  if (platform === 'darwin') {
    const base = path.join(homeDir, 'Library/Application Support');
    return ['Google/Chrome', 'Google/Chrome Beta', 'Google/Chrome Canary', 'Google/Chrome for Testing', 'Chromium',
      'BraveSoftware/Brave-Browser', 'BraveSoftware/Brave-Browser-Beta', 'BraveSoftware/Brave-Browser-Nightly',
      'Microsoft Edge', 'Microsoft Edge Beta', 'Microsoft Edge Dev', 'Vivaldi'].map((d) => path.join(base, d));
  }
  const base = process.env.XDG_CONFIG_HOME && homeDir === os.homedir() ? process.env.XDG_CONFIG_HOME : path.join(homeDir, '.config');
  return ['google-chrome', 'google-chrome-beta', 'google-chrome-unstable', 'google-chrome-for-testing', 'chromium',
    'BraveSoftware/Brave-Browser', 'BraveSoftware/Brave-Browser-Beta', 'BraveSoftware/Brave-Browser-Nightly',
    'microsoft-edge', 'microsoft-edge-beta', 'microsoft-edge-dev', 'vivaldi', 'vivaldi-snapshot'].map((d) => path.join(base, d));
}

/**
 * Where to write the host manifest: env MAFW_NATIVE_DIRS (path-delimited, used by tests so they never
 * touch the real browsers), else NativeMessagingHosts in every browser dir that exists.
 */
export function nativeDirs({ platform, homeDir } = {}) {
  if (process.env.MAFW_NATIVE_DIRS) return process.env.MAFW_NATIVE_DIRS.split(path.delimiter).filter(Boolean);
  if ((platform ?? process.platform) === 'win32') return [path.join(home(), 'NativeMessagingHosts')];
  return browserDirs(platform, homeDir).filter((d) => fs.existsSync(d)).map((d) => path.join(d, 'NativeMessagingHosts'));
}

/**
 * The executable Chrome starts: a shell script with absolute paths (Chrome's PATH may not have node,
 * e.g. with fnm/nvm) and this MAFW_HOME, next to the token it hands out.
 */
export function hostScript(mafwHome = home()) {
  const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
  return `#!/bin/sh
# MAFW native messaging host (written by mafw install-native). Hands the companion key to the extension.
MAFW_HOME=${q(mafwHome)} exec ${q(fs.realpathSync(process.execPath))} ${q(path.join(BIN_DIR, 'mafw-native.js'))} "$@"
`;
}

export function hostManifest(scriptPath) {
  return {
    name: HOST_NAME,
    description: 'MAFW companion key for the MAFW extension',
    path: scriptPath,
    type: 'stdio',
    allowed_origins: [`${EXTENSION_ORIGIN}/`],
  };
}

function writeIfChanged(file, text, mode) {
  let same = false;
  try {
    same = fs.readFileSync(file, 'utf8') === text;
  } catch {
    /* missing */
  }
  if (!same) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode });
  }
  fs.chmodSync(file, mode);
  return !same;
}

/**
 * Write the host script and its manifest into every NativeMessagingHosts dir. Idempotent.
 * Returns [{ file, changed }] for the manifests.
 */
export function installNative(options = {}) {
  const { dirs = nativeDirs(), mafwHome = home() } = options;
  fs.mkdirSync(mafwHome, { recursive: true, mode: 0o700 });
  const windows = process.platform === 'win32';
  const script = windows ? buildLauncher(mafwHome) : path.join(mafwHome, 'mafw-native');
  if (!windows) writeIfChanged(script, hostScript(mafwHome), 0o700);
  const text = JSON.stringify(hostManifest(script), null, 2) + '\n';
  return dirs.map((dir) => {
    const file = path.join(dir, `${HOST_NAME}.json`);
    const changed = writeIfChanged(file, text, 0o644);
    if (windows && !options.dirs && !process.env.MAFW_NATIVE_DIRS) registerHost(HOST_NAME, file);
    return { file, changed };
  });
}

export function uninstallNative(options = {}) {
  const { dirs = nativeDirs() } = options;
  if (process.platform === 'win32' && !options.dirs && !process.env.MAFW_NATIVE_DIRS) registerHost(HOST_NAME, null);
  const removed = [];
  for (const dir of dirs) {
    const file = path.join(dir, `${HOST_NAME}.json`);
    if (fs.existsSync(file)) {
      fs.rmSync(file);
      removed.push(file);
    }
  }
  return removed;
}

// ---- the host itself (companion/bin/mafw-native.js) ----

/** Read one native message (uint32 length, native byte order = little endian on every target, JSON). */
export function readMessage(input) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 4) return;
      const len = buf.readUInt32LE(0);
      if (len > 1024 * 1024) return done(new Error('Message too large'));
      if (buf.length < 4 + len) return;
      try {
        done(null, JSON.parse(buf.subarray(4, 4 + len).toString('utf8')));
      } catch (err) {
        done(err);
      }
    };
    const onEnd = () => done(new Error('No message'));
    function done(err, msg) {
      input.off('data', onData);
      input.off('end', onEnd);
      if (err) reject(err);
      else resolve(msg);
    }
    input.on('data', onData);
    input.on('end', onEnd);
  });
}

export function encodeMessage(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

/** Answer {type:"token"} with {ok, token, port}. `origin` is the caller Chrome passes as argv[2]. */
export async function answerNative(msg, origin, { ensureToken, loadConfig }) {
  if (origin && !origin.startsWith(`${EXTENSION_ORIGIN}/`)) return { ok: false, error: 'Unknown caller' };
  if (msg?.type !== 'token') return { ok: false, error: `Unknown message ${msg?.type}` };
  return { ok: true, token: ensureToken(), port: loadConfig().port };
}
