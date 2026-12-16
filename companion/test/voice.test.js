import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Recorder, SpeechWorker, voiceInstalled } from '../src/voice.js';
import { detectGpu, environment, modelFiles, weights, WHISPER_MIB } from '../src/voice-platform.js';
import { tempHome } from './helpers.js';

process.env.HOME = tempHome();
delete process.env.MAFW_WHISPER_MODEL;
delete process.env.MAFW_WHISPER_PYTHON;
const gpu = { uuid: 'GPU-a', total: 8192, free: 6400, fp16: true };

function fakeSpeech(t, options) {
  const python = path.resolve(import.meta.dirname, '../../tests/fixtures/speech.js');
  const speech = new SpeechWorker({ python, probe: () => gpu, ...options });
  t.after(() => speech.close());
  return speech;
}

test('speech reuses a worker, frames multiline text, rejects overlap and unloads on idle', { timeout: 5000 }, async t => {
  const speech = fakeSpeech(t, { idleMs: 100 });
  const first = speech.transcribe(Buffer.from('hola'), { model: 'echo' });
  await assert.rejects(speech.transcribe(Buffer.alloc(2)), /Still transcribing/);
  assert.deepEqual(await first, { text: 'cuda 1 hola' });
  const worker = speech.worker;
  assert.deepEqual(await speech.transcribe(Buffer.from('a\nb!'), { model: 'echo' }), { text: 'cuda 2 a\nb!' });
  await worker.done;
  assert.equal(speech.worker, null);
  assert.deepEqual(await speech.transcribe(Buffer.from('hi'), { model: 'echo' }), { text: 'cuda 1 hi' });
});

test('speech retries on CPU, keeps it warm, and replaces it on model change', async t => {
  const speech = fakeSpeech(t);
  const audio = Buffer.from('hi');
  assert.deepEqual(await speech.transcribe(audio, { model: 'fallback' }), { text: 'cpu 1 hi' });
  assert.deepEqual(await speech.transcribe(audio, { model: 'fallback' }), { text: 'cpu 2 hi' });
  assert.deepEqual(await speech.transcribe(audio, { model: 'echo' }), { text: 'cuda 1 hi' });
  await assert.rejects(speech.transcribe(Buffer.alloc(2), { model: 'echo' }), /No speech/);
  await assert.rejects(speech.transcribe(Buffer.alloc(2000002)), /shorter/);
  await assert.rejects(speech.transcribe(Buffer.alloc(3)), /shorter/);
});

test('voice settings select an offline engine and can skip CUDA', async t => {
  const speech = fakeSpeech(t);
  const audio = Buffer.from('hi');
  const config = { engine: 'parakeet-int8', device: 'cpu', model: 'echo' };
  assert.deepEqual(await speech.transcribe(audio, config), { text: 'cpu 1 hi' });
  assert.equal(speech.worker.child.spawnargs.at(-1), 'parakeet-int8');
  assert.deepEqual(await speech.transcribe(audio, { ...config, engine: 'parakeet' }), { text: 'cpu 1 hi' });
  await assert.rejects(speech.transcribe(audio, { engine: 'unknown' }), /Invalid voice/);
  await assert.rejects(speech.transcribe(audio, { model: 4 }), /Invalid voice/);
});

test('timeouts and malformed replies release the worker, shutdown prevents fallback', async t => {
  const speech = fakeSpeech(t, { timeoutMs: 500 });
  for (const model of ['bad', 'hang']) {
    await assert.rejects(speech.transcribe(Buffer.alloc(2), { model }), /unavailable/);
    assert.equal(speech.worker, null);
  }
  const pending = assert.rejects(speech.transcribe(Buffer.alloc(2), { model: 'hang' }), /unavailable/);
  await speech.close();
  await pending;
  assert.equal(speech.worker, null);
});

