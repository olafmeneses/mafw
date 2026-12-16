import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { main } from '../src/cli.js';
import { configFile } from '../src/paths.js';
import { setupPlan, selectVoice } from '../src/setup-voice.js';
import { downloadFile } from '../src/voice-download.js';
import { tempHome } from './helpers.js';

const dir = tempHome();
process.env.HOME = dir;
delete process.env.MAFW_WHISPER_MODEL;
delete process.env.MAFW_WHISPER_PYTHON;
process.env.CUDA_VISIBLE_DEVICES = '-1';
const gpu = { total: 8192, free: 1000, fp16: true };

test('default setup is CPU-only even on NVIDIA, --accurate needs a capable card', async () => {
  for (const card of [null, gpu, { ...gpu, free: 8192 }]) {
    const plan = setupPlan('auto', card);
    assert.deepEqual([plan.engine, plan.device], ['parakeet-int8', 'cpu']);
    assert.deepEqual(plan.packages.map(p => p.split('==')[0]), ['onnx-asr', 'onnxruntime']);
  }
  const accurate = setupPlan('--accurate', gpu);
  assert.deepEqual([accurate.engine, accurate.device], ['whisper', 'cuda']);
  assert.ok(accurate.packages.some(p => p.startsWith('nvidia-cudnn')));
  for (const card of [null, { ...gpu, fp16: false }, { ...gpu, total: 4096 }]) {
    assert.throws(() => setupPlan('--accurate', card), /NVIDIA/);
  }
  assert.equal(setupPlan('parakeet', null).engine, 'parakeet');
  assert.equal(setupPlan('parakeet-int8', gpu).device, 'cuda');
  await assert.rejects(main(['setup-voice', '--accurate', 'auto']), /Usage/);
  await assert.rejects(main(['setup-voice', '--accurate']), /NVIDIA/);
});

test('switches between accurate and auto without replacing unrelated settings', () => {
  const read = () => JSON.parse(fs.readFileSync(configFile()));
  const config = read();
  selectVoice('auto', 'cpu');
  assert.deepEqual(read(), config);
  selectVoice('--accurate', 'cuda');
  assert.deepEqual(read(), { ...config, voice: { engine: 'whisper', device: 'cuda' } });
  selectVoice('auto', 'cpu');
  assert.deepEqual(read(), { ...config, voice: { engine: 'auto' } });
});

test('setup resumes an interrupted download, verifies before publishing and skips verified files', async () => {
  const target = path.join(dir, 'weights');
  const hash = createHash('sha256').update('abcdef').digest('hex');
  const get = transfer => downloadFile('https://example.test/weights', target, hash, transfer);
  await assert.rejects(get((url, file, resume) => {
    assert.equal(resume, false);
    fs.writeFileSync(file, 'abc');
    throw new Error('interrupted');
  }), /interrupted/);
  assert.equal(fs.existsSync(target), false);
  await get((url, file, resume) => {
    assert.equal(resume, true);
    fs.appendFileSync(file, 'def');
  });
  assert.equal(fs.readFileSync(target, 'utf8'), 'abcdef');
  await get(() => assert.fail('already verified'));
  fs.writeFileSync(target, 'broken');
  await assert.rejects(get((url, file) => fs.writeFileSync(file, 'wrong')), /SHA-256/);
  assert.equal(fs.existsSync(target + '.partial'), false);
  await get((url, file) => fs.writeFileSync(file, 'abcdef'));
  assert.equal(fs.readFileSync(target, 'utf8'), 'abcdef');
});
