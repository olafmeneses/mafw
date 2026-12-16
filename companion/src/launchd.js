import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { CLI_PATH, home } from './paths.js';

const label = 'dev.mafw.companion';
const target = () => 'gui/' + process.getuid();
const file = () => path.join(os.homedir(), 'Library/LaunchAgents', label + '.plist');
const xml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function plist() {
  const dirs = [path.dirname(process.execPath), ...process.env.PATH.split(':'), '/opt/homebrew/bin',
    '/usr/local/bin', path.join(os.homedir(), '.local/bin')].filter(p => path.isAbsolute(p));
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(CLI_PATH)}</string><string>start</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>MAFW_HOME</key><string>${xml(home())}</string>
    <key>PATH</key><string>${xml([...new Set(dirs)].join(':'))}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
</dict></plist>\n`;
}

function unload() {
  const service = target() + '/' + label;
  if (spawnSync('/bin/launchctl', ['print', service]).status === 0)
    execFileSync('/bin/launchctl', ['bootout', service]);
}

export function install(log) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  unload();
  fs.writeFileSync(file(), plist(), { mode: 0o600 });
  execFileSync('/bin/launchctl', ['bootstrap', target(), file()]);
  log('Installed the MAFW login agent at ' + file());
}

export function uninstall(log) {
  unload();
  fs.rmSync(file(), { force: true });
  log('Removed the MAFW login agent.');
}
