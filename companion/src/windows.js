import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { BIN_DIR, home } from './paths.js';

const system = name => path.join(process.env.SystemRoot, 'System32', name);
const reg = (...args) => execFileSync(system('reg.exe'), args, { windowsHide: true, encoding: 'utf8' });
const runKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const launcher = dir => path.join(dir, 'mafw-host.exe');

function removeValue(key, value) {
  const selector = value ? ['/v', value] : ['/ve'];
  const query = spawnSync(system('reg.exe'), ['query', key, ...selector], { windowsHide: true });
  if (query.status === 0) reg('delete', key, ...selector, '/f');
}

export function registerHost(name, manifest) {
  for (const browser of ['Google\\Chrome', 'Chromium', 'Microsoft\\Edge', 'BraveSoftware\\Brave-Browser']) {
    const key = 'HKCU\\Software\\' + browser + '\\NativeMessagingHosts\\' + name;
    if (manifest) reg('add', key, '/ve', '/t', 'REG_SZ', '/d', manifest, '/f');
    else removeValue(key);
  }
}

// Chrome starts an executable, without a shell or any dependency on the browser's PATH.
export function buildLauncher(dir) {
  const exe = launcher(dir);
  const source = path.join(BIN_DIR, 'Launcher.cs');
  const packaged = path.join(BIN_DIR, 'mafw-host.exe');
  if (fs.existsSync(packaged)) {
    if (!fs.existsSync(exe) || !fs.readFileSync(exe).equals(fs.readFileSync(packaged))) fs.copyFileSync(packaged, exe);
  } else if (!fs.existsSync(exe) || fs.statSync(source).mtimeMs > fs.statSync(exe).mtimeMs) {
    compileLauncher(exe);
  }
  const config = [process.execPath, BIN_DIR].join('\n');
  fs.writeFileSync(path.join(dir, 'launcher.txt'), config);
  return exe;
}

export function compileLauncher(exe) {
  const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  execFileSync(compiler, ['/nologo', '/target:winexe', '/out:' + exe, path.join(BIN_DIR, 'Launcher.cs')]);
}

// The background process watches its own marker. Removing it asks that instance
// to shut down normally, including any running jobs, without targeting a reused PID.
const marker = () => path.join(home(), 'windows-service');
export function watchService(stop) {
  const file = marker();
  fs.writeFileSync(file, String(process.pid));
  fs.watchFile(file, { interval: 300 }, () => {
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== String(process.pid)) {
      fs.unwatchFile(file);
      stop();
    }
  });
}

export function uninstall(log) {
  removeValue(runKey, 'MAFW');
  fs.rmSync(marker(), { force: true });
  log('Removed MAFW from Windows startup.');
}

export async function install(log) {
  const exe = launcher(home());
  if (fs.existsSync(marker())) {
    fs.rmSync(marker());
    await new Promise(resolve => setTimeout(resolve, 1200));
  }
  reg('add', runKey, '/v', 'MAFW', '/t', 'REG_SZ', '/d', '"' + exe + '" --service', '/f');
  // A persistent child must never inherit the synchronous installer's pipes.
  execFileSync(exe, ['--service'], { windowsHide: true, stdio: 'ignore', timeout: 10000 });
  for (let i = 0; i < 50; i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    if (fs.existsSync(marker())) return log('MAFW started and will run at Windows sign-in.');
  }
  throw new Error('Companion did not start. Stop any foreground copy, then try installation again.');
}