test('native recording levels are private to the tab, disconnect stops capture and missing tools have a fix', async t => {
  const hub = new EventEmitter();
  const updates = [];
  hub.send = (conn, data) => updates.push({ conn, data });
  const owner = {}, mic = new Recorder(hub);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mafw-audio-'));
  const original = process.env.MAFW_RECORDER;
  const previous = process.env.MAFW_WHISPER_PYTHON;
  process.env.MAFW_WHISPER_PYTHON = process.execPath;
  const envPath = process.env.PATH;
  t.after(() => {
    mic.release();
    fs.rmSync(dir, {recursive:true, force:true});
    process.env.PATH = envPath;
    if (previous === undefined) delete process.env.MAFW_WHISPER_PYTHON;
    else process.env.MAFW_WHISPER_PYTHON = previous;
    if (original === undefined) delete process.env.MAFW_RECORDER;
    else process.env.MAFW_RECORDER = original;
  });
  const fake = path.join(dir,'pw-record');
  fs.writeFileSync(fake, '#!' + process.execPath + '\nsetInterval(() => process.stdout.write(Buffer.alloc(1600,12)), 50)', {mode:0o700});
  delete process.env.MAFW_RECORDER;
  process.env.PATH = dir;
  await mic.handle({action:'start', tabId:9}, owner);
  assert.equal(updates[0].conn, owner);
  assert.equal(updates[0].data.tabId, 9);
  assert.ok(updates[0].data.level > 0);
  assert.throws(() => mic.handle({action:'stop', tabId:9}, {}), /ended/);
  assert.throws(() => mic.handle({action:'abort', tabId:8}, owner), /ended/);
  hub.emit('disconnect', owner);
  assert.equal(mic.current, null);
  process.env.MAFW_WHISPER_PYTHON = path.join(dir, 'missing');
  assert.throws(() => mic.handle({action:'start', tabId:9}, owner), /mafw setup-voice/);
  assert.equal(mic.current, null);
  process.env.MAFW_WHISPER_PYTHON = process.execPath;
  fs.rmSync(fake);
  assert.throws(() => mic.handle({action:'start', tabId:9}, owner), /Install pipewire-utils/);
});

test('GPU probe respects visibility, missing drivers and free VRAM on the selected card', async () => {
  const query = () => ({ stdout: '0, GPU-a, 8192, 6400, 580.1, 8.6\n1, GPU-b, 8192, 1000, 580.1, 8.0\n' });
  const probe = (visible, queryFn = query) => detectGpu({ visible, query: queryFn });
  assert.equal(await probe(''), null);
  assert.equal(await probe('-1'), null);
  assert.equal(await probe('0', () => { throw new Error('missing'); }), null);
  assert.equal(await probe('0', () => ({ stdout: '0, GPU-a, 8192, 6400, 510.1, 8.6' })), null);
  assert.deepEqual(await probe('0,1'), gpu);
  assert.equal((await probe('GPU-b')).free, 1000);
  assert.equal((await probe('1')).uuid, 'GPU-b');
  const mixed = { visible: '0,1', query: () => ({ stdout: '0, GPU-a, 4096, 3000, 580, 8.6\n1, GPU-b, 8192, 1000, 580, 8.0' }) };
  assert.equal((await detectGpu(mixed)).uuid, 'GPU-a');
  assert.equal((await detectGpu({ ...mixed, setup: true })).uuid, 'GPU-b');
});

