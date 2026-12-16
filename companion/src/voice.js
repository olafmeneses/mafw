import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { loadConfig } from './config.js';
import { detectGpu, engines, runtime, WHISPER_MIB } from './voice-platform.js';

const INSTALL = 'For offline dictation, run mafw setup-voice in a terminal (~770 MiB).';

function settings({ engine, model, device = 'auto' } = {}) {
  // Before engine selection, a model or interpreter on its own meant Whisper.
  if (engine === undefined) {
    engine = model != null || process.env.MAFW_WHISPER_MODEL || process.env.MAFW_WHISPER_PYTHON ? 'whisper' : 'auto';
  }
  if (!engines.includes(engine) || !['auto', 'cpu', 'cuda'].includes(device)) {
    throw new Error('Invalid voice settings. See Voice in the MAFW README.');
  }
  if (model != null && (typeof model !== 'string' || !model || model.includes('\0'))) throw new Error('Invalid voice model.');
  if (engine === 'auto') engine = 'parakeet-int8';
  if (device === 'auto' && engine !== 'whisper') device = 'cpu';
  return { engine, model, device };
}

export function voiceInstalled(voice) {
  const { engine, model } = settings(voice ?? {});
  return runtime(engine, 'cpu', model).installed;
}

function candidates({ engine, model, device }, gpu) {
  const choices = [];
  const whisper = engine === 'whisper';
  if (gpu && (!whisper || (gpu.fp16 && gpu.free >= WHISPER_MIB))) {
    choices.push({ ...runtime(engine, 'cuda', model), uuid: gpu.uuid });
  }
  // Prefer the light install on a busy or failed GPU. A standalone Whisper
  // install also supports CPU inference, as do the Parakeet CUDA wheels.
  if (whisper && device !== 'cpu' && !model && !process.env.MAFW_WHISPER_MODEL && !process.env.MAFW_WHISPER_PYTHON) {
    const light = runtime('parakeet-int8', 'cpu');
    if (light.installed) return [...choices, light];
  }
  choices.push(runtime(engine, 'cpu', model));
  return choices;
}

// One request in flight. Length-prefixed s16le in, one JSON string per line out.
export class SpeechWorker {
  constructor({ python, probe = detectGpu, idleMs = 90_000, timeoutMs = 50_000 } = {}) {
    this.python = python;
    this.probe = probe;
    this.idleMs = idleMs;
    this.timeoutMs = timeoutMs;
  }

  launch([{ device, python, model, engine, uuid }, ...remaining], key) {
    const env = { ...process.env, HF_HUB_OFFLINE: '1' };
    if (uuid) env.CUDA_VISIBLE_DEVICES = uuid;
    const child = spawn(this.python || python, [path.join(import.meta.dirname, 'dictate.py'), device, model, engine], {
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env,
    });
    const worker = this.worker = { child, device, engine, key, remaining };
    const fail = () => worker.pending?.reject(new Error('Speech worker stopped'));
    child.on('error', fail);
    child.stdin.on('error', fail);
    const lines = createInterface({ input: child.stdout });
    lines.on('error', fail);
    lines.on('line', line => {
      try {
        const text = JSON.parse(line);
        if (typeof text !== 'string') return fail();
        worker.pending?.resolve(text.trim());
      } catch { fail(); }
    });
    worker.done = new Promise(resolve => child.once('close', () => {
      fail();
      if (this.worker === worker) this.worker = null;
      resolve();
    }));
    return worker;
  }

  unload() {
    clearTimeout(this.idle);
    const worker = this.worker;
    if (!worker) return;
    worker.child.kill('SIGKILL');
    return worker.done;
  }

  close() {
    this.closed = true;
    return this.unload();
  }

  async recognize(audio, config) {
    const key = JSON.stringify(config);
    clearTimeout(this.idle);
    if (this.worker && (this.worker.key !== key || this.worker.child.killed)) await this.unload();
    let choices = [];
    if (!this.worker) {
      const gpu = config.device === 'cpu' || process.platform !== 'linux' ? null : await this.probe();
      choices = candidates(config, gpu).filter(c => this.python || c.installed);
      if (!choices.length) throw new Error(INSTALL);
    }
    while (!this.closed && (this.worker || choices.length)) {
      const worker = this.worker || this.launch(choices, key);
      choices = worker.remaining;
      const { promise, resolve, reject } = Promise.withResolvers();
      worker.pending = { resolve, reject };
      // Leave room for a GPU attempt and a CPU retry inside the 110 s browser deadline.
      const limit = worker.device === 'cuda' ? Math.min(this.timeoutMs, 25_000) : this.timeoutMs;
      const timeout = setTimeout(() => reject(new Error('Speech timed out')), limit);
      try {
        const size = Buffer.alloc(4);
        size.writeUInt32LE(audio.length);
        worker.child.stdin.write(size);
        worker.child.stdin.write(audio);
        const text = await promise;
        this.idle = setTimeout(() => this.unload(), this.idleMs);
        return text;
      } catch {
        await this.unload();
      } finally {
        clearTimeout(timeout);
        worker.pending = null;
      }
    }
    throw new Error('Local speech recognition unavailable. Run mafw setup-voice or check your voice settings.');
  }

