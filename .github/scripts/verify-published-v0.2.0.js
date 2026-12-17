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
const release = '0.2.0';
const build = 'e9a9a0ecf71c';
const asset = process.env.MAFW_RELEASE_ASSET;
assert.match(asset, /^MAFW-(?:Linux-X64-Setup\.run|Windows-X64-Setup\.exe|macOS-(?:X64|ARM64)-Setup\.dmg)$/);
const downloads = path.resolve('release-download');
const setup = path.join(downloads, asset);
const sums = fs.readFileSync(path.join(downloads, 'SHA256SUMS.txt'), 'utf8');
const listed = sums.split(/\r?\n/).filter(line => line.endsWith('  ' + asset));
assert.equal(listed.length, 1);
const hash = createHash('sha256').update(fs.readFileSync(setup)).digest('hex');
assert.equal(hash, listed[0].split(' ')[0]);
console.log('Verified published release checksum: ' + asset);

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
let mount, child, perform;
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
  perform();
  assert.ok(fs.existsSync(path.join(install, 'Finish setup.html')));
  const stateMarker = path.join(state, 'verification-saved-state');
  fs.writeFileSync(stateMarker, 'keep');
  if (!linux) await waitFor(health, 'login service did not start after clean install');
  perform();
  assert.equal(fs.readFileSync(stateMarker, 'utf8'), 'keep');
  console.log('Clean install and same-version reinstall preserve state');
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

  // The downloaded companion, bundled Node and unpacked extension, not the checkout.
  // Import only the test harness and dev dependencies needed to run it.
  fs.cpSync('tests', path.join(install, 'tests'), { recursive: true });
  for (const entry of fs.readdirSync('node_modules')) {
    if (entry === 'ws' || entry.startsWith('.')) continue;
    fs.cpSync(path.join('node_modules', entry), path.join(install, 'node_modules', entry), { recursive: true });
  }
  // Release test probes use temporary browser profiles and the repo's fake provider.
  fs.writeFileSync(path.join(install, 'tests/e2e/published-offline-help.test.js'), "import assert from 'node:assert/strict';\nimport { startHarness, waitFor } from './harness.js';\nconst h = await startHarness({ companion: false });\ntry {\n  await h.open(h.fixture.url('/'));\n  const popup = await h.control();\n  const copy = await waitFor(async () => {\n    const text = await popup.evaluate(() => document.body.innerText);\n    return /npm (?:start|run setup)/.test(text) ? text : null;\n  }, { timeout: 10000, message: 'packaged popup shows source npm instructions' });\n  assert.match(copy, /Companion not running|Install the companion/);\n  console.log('Reproduced v0.2.0 help bug in downloaded package: ' + copy.split('\\n').filter(line => /npm|Companion not running|Install the companion/.test(line)).join(' | '));\n} finally { await h.close(); }\n");
  const tests = ['tests/e2e/published-offline-help.test.js'];
  const browserEnv = { ...env, MAFW_E2E_CHROME: chromePath };
  command(runtime, ['--test', '--test-concurrency=1', '--test-timeout=90000', ...tests],
    { cwd: install, env: browserEnv, timeout: 180000 });
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const gone = once(child, 'close');
    child.kill();
    await gone;
  }
  if (fs.existsSync(runtime)) command(runtime, [cli, 'uninstall']);
  if (mount) command('/usr/bin/hdiutil', ['detach', mount]);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