test('auto skips GPU detection entirely, only Whisper and explicit CUDA probe once per worker', async t => {
  const audio = Buffer.from('hi');
  for (const [card, config, engine, device] of [
    [null, undefined, 'parakeet-int8', 'cpu'],
    [gpu, {}, 'parakeet-int8', 'cpu'],
    [gpu, { engine: 'auto' }, 'parakeet-int8', 'cpu'],
    [gpu, { engine: 'whisper' }, 'whisper', 'cuda'],
    [{ ...gpu, free: WHISPER_MIB - 1 }, { engine: 'whisper' }, 'whisper', 'cpu'],
    [gpu, { engine: 'whisper', device: 'cpu' }, 'whisper', 'cpu'],
    [gpu, { device: 'cuda' }, 'parakeet-int8', 'cuda'],
    [gpu, { device: 'cpu' }, 'parakeet-int8', 'cpu'],
    [gpu, { engine: 'parakeet' }, 'parakeet', 'cpu'],
    [null, { engine: 'whisper' }, 'whisper', 'cpu'],
  ]) {
    let calls = 0;
    const speech = fakeSpeech(t, { probe: () => { calls++; return card; } });
    await speech.transcribe(audio, config);
    const worker = speech.worker;
    assert.deepEqual([worker.engine, worker.device], [engine, device]);
    await speech.transcribe(audio, config);
    assert.equal(speech.worker, worker);
    const probe = config?.device === 'cuda' || (config?.engine === 'whisper' && config.device !== 'cpu');
    assert.equal(calls, probe ? 1 : 0);
    await speech.close();
  }
});

test('auto requires Parakeet, GPU failures replay the same clip on the light install', async t => {
  const legacy = path.join(os.homedir(), '.cache/mafw/voice/bin');
  fs.mkdirSync(legacy, { recursive: true });
  fs.symlinkSync(process.execPath, path.join(legacy, 'python'));
  assert.equal(voiceInstalled({ engine: 'whisper' }), true);
  assert.equal(voiceInstalled(), false);
  const dir = environment('parakeet-int8', 'cpu');
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.symlinkSync(process.execPath, path.join(dir, 'bin/python'));
  fs.writeFileSync(path.join(dir, 'ready'), '');
  fs.mkdirSync(weights('parakeet-int8'), { recursive: true });
  for (const file of modelFiles('parakeet-int8')) fs.writeFileSync(path.join(weights('parakeet-int8'), file), 'mock');
  assert.equal(voiceInstalled(), true);

  let probes = 0;
  const speech = fakeSpeech(t, { probe: () => { probes++; return gpu; } });
  const launch = t.mock.method(speech, 'launch');
  // This fake exits during Whisper startup and on the second CUDA Parakeet request.
  speech.python = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mafw-fallback-')), 'python');
  t.after(() => fs.rmSync(path.dirname(speech.python), { recursive: true, force: true }));
  fs.writeFileSync(speech.python, `#!${process.execPath}
    const [, , , device, , engine] = process.argv;
    if (process.env.HF_HUB_OFFLINE !== '1' || engine === 'whisper') process.exit(1);
    let count = 0, data = Buffer.alloc(0);
    process.stdin.on('data', chunk => {
      data = Buffer.concat([data, chunk]);
      if (data.length < 4 || data.length < data.readUInt32LE() + 4) return;
      if (++count === 2 && device === 'cuda') process.exit(1);
      console.log(JSON.stringify([engine, device, count, data.subarray(4)].join(' ')));
      data = Buffer.alloc(0);
    });
  `, { mode: 0o700 });
  const whisper = { engine: 'whisper' };
  const cuda = { device: 'cuda' };
  assert.equal((await speech.transcribe(Buffer.from('hola'), whisper)).text, 'parakeet-int8 cpu 1 hola');
  assert.equal((await speech.transcribe(Buffer.from('hola'), cuda)).text, 'parakeet-int8 cuda 1 hola');
  assert.equal((await speech.transcribe(Buffer.from('next'), cuda)).text, 'parakeet-int8 cpu 1 next');
  assert.equal((await speech.transcribe(Buffer.from('last'), cuda)).text, 'parakeet-int8 cpu 2 last');
  assert.deepEqual(launch.mock.calls.map(({ result }) => [result.engine, result.device]), [
    ['whisper', 'cuda'], ['parakeet-int8', 'cpu'], ['parakeet-int8', 'cuda'], ['parakeet-int8', 'cpu'],
  ]);
  assert.equal(probes, 2);
});
