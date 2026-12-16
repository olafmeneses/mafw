import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const cache = () => path.join(os.homedir(), '.cache/mafw');
export const WHISPER_MIB = 5 * 1024; // 4274 MiB peak in the benchmark, plus headroom.
export const engines = ['auto', 'whisper', 'parakeet', 'parakeet-int8'];

export async function detectGpu({ visible = process.env.CUDA_VISIBLE_DEVICES, query = run, setup = false } = {}) {
  if (visible === '' || visible === '-1') return null;
  try {
    const { stdout } = await query('nvidia-smi', [
      '--query-gpu=index,uuid,memory.total,memory.free,driver_version,compute_cap',
      '--format=csv,noheader,nounits',
    ], { timeout: 2500 });
    const ids = visible?.split(',').map(s => s.trim());
    const cards = stdout.trim().split('\n').map(line => {
      const [index, uuid, total, free, driver, capability] = line.split(/,\s*/);
      // The packaged wheels need a CUDA 12 driver. Choose and bind the same card.
      if (ids && !ids.some(id => id === index || (id.startsWith('GPU-') && uuid.startsWith(id)))) return null;
      if (!(parseInt(driver) >= 525 && +capability >= 5 && +total > 0 && +free >= 0)) return null;
      return { uuid, total: +total, free: +free, fp16: +capability >= 7 };
    }).filter(Boolean);
    const memory = setup ? 'total' : 'free';
    const fitsWhisper = card => card.fp16 && card[memory] >= WHISPER_MIB;
    return cards.sort((a, b) => Number(fitsWhisper(b)) - Number(fitsWhisper(a)) || b[memory] - a[memory])[0] ?? null;
  } catch { return null; }
}

export function environment(engine, device) {
  return path.join(cache(), (engine === 'whisper' ? 'whisper' : 'parakeet') + '-' + device);
}

export function weights(engine) {
  return path.join(cache(), engine === 'whisper' ? 'whisper' : 'parakeet', 'model');
}

export function modelFiles(engine) {
  if (engine === 'whisper') return ['config.json', 'model.bin', 'tokenizer.json', 'preprocessor_config.json', 'vocabulary.json'];
  const suffix = engine === 'parakeet' ? '.onnx' : '.int8.onnx';
  return ['config.json', 'vocab.txt', 'encoder-model' + suffix, 'decoder_joint-model' + suffix,
    ...(engine === 'parakeet' ? ['encoder-model.onnx.data'] : [])];
}

export const interpreter = (dir, platform = process.platform) =>
  path.join(dir, platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

export function runtime(engine, device, model) {
  const whisper = engine === 'whisper';
  const override = whisper && process.env.MAFW_WHISPER_PYTHON;
  const legacy = path.join(cache(), whisper ? 'voice' : 'parakeet', 'bin/python');
  const dirs = [environment(engine, device)];
  if (device === 'cpu') dirs.push(environment(engine, 'cuda')); // GPU wheels include CPU support.
  const managed = dirs.find(dir => fs.existsSync(path.join(dir, 'ready')) && fs.existsSync(interpreter(dir)));
  const python = override || (managed ? interpreter(managed) : fs.existsSync(legacy) ? legacy : null);
  const local = weights(engine);
  const custom = model ?? (whisper ? process.env.MAFW_WHISPER_MODEL : undefined);
  const hasPython = python && (!path.isAbsolute(python) || fs.existsSync(python));
  const hasModel = custom || (whisper && !managed) || modelFiles(engine).every(file => fs.existsSync(path.join(local, file)));
  const installed = !!(hasPython && hasModel);
  return { engine, device, python: python || 'python3', model: custom || (whisper && !managed ? 'large-v3' : local), installed };
}
