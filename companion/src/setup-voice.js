import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { download } from './voice-download.js';
import { readJson, writeJson } from './files.js';
import { configFile } from './paths.js';
import { detectGpu, engines, environment, interpreter, WHISPER_MIB } from './voice-platform.js';

export const USAGE = 'Usage: mafw setup-voice [--accurate|auto|whisper|parakeet|parakeet-int8]';
const cuda = ['nvidia-cublas-cu12==12.9.3.13', 'nvidia-cudnn-cu12==9.28.1.4', 'nvidia-cuda-nvrtc-cu12==12.9.86'];

export function setupPlan(engine, gpu) {
  if (engine === '--accurate') {
    if (!gpu?.fp16 || gpu.total < WHISPER_MIB) {
      throw new Error('Whisper needs an NVIDIA GPU with at least 5 GiB. Run mafw setup-voice for CPU dictation.');
    }
    engine = 'whisper';
  }
  if (!engines.includes(engine)) throw new Error(USAGE);
  if (engine === 'auto') {
    engine = 'parakeet-int8';
    gpu = null;
  }
  const whisper = engine === 'whisper';
  const gpuEnabled = gpu && (!whisper || gpu.fp16);
  // ORT 1.24 uses CUDA 12, sharing the same cuDNN and cuBLAS wheels as Whisper.
  const packages = whisper
    ? ['faster-whisper==1.2.1', 'ctranslate2==4.9.1', 'onnxruntime==1.32.0']
    : ['onnx-asr==0.13.0', gpuEnabled ? 'onnxruntime-gpu[cuda,cudnn]==1.24.4' : 'onnxruntime==1.32.0'];
  if (gpuEnabled) packages.push(...cuda);
  return { engine, device: gpuEnabled ? 'cuda' : 'cpu', packages };
}

function run(cmd, ...args) {
  try { execFileSync(cmd, args, { stdio: 'inherit' }); }
  catch (err) {
    if (err.code === 'ENOENT') throw new Error(`Install ${cmd} and run mafw setup-voice again.`);
    throw err;
  }
}

export async function setupVoice(choice = 'auto', out = console.log) {
  if (process.platform !== 'linux' && choice === '--accurate')
    throw new Error('CUDA dictation requires Linux. Use setup-voice for local CPU dictation.');
  const gpu = choice === 'auto' || process.platform !== 'linux' ? null : await detectGpu({ setup: true });
  const { engine, device, packages } = setupPlan(choice, gpu);
  if (engine === 'whisper' && device === 'cuda') out('Whisper large-v3 uses about 5.4 GiB on disk and 4.3 GiB of VRAM.');
  out(`Preparing ${engine} on ${device.toUpperCase()}…`);
  const dir = environment(engine, device);
  const python = interpreter(dir);
  if (process.platform !== 'linux') packages.push('sounddevice==0.5.3');
  if (process.platform === 'darwin' && process.arch === 'x64')
    packages[packages.indexOf('onnxruntime==1.32.0')] = 'onnxruntime==1.23.2';
  const ready = path.join(dir, 'ready');
  const version = packages.join('\n');
  if (!fs.existsSync(python) || !fs.existsSync(ready) || fs.readFileSync(ready, 'utf8') !== version) {
    if (!fs.existsSync(python)) run('uv', 'venv', '--python', '3.12', dir);
    run('uv', 'pip', 'install', '--python', python, ...packages);
  }
  await download(engine);
  fs.writeFileSync(ready, version);

  selectVoice(choice, device);
  out('Voice is ready. Click the mic or hold Ctrl+Space.');
}

// Switch only after setup succeeds. Leave a fresh profile untouched.
export function selectVoice(choice, device) {
  const file = configFile();
  const raw = fs.existsSync(file) ? readJson(file) : {};
  if (choice === 'auto' && !raw.voice && !process.env.MAFW_WHISPER_MODEL && !process.env.MAFW_WHISPER_PYTHON) return;
  const engine = choice === '--accurate' ? 'whisper' : choice;
  const voice = { ...raw.voice, engine };
  // A custom path is specific to its old engine.
  if (raw.voice?.engine !== engine) delete voice.model;
  if (engine === 'auto') delete voice.device;
  else voice.device = device;
  writeJson(file, { ...raw, voice });
}
