// Exercise the downloadable installer and shipped runtime without a real agent or browser profile.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'MAFW setup test '));
const dist = path.resolve('dist');
const staged = path.join(dist, 'MAFW');
const pkg = JSON.parse(fs.readFileSync(path.join(staged, 'package.json'), 'utf8'));
assert.match(pkg.mafwBuild, /^(?:[a-f0-9]{12}|local)$/);
if (process.env.GITHUB_ACTIONS === 'true') assert.equal(pkg.mafwBuild, process.env.GITHUB_SHA.slice(0, 12));
const expected = 'MAFW ' + pkg.version + ' build ' + pkg.mafwBuild;
const user = path.join(root, 'user with spaces');
const store = path.join(root, 'saved changes');
const hosts = path.join(root, 'registered hosts');
const env = { ...process.env, HOME: user, MAFW_HOME: store, MAFW_TEST_NO_PROBES: '1', MAFW_NATIVE_DIRS: hosts };
const asset = fs.readdirSync(dist).find(f => /-Setup\.(exe|dmg|run)$/.test(f));
assert.ok(asset, 'The platform setup asset must exist');
const installer = path.join(dist, asset);
let mount;
let child;
let cwd = staged;

try {
  if (process.platform === 'win32') {
    // Same standalone executable a user downloads, not an intermediate ZIP.
    assert.equal(execFileSync(installer, ['--version'], { env, encoding: 'utf8' }).trim(), expected);
  } else if (process.platform === 'darwin') {
    const volume = path.join(root, 'mounted disk image');
    fs.mkdirSync(volume);
    execFileSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', volume, installer]);
    mount = volume;
    const app = path.join(mount, 'Install MAFW.app/Contents');
    fs.accessSync(path.join(app, 'MacOS/mafw-setup'), fs.constants.X_OK);
    cwd = path.join(app, 'Resources/MAFW');
    assert.equal(execFileSync(path.join(cwd, 'install.command'), ['--version'], { env, encoding: 'utf8' }).trim(), expected);
  } else {
    assert.equal(execFileSync('sh', [installer, '--version'], { env, encoding: 'utf8' }).trim(), expected);
    // Run setup exactly as downloaded, but put the program/state in a disposable
    // account directory and intercept systemctl so no real login service changes.
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const systemctlLog = path.join(root, 'systemctl.log');
    fs.writeFileSync(path.join(bin, 'systemctl'),
      '#!/bin/sh\nprintf "%s\\n" "$*" >> "$MAFW_TEST_SYSTEMCTL_LOG"\n', { mode: 0o755 });
    const installEnv = { ...env, PATH: bin + path.delimiter + env.PATH, MAFW_TEST_SYSTEMCTL_LOG: systemctlLog };
    fs.mkdirSync(store);
    const state = path.join(store, 'user-data');
    fs.writeFileSync(state, 'do not touch');
    // Let setup launch the actual detached guide, intercepting only the desktop opener.
    const handoff = path.join(root, 'handoff');
    fs.writeFileSync(path.join(bin, 'xdg-open'), '#!/bin/sh\nprintf "%s" "$1" > "$HANDOFF"\n', { mode: 0o755 });
    const result = execFileSync('sh', [installer], {
      env: { ...installEnv, MAFW_NO_GUIDE: '0', MAFW_TEST_NO_PROBES: '0', HANDOFF: handoff },
      encoding: 'utf8',
    });
    for (let i = 0; i < 80 && !fs.existsSync(handoff); i++) await delay(100);
    const setup = new URL(fs.readFileSync(handoff, 'utf8'));
    assert.equal(setup.hostname, '127.0.0.1');
    assert.equal(setup.hash.length, 65);
    assert.match(await (await fetch(setup.origin)).text(), /Set up MAFW/);
    cwd = path.join(user, '.local/share/MAFW');
    assert.ok(result.includes(path.join(fs.realpathSync(cwd), 'extension')));
    const guide = fs.readFileSync(path.join(cwd, 'Finish setup.html'), 'utf8');
    assert.ok(guide.includes(path.join(cwd, 'extension')));
    assert.match(guide, /Allow user scripts/);
    assert.match(guide, /switched from source.*Load unpacked/);
    assert.match(guide, /Background repairs are off by default/);
    assert.match(fs.readFileSync(systemctlLog, 'utf8'), /--user enable --now mafw.service/);
    // Keep the installed executable busy throughout the update, like a native helper.
    const helper = spawn(path.join(cwd, 'node'), ['-e', 'process.stdin.resume()'], { env: installEnv });
    await once(helper, 'spawn');
    try {
      execFileSync('sh', [installer], { env: installEnv });
    } finally {
      const closed = once(helper, 'close');
      helper.stdin.end();
      await closed;
    }
    assert.equal(fs.readFileSync(state, 'utf8'), 'do not touch');
    await delay(600);
    await assert.rejects(fetch(setup.origin), 'uninstall should close the old guide');
    // Ensure the dev test below waits for its own companion, not the setup files.
    fs.rmSync(hosts, { recursive: true, force: true });
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(cwd, 'extension/manifest.json'), 'utf8'));
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.version_name, manifest.version + ' (' + pkg.mafwBuild + ')');
  // Exercise the shipped popup's setup logic against the actual packaged manifest.
  const { setupHelp } = await import(pathToFileURL(path.join(cwd, 'extension/src/popup/setup-help.js')).href);
  const mac = process.platform === 'darwin';
  const win = process.platform === 'win32';
  const help = setupHelp(manifest, mac ? 'MacIntel' : win ? 'Win32' : 'Linux x86_64');
  assert.match(help.stopped, /Run MAFW Setup again/);
  assert.match(help.missing, /Finish setup\.html/);
  assert.equal(help.startCommand, undefined);
  assert.equal(help.installCommand, undefined);
  assert.equal(help.voiceCommand, undefined);
  const voiceScript = 'setup-voice' + (mac ? '.command' : win ? '.cmd' : '.sh');
  assert.ok(help.voice.includes(voiceScript));
  fs.accessSync(path.join(cwd, voiceScript));
  const reserve = net.createServer().listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const port = reserve.address().port;
  await new Promise(resolve => reserve.close(resolve));
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(path.join(store, 'config.json'), JSON.stringify({ port }));
  const cli = 'companion/bin/mafw.js';
  const node = path.join(cwd, process.platform === 'win32' ? 'node.exe' : 'node');
  child = spawn(node, [cli, 'start'], { cwd, env, stdio: 'inherit' });
  const file = path.join(hosts, 'dev.mafw.companion.json');
  for (let i = 0; i < 100 && !fs.existsSync(file); i++) await delay(100);
  assert.ok(fs.existsSync(file));
  const result = execFileSync(node, [cli, 'status'], { cwd, env, encoding: 'utf8' });
  assert.match(result, /Running on/);
  assert.ok(result.includes(path.join(fs.realpathSync(cwd), 'extension')));
  assert.ok(result.includes('build ' + pkg.mafwBuild), 'Running companion reports the same build as the extension');
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const stopped = once(child, 'close');
    child.kill();
    await stopped;
  }
  if (mount) execFileSync('/usr/bin/hdiutil', ['detach', mount]);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
