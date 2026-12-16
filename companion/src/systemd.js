// `mafw install` / `mafw uninstall`: a systemd user unit that keeps the daemon running.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { CLI_PATH } from './paths.js';

const UNIT = 'mafw.service';
const unitFile = () => path.join(os.homedir(), '.config/systemd/user', UNIT);

/**
 * PATH for the service: the current one with each entry resolved to its real directory, so
 * per-shell version-manager paths (fnm, nvm shims) still point somewhere after this shell ends.
 */
function stablePath() {
  const seen = new Set();
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    try {
      seen.add(fs.realpathSync(dir));
    } catch {
      /* gone */
    }
  }
  return [...seen].join(path.delimiter);
}

export function unitText() {
  const env = [`PATH=${stablePath()}`];
  if (process.env.MAFW_HOME) env.push(`MAFW_HOME=${process.env.MAFW_HOME}`);
  return `[Unit]
Description=MAFW companion (modify any website)

[Service]
ExecStart="${fs.realpathSync(process.execPath)}" "${CLI_PATH}" start
Restart=on-failure
RestartSec=2
${env.map((e) => `Environment="${e}"`).join('\n')}

[Install]
WantedBy=default.target
`;
}

function systemctl(...args) {
  execFileSync('systemctl', ['--user', ...args], { stdio: 'inherit' });
}

export function install(log) {
  fs.mkdirSync(path.dirname(unitFile()), { recursive: true });
  fs.writeFileSync(unitFile(), unitText());
  log(`Wrote ${unitFile()}`);
  systemctl('daemon-reload');
  systemctl('enable', '--now', UNIT);
  systemctl('restart', UNIT);
  log(`Enabled and started ${UNIT} (systemctl --user status ${UNIT}; logs: journalctl --user -u mafw)`);
}

export function uninstall(log) {
  if (!fs.existsSync(unitFile())) return log('Not installed.');
  systemctl('disable', '--now', UNIT);
  fs.rmSync(unitFile());
  systemctl('daemon-reload');
  log(`Stopped and disabled ${UNIT}, removed ${unitFile()}`);
}
