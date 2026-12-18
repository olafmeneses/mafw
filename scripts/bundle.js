// Build on the target OS using the exact Node runtime that ran the tests.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { compileLauncher } from '../companion/src/windows.js';
import { REPO_DIR } from '../companion/src/paths.js';
import { makeInstaller } from './desktop-packages.js';

process.chdir(REPO_DIR);
const windows = process.platform === 'win32';
const mac = process.platform === 'darwin';
const dir = path.resolve('dist/MAFW');
fs.rmSync('dist', { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
for (const file of ['companion/src', 'companion/bin', 'extension', 'node_modules/ws', 'LICENSE',
  'SECURITY.md', 'package.json', 'scripts/install.js']) {
  fs.cpSync(file, path.join(dir, file), { recursive: true });
}
// CI uses the checked-out commit. Label local edits honestly instead of attributing them to the last commit.
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
let buildId = 'local';
try {
  const head = git('rev-parse', 'HEAD');
  if (!git('status', '--porcelain')) buildId = head.slice(0, 12);
  if (process.env.GITHUB_ACTIONS === 'true' && (process.env.GITHUB_SHA !== head || buildId === 'local'))
    throw new Error('Desktop builds must package the clean, checked-out GitHub commit');
} catch (error) {
  if (process.env.GITHUB_ACTIONS === 'true') throw error;
}
const packagePath = path.join(dir, 'package.json');
const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
fs.writeFileSync(packagePath, JSON.stringify({ ...pkg, mafwBuild: buildId }, null, 2));
const manifestPath = path.join(dir, 'extension/manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
manifest.version_name = manifest.version + ' (' + buildId + ')';
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
const runtime = windows ? 'node.exe' : 'node';
fs.copyFileSync(process.execPath, path.join(dir, runtime));
const licenses = ['LICENSE', '../LICENSE'].map(p => path.resolve(path.dirname(process.execPath), p));
const license = licenses.find(p => fs.existsSync(p) && fs.readFileSync(p, 'utf8').includes('Node.js'));
if (license) fs.copyFileSync(license, path.join(dir, 'NODE-LICENSE'));
else {
  const res = await fetch('https://raw.githubusercontent.com/nodejs/node/' + process.version + '/LICENSE');
  if (!res.ok) throw new Error('Cannot fetch Node license');
  fs.writeFileSync(path.join(dir, 'NODE-LICENSE'), await res.text());
}
if (windows) compileLauncher(path.join(dir, 'companion/bin/mafw-host.exe'));
for (const action of ['install', 'uninstall', 'setup-voice', 'status', 'guide']) {
  const cmd = action === 'install' ? 'scripts/install.js' : 'companion/bin/mafw.js ' + action;
  const wrapper = windows
    ? '@echo off\r\ncd /d "%~dp0"\r\n".\\node.exe" ' + cmd + '\r\nif errorlevel 1 (pause & exit /b 1)\r\npause\r\n'
    : '#!/bin/sh\nset -eu\ncd "$(dirname "$0")"\nexec ./node ' + cmd + ' "$@"\n';
  fs.writeFileSync(path.join(dir, action + (windows ? '.cmd' : mac ? '.command' : '.sh')), wrapper, { mode: 0o755 });
}
await makeInstaller(dir);
console.log('Created desktop installer for build ' + buildId + ' in dist/');
