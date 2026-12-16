import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO_DIR } from '../companion/src/paths.js';

const base = process.platform === 'win32' ? process.env.LOCALAPPDATA
  : path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Application Support' : '.local/share');
const target = path.join(base, 'MAFW');
const runtime = path.join(target, path.basename(process.execPath));
const cli = path.join(target, 'companion/bin/mafw.js');
const run = cmd => execFileSync(runtime, [cli, cmd], { stdio: 'inherit' });

if (REPO_DIR !== target) {
  const marker = path.join(target, 'installed-by-mafw');
  if (fs.existsSync(target) && !fs.existsSync(marker)) throw new Error('Destination already exists: ' + target);
  if (fs.existsSync(cli) && fs.existsSync(runtime)) {
    run('uninstall');
    if (process.platform === 'win32') await new Promise(resolve => setTimeout(resolve, 2700));
  }
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(marker, 'MAFW\n');
  fs.cpSync(REPO_DIR, target, { recursive: true, force: true });
}
run('install');
console.log('Open chrome://extensions or brave://extensions and enable Developer mode.');
console.log('Load unpacked → ' + path.join(target, 'extension'));
console.log('Open Details → Allow user scripts. Press Alt+M on a normal web page.');
