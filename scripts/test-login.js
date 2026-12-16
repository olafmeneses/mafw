// Exercise actual per-user login registration only in disposable GitHub runner accounts.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
const cwd = path.resolve('dist/MAFW');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mafw login '));
const env = { ...process.env, MAFW_HOME: root, MAFW_NATIVE_DIRS: path.join(root, 'hosts'), MAFW_TEST_NO_PROBES: '1' };
const node = path.join(cwd, path.basename(process.execPath));
const run = cmd => execFileSync(node, ['companion/bin/mafw.js', cmd], { cwd, env, stdio: 'inherit', timeout: 30000 });
const active = () => fetch('http://127.0.0.1:47771/health').then(r => r.ok).catch(() => false);
assert.equal(await active(), false);
try {
  run('install');
  for (let i = 0; i < 50 && !await active(); i++) await delay(200);
  run('status');
} finally {
  run('uninstall');
  for (let i = 0; i < 50 && await active(); i++) await delay(200);
  assert.equal(await active(), false);
}
