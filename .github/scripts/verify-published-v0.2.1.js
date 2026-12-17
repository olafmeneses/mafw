import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromePath } from '../../tests/chrome.js';

assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
const release = '0.2.1';
const revision = process.env.MAFW_RELEASE_COMMIT;
assert.match(revision, /^[0-9a-f]{40}$/);
const build = revision.slice(0, 12);
const asset = process.env.MAFW_RELEASE_ASSET;
assert.match(asset, /^MAFW-(?:Linux-X64-Setup\.run|Windows-X64-Setup\.exe|macOS-(?:X64|ARM64)-Setup\.dmg)$/);
const downloads = path.resolve('release-download');
function checkedSetup(dir, tag) {
  const file = path.join(dir, asset);
  const sums = fs.readFileSync(path.join(dir, 'SHA256SUMS.txt'), 'utf8');
  const listed = sums.split(/\r?\n/).filter(line => line.endsWith('  ' + asset));
  assert.equal(listed.length, 1);
  const hash = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  assert.equal(hash, listed[0].split(' ')[0]);
  console.log('Verified published ' + tag + ' checksum: ' + asset);
  return file;
}
const setup = checkedSetup(downloads, 'v' + release);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'MAFW published release '));
const user = path.join(root, 'test home');
const state = path.join(root, 'saved state');
const hosts = path.join(root, 'native hosts');
const appData = path.join(root, 'App Data');
const windows = process.platform === 'win32';
const mac = process.platform === 'darwin';
const linux = process.platform === 'linux';
const install = path.join(windows ? appData : user, windows ? 'MAFW' : mac ? 'Library/Application Support/MAFW' : '.local/share/MAFW');
const runtime = path.join(install, windows ? 'node.exe' : 'node');
const cli = path.join(install, 'companion/bin/mafw.js');
const env = { ...process.env, HOME: user, LOCALAPPDATA: appData, MAFW_HOME: state, MAFW_NATIVE_DIRS: hosts, MAFW_TEST_NO_PROBES: '1' };
delete env.GH_TOKEN;
delete env.GITHUB_TOKEN;
const command = (file, args, extra = {}) => execFileSync(file, args, { env, stdio: ['ignore', 'inherit', 'inherit'], timeout: 60000, ...extra });
const health = () => fetch('http://127.0.0.1:47771/health').then(r => r.ok ? r.json() : null).catch(() => null);
const waitFor = async (fn, message) => {
  for (let i = 0; i < 80; i++) {
    const result = await fn();
    if (result) return result;
    await sleep(200);
  }
  throw new Error(message);
};
fs.mkdirSync(user, { recursive: true });
fs.mkdirSync(state, { recursive: true });
let mount, child, perform, uninstalled = false;
async function stopChild() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = once(child, 'close');
  child.kill();
  await gone;
}
try {
  assert.equal(await health(), null);
  if (windows) perform = () => command(setup, []);
  else if (mac) {
    const candidate = path.join(root, 'mounted disk image');
    fs.mkdirSync(candidate);
    command('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', candidate, setup]);
    mount = candidate;
    const app = path.join(mount, 'Install MAFW.app/Contents');
    fs.accessSync(path.join(app, 'MacOS/mafw-setup'), fs.constants.X_OK);
    perform = () => command(path.join(app, 'Resources/MAFW/install.command'), []);
  } else {
    assert.ok(linux);
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const log = path.join(root, 'systemctl.log');
    fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$MAFW_SYSTEMCTL_LOG"\n', { mode: 0o755 });
    env.PATH = bin + ':' + env.PATH;
    env.MAFW_SYSTEMCTL_LOG = log;
    perform = () => {
      command('sh', [setup]);
      assert.match(fs.readFileSync(log, 'utf8'), /--user enable --now mafw\.service/);
      assert.match(fs.readFileSync(path.join(user, '.config/systemd/user/mafw.service'), 'utf8'), /ExecStart=/);
    };
  }
  const guide = path.join(install, 'Finish setup.html');
  if (linux) {
    const baseline = checkedSetup(path.resolve('baseline-download'), 'v0.2.0');
    command('sh', [baseline]);
    const old = JSON.parse(fs.readFileSync(path.join(install, 'extension/manifest.json'), 'utf8'));
    assert.equal(old.version, '0.2.0');
    assert.equal(old.version_name, '0.2.0 (e9a9a0ecf71c)');
    assert.match(fs.readFileSync(guide, 'utf8'), /MAFW 0\.2\.0/);
    const pairing = path.join(state, 'browser-profile');
    const originalProfile = '5e4d3c2b1a09f8e7d6c5b4a39281706f';
    fs.writeFileSync(pairing, originalProfile + '\n');
    perform();
    assert.equal(fs.readFileSync(pairing, 'utf8').trim(), originalProfile);
    assert.equal(JSON.parse(fs.readFileSync(path.join(install, 'extension/manifest.json'), 'utf8')).version, release);
    console.log('Real v0.2.0 to v' + release + ' upgrade preserved existing browser pairing and extension path');
  } else {
    perform();
    await waitFor(health, 'login service did not start after clean install');
    console.log('Clean v' + release + ' install started the login service');
  }
  const stateMarker = path.join(state, 'verification-saved-state');
  fs.writeFileSync(stateMarker, 'keep');
  perform();
  assert.equal(fs.readFileSync(stateMarker, 'utf8'), 'keep');
  const html = fs.readFileSync(guide, 'utf8');
  for (const instruction of ['Finish MAFW setup', 'Load unpacked', 'Allow user scripts', 'Reload', 'MAFW ' + release, 'build ' + build]) assert.ok(html.includes(instruction), instruction);
  const folder = path.join(install, 'extension').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]);
  assert.ok(html.includes('aria-label="Installed extension folder" value="' + folder + '"'), 'setup guide names the installed extension path');
  fs.accessSync(path.join(install, 'setup-voice' + (windows ? '.cmd' : mac ? '.command' : '.sh')));
  console.log('Same-version reinstall preserves state; Finish setup.html and bundled voice wrapper verified');
  if (linux) {
    child = spawn(runtime, [cli, 'start'], { env, stdio: 'inherit' });
  }
  const running = await waitFor(health, 'packaged companion did not start');
  assert.equal(running.version, release);
  assert.equal(running.buildId, build);
  const manifest = JSON.parse(fs.readFileSync(path.join(install, 'extension/manifest.json'), 'utf8'));
  assert.equal(manifest.version_name, release + ' (' + build + ')');
  const status = command(runtime, [cli, 'status'], { encoding: 'utf8', stdio: 'pipe' });
  assert.match(status, new RegExp('build ' + build));
  console.log('Installed companion and extension match: ' + build);
  // Shut down and unregister the installer-managed service before the isolated browser tests.
  // This guarantees that a new profile can exercise the truly missing host state.
  await stopChild();
  command(runtime, [cli, 'uninstall']);
  uninstalled = true;
  await waitFor(async () => !(await health()), 'installed companion did not stop');

  // The downloaded companion, bundled Node and unpacked extension, not the checkout.
  // Import only the test harness and dev dependencies needed to run it.
  fs.cpSync('tests', path.join(install, 'tests'), { recursive: true });
  for (const entry of fs.readdirSync('node_modules')) {
    if (entry === 'ws' || entry.startsWith('.')) continue;
    fs.cpSync(path.join('node_modules', entry), path.join(install, 'node_modules', entry), { recursive: true });
  }
  // Release test probes use temporary browser profiles and the repo's fake provider.
  // Add a test-harness-only switch to launch a profile with no native host registered.
  const harness = path.join(install, 'tests/e2e/harness.js');
  const harnessText = fs.readFileSync(harness, 'utf8');
  for (const marker of ['browserArgs = [] } = {}) {', '  installNative({ dirs: [nativeDir]', '  const ciRegistry = process.platform']) assert.ok(harnessText.includes(marker), marker);
  fs.writeFileSync(harness, harnessText
    .replace('browserArgs = [] } = {}) {', 'browserArgs = [], nativeHost = true } = {}) {')
    .replace('  installNative({ dirs: [nativeDir]', '  if (nativeHost) installNative({ dirs: [nativeDir]')
    .replace('  const ciRegistry = process.platform', '  const ciRegistry = nativeHost && process.platform'));
  fs.writeFileSync(path.join(install, 'tests/e2e/published-help.test.js'), "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { startHarness, waitFor } from './harness.js';\n\nconst dismissedSourceHelp = copy => assert.doesNotMatch(copy, /\\bnpm\\b|extracted MAFW download/i);\nconst textWhen = (popup, pattern, message) => waitFor(async () => {\n  const copy = await popup.evaluate(() => document.body.innerText);\n  return pattern.test(copy) ? copy : null;\n}, { timeout: 15000, message });\n\ntest('downloaded popup shows platform voice setup and packaged reconnect steps', async () => {\n  const h = await startHarness();\n  try {\n    await h.open(h.fixture.url('/'));\n    const popup = await h.control();\n    const voice = await textWhen(popup, /Optional offline voice/, 'optional voice notice');\n    const suffix = process.platform === 'win32' ? '.cmd' : process.platform === 'darwin' ? '.command' : '.sh';\n    assert.ok(voice.includes('Run setup-voice' + suffix + ' in the installed MAFW folder'), voice);\n    dismissedSourceHelp(voice);\n    await h.companion.stop();\n    const offline = await textWhen(popup, /Companion not running/, 'offline recovery notice');\n    assert.match(offline, /Run MAFW Setup again to restart the companion/);\n    assert.match(offline, /reload MAFW on the extensions page/i);\n    assert.match(offline, /Download MAFW Setup/);\n    dismissedSourceHelp(offline);\n  } finally { await h.close(); }\n});\n\ntest('downloaded popup shows packaged first-run recovery without a native host', async () => {\n  const h = await startHarness({ companion: false, nativeHost: false });\n  try {\n    await h.open(h.fixture.url('/'));\n    const popup = await h.control();\n    const missing = await textWhen(popup, /Install the companion/, 'missing native host notice');\n    assert.match(missing, /Download and run MAFW Setup/);\n    assert.match(missing, /open Finish setup\\.html in the installed MAFW folder/);\n    assert.match(missing, /Download MAFW Setup/);\n    dismissedSourceHelp(missing);\n  } finally { await h.close(); }\n});\n");
  const tests = ['tests/e2e/a-hide-prompt.test.js', 'tests/e2e/published-help.test.js'];
  if (linux) tests.push('tests/e2e/c-repair.test.js');
  const browserEnv = { ...env, MAFW_E2E_CHROME: chromePath };
  command(runtime, ['--test', '--test-concurrency=1', '--test-timeout=90000', ...tests],
    { cwd: install, env: browserEnv, timeout: 180000 });
} finally {
  await stopChild();
  if (!uninstalled && fs.existsSync(runtime)) command(runtime, [cli, 'uninstall']);
  if (mount) command('/usr/bin/hdiutil', ['detach', mount]);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
