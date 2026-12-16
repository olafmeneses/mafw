import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { resolveCommand } from '../companion/src/commands.js';
import { EXTENSION_ORIGIN, installNative, encodeMessage, uninstallNative } from '../companion/src/native.js';
import { plist } from '../companion/src/launchd.js';

test('native message round trip from a path with spaces', { timeout: 30000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mafw host '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const options = { dirs: [path.join(dir, 'hosts')], mafwHome: dir };
  const [{ file }] = installNative(options);
  assert.equal(installNative(options)[0].changed, false);
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  const child = spawn(manifest.path, [EXTENSION_ORIGIN + '/'], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  child.stdin.on('error', () => {});
  child.stdin.write(encodeMessage({ type: 'token' }));
  const chunks = [];
  for await (const chunk of child.stdout) chunks.push(chunk);
  const data = Buffer.concat(chunks);
  assert.equal(data.readUInt32LE(0), data.length - 4);
  const reply = JSON.parse(data.subarray(4));
  assert.equal(reply.ok, true);
  assert.ok(reply.token === fs.readFileSync(path.join(dir, 'token'), 'utf8').trim());
  assert.deepEqual(uninstallNative(options), [file]);
  assert.ok(!fs.existsSync(file));
});

test('npm shim resolves to Node without interpreting shell characters', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mafw cli '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const entry = path.join(dir, 'node_modules', 'demo', 'cli.js');
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, '');
  fs.writeFileSync(path.join(dir, 'demo.cmd'), '"%_prog%" "%dp0%/node_modules/demo/cli.js" %*');
  const args = ['--model', 'a & b'];
  assert.deepEqual(resolveCommand(path.join(dir, 'demo'), args, 'win32'), { command: process.execPath, args: [entry, ...args] });
});

test('login agent configuration is valid on macOS', { skip: process.platform !== 'darwin' }, () => {
  execFileSync('plutil', ['-lint', '-'], { input: plist() });
});

test('managed interpreter follows the platform venv layout', async () => {
  const { interpreter } = await import('../companion/src/voice-platform.js');
  assert.equal(interpreter('voice', 'win32'), path.join('voice', 'Scripts', 'python.exe'));
  assert.equal(interpreter('voice', 'darwin'), path.join('voice', 'bin', 'python'));
});