  async transcribe(audio, voice) {
    if (!Buffer.isBuffer(audio) || !audio.length || audio.length % 2 || audio.length > MAX_BYTES) {
      throw new Error('Try a shorter recording.');
    }
    if (this.busy) throw new Error('Still transcribing your last recording.');
    this.busy = true;
    try {
      const text = await this.recognize(audio, settings(voice ?? {}));
      if (!text) throw new Error('No speech detected. Try again.');
      return { text };
    } finally { this.busy = false; }
  }
}

const MAX_BYTES = 16000 * 2 * 60;
const recorders = [
  ['pw-record', '--raw', '--rate', '16000', '--channels', '1', '--format', 's16', '-'],
  ['parec', '--raw', '--format=s16le', '--rate=16000', '--channels=1'],
  ['ffmpeg', '-nostdin', '-loglevel', 'error', '-f', 'pulse', '-i', 'default', '-ar', '16000', '-ac', '1', '-f', 's16le', 'pipe:1'],
];

function recorder(voice) {
  if (process.env.MAFW_RECORDER) return [process.env.MAFW_RECORDER];
  if (process.platform !== 'linux') {
    const { engine, model } = settings(voice);
    return [runtime(engine, 'cpu', model).python, path.join(import.meta.dirname, 'record.py')];
  }
  for (const [command, ...args] of recorders) {
    for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
      const file = path.join(dir, command);
      try { fs.accessSync(file, fs.constants.X_OK); return [file, ...args]; } catch {}
    }
  }
  throw new Error('Install pipewire-utils for pw-record, then tap the mic again.');
}

// One native mic per companion. Audio never crosses the browser connection.
export class Recorder {
  constructor(hub) {
    this.hub = hub;
    this.speech = new SpeechWorker();
    hub.on('disconnect', conn => { if (this.current?.conn === conn) this.release(); });
  }

  close() {
    this.release();
    return this.speech.close();
  }

  release() {
    const s = this.current;
    if (!s) return;
    this.current = null;
    clearTimeout(s.timer);
    s.reject(new Error('Recording ended.'));
    s.child.kill('SIGTERM');
    const kill = setTimeout(() => s.child.kill('SIGKILL'), 500);
    kill.unref();
    s.child.once('close', () => clearTimeout(kill));
    return s;
  }

  handle({ action, tabId }, conn) {
    if (!Number.isInteger(tabId)) throw new Error('Missing recording tab.');
    if (action === 'start') return this.start(conn, tabId);
    if (!this.current || this.current.conn !== conn || this.current.tabId !== tabId) throw new Error('Recording ended.');
    if (action === 'abort') { this.release(); return {}; }
    if (action !== 'stop') throw new Error('Unknown recording action.');
    const { chunks, bytes } = this.release();
    return this.speech.transcribe(Buffer.concat(chunks, bytes - bytes % 2), loadConfig().voice);
  }

  start(conn, tabId) {
    if (this.current) throw new Error('Already recording.');
    if (!voiceInstalled(loadConfig().voice)) throw new Error(INSTALL);
    const [file, ...args] = recorder(loadConfig().voice);
    return new Promise((resolve, reject) => {
      const child = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      const s = this.current = { conn, tabId, child, chunks: [], bytes: 0, reject };
      const update = fields => this.hub.send(conn, { type: 'voiceLevel', tabId, ...fields });
      const fail = () => {
        if (this.current !== s) return;
        const error = 'Check your default microphone in Sound settings.';
        if (s.bytes) update({ error });
        else reject(new Error(error));
        this.release();
      };
      s.timer = setTimeout(fail, 4000);
      child.on('error', fail);
      child.on('close', fail);
      let last = 0;
      child.stdout.on('data', chunk => {
        if (this.current !== s || s.bytes >= MAX_BYTES) return;
        if (!s.bytes) {
          clearTimeout(s.timer);
          s.timer = setTimeout(() => {
            if (this.current === s) { update({ error: 'Recording timed out.' }); this.release(); }
          }, 63000);
          resolve({});
        }
        const data = chunk.subarray(0, MAX_BYTES - s.bytes);
        s.chunks.push(data);
        s.bytes += data.length;
        if (Date.now() - last < 75 || data.length < 2) return;
        last = Date.now();
        let sum = 0;
        for (let i = 0; i + 1 < data.length; i += 2) sum += data.readInt16LE(i) ** 2;
        update({ level: Math.min(1, Math.sqrt(2 * sum / data.length) / 6000) });
      });
    });
  }
}
