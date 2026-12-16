import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { tempHome } from './helpers.js';
import { CLI_PATH, REPO_DIR } from '../src/paths.js';
import { EXTENSION_ID, HOST_NAME, encodeMessage, installNative, nativeDirs } from '../src/native.js';

const mafwHome = tempHome();
const run = promisify(execFile);

function fakeHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mafw-native-home-'));
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Talk to a native host the way Chrome does: argv[1] = caller origin, one length-prefixed message. */
function ask(command, origin, msg) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [origin], { stdio: ['pipe', 'pipe', 'inherit'] });
    const chunks = [];
    child.stdout.on('data', (c) => chunks.push(c));
    child.on('error', reject);
    child.on('close', () => {
      const buf = Buffer.concat(chunks);
      resolve(JSON.parse(buf.subarray(4, 4 + buf.readUInt32LE(0)).toString('utf8')));
    });
    child.stdin.end(encodeMessage(msg));
  });
}

test('the pinned id is the one Chrome derives from the manifest key', () => {
  const { key } = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'extension/manifest.json'), 'utf8'));
  const hex = crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  assert.equal([...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join(''), EXTENSION_ID);
});

test('writes the host manifest into every installed Chromium-family browser, Linux and macOS', () => {
  const home = fakeHome();
  for (const d of ['.config/google-chrome', '.config/BraveSoftware/Brave-Browser', '.config/google-chrome-for-testing']) {
    fs.mkdirSync(path.join(home, d), { recursive: true });
  }
  const dirs = nativeDirs({ platform: 'linux', homeDir: home });
  assert.deepEqual(dirs.map((d) => path.relative(home, d)).sort(), [
    '.config/BraveSoftware/Brave-Browser/NativeMessagingHosts',
    '.config/google-chrome-for-testing/NativeMessagingHosts',
    '.config/google-chrome/NativeMessagingHosts',
  ], 'only browsers that exist (no Chromium, Edge, Vivaldi here)');

  const written = installNative({ dirs, mafwHome });
  assert.ok(written.every((w) => w.changed));
  const manifest = JSON.parse(fs.readFileSync(path.join(dirs[0], `${HOST_NAME}.json`), 'utf8'));
  assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${EXTENSION_ID}/`]);
  assert.equal(manifest.name, HOST_NAME);
  assert.equal(manifest.type, 'stdio');
  assert.equal(manifest.path, path.join(mafwHome, 'mafw-native'));
  assert.equal(fs.statSync(manifest.path).mode & 0o777, 0o700);
  assert.match(fs.readFileSync(manifest.path, 'utf8'), new RegExp(`MAFW_HOME='${mafwHome}'`));
  assert.ok(installNative({ dirs, mafwHome }).every((w) => !w.changed), 'idempotent');

  const mac = fakeHome();
  fs.mkdirSync(path.join(mac, 'Library/Application Support/Google/Chrome'), { recursive: true });
  fs.mkdirSync(path.join(mac, 'Library/Application Support/BraveSoftware/Brave-Browser'), { recursive: true });
  assert.deepEqual(nativeDirs({ platform: 'darwin', homeDir: mac }).map((d) => path.relative(mac, d)), [
    'Library/Application Support/Google/Chrome/NativeMessagingHosts',
    'Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts',
  ]);
});

test('the host hands the token and port to our extension only', async () => {
  const dir = path.join(fakeHome(), 'NativeMessagingHosts');
  installNative({ dirs: [dir], mafwHome });
  const host = JSON.parse(fs.readFileSync(path.join(dir, `${HOST_NAME}.json`), 'utf8')).path;
  const reply = await ask(host, `chrome-extension://${EXTENSION_ID}/`, { type: 'token' });
  assert.equal(reply.ok, true);
  assert.equal(reply.token, fs.readFileSync(path.join(mafwHome, 'token'), 'utf8').trim());
  assert.equal(reply.port, 0); // this test home's config
  assert.equal((await ask(host, `chrome-extension://${'b'.repeat(32)}/`, { type: 'token' })).ok, false);
  assert.equal((await ask(host, `chrome-extension://${EXTENSION_ID}/`, { type: 'other' })).ok, false);
});

test('mafw install-native writes to the browsers under HOME (or MAFW_NATIVE_DIRS)', async () => {
  const home = fakeHome();
  fs.mkdirSync(path.join(home, '.config/chromium'), { recursive: true });
  const env = { ...process.env, HOME: home, MAFW_HOME: mafwHome };
  delete env.XDG_CONFIG_HOME;
  delete env.MAFW_NATIVE_DIRS;
  const { stdout } = await run(process.execPath, [CLI_PATH, 'install-native'], { env });
  const file = path.join(home, '.config/chromium/NativeMessagingHosts', `${HOST_NAME}.json`);
  assert.match(stdout, new RegExp(`Wrote ${file}`));
  assert.ok(fs.existsSync(file));

  const only = path.join(fakeHome(), 'hosts');
  await run(process.execPath, [CLI_PATH, 'install-native'], { env: { ...env, MAFW_NATIVE_DIRS: only } });
  assert.ok(fs.existsSync(path.join(only, `${HOST_NAME}.json`)));

  const none = await run(process.execPath, [CLI_PATH, 'install-native'], { env: { ...env, HOME: fakeHome() } }).catch((e) => e);
  assert.equal(none.code, 1);
  assert.match(none.stdout, /No Chrome, Chromium, Brave/);
});
