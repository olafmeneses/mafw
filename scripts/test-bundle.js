// Exercise the shipped runtime outside the repository, without a real agent or user profile.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'MAFW bundle '));
const archive = fs.readdirSync('dist').find(f => /\.(zip|tar.gz)$/.test(f));
execFileSync('tar', ['-xf', path.resolve('dist', archive)], { cwd: root });
const cwd = path.join(root, 'MAFW');
const node = path.join(cwd, path.basename(process.execPath));
const env = { ...process.env, MAFW_HOME: path.join(root, 'home'), MAFW_TEST_NO_PROBES: '1',
  MAFW_NATIVE_DIRS: path.join(root, 'hosts') };
const reserve = net.createServer().listen(0, '127.0.0.1');
await once(reserve, 'listening');
const port = reserve.address().port;
reserve.close();
fs.mkdirSync(env.MAFW_HOME);
fs.writeFileSync(path.join(env.MAFW_HOME, 'config.json'), JSON.stringify({ port }));
const cli = 'companion/bin/mafw.js';
const child = spawn(node, [cli, 'start'], { cwd, env, stdio: 'inherit' });
try {
  const file = path.join(env.MAFW_NATIVE_DIRS, 'dev.mafw.companion.json');
  for (let i = 0; i < 100 && !fs.existsSync(file); i++) await delay(100);
  assert.ok(fs.existsSync(file));
  const result = execFileSync(node, [cli, 'status'], { cwd, env, encoding: 'utf8' });
  assert.match(result, /Running on/);
  assert.ok(fs.existsSync(path.join(cwd, 'extension/manifest.json')));
} finally {
  if (child.exitCode === null) {
    const stopped = once(child, 'close');
    child.kill();
    await stopped;
  }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
