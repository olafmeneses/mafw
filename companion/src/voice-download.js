import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { modelFiles, weights } from './voice-platform.js';

// SHA-256 of the actual files at each pinned revision (not Git LFS pointers).
const parakeet = {
  repo: 'istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/36f28a2de19134f6ff12d6fe9da639041b92ae7f',
  'config.json': '7bca5613d27a6afbd685bc7fed04a216e75370c5e62db1d14dbd97bbdc8b29cd',
  'vocab.txt': 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d',
  'encoder-model.int8.onnx': '6139d2fa7e1b086097b277c7149725edbab89cc7c7ae64b23c741be4055aff09',
  'decoder_joint-model.int8.onnx': 'eea7483ee3d1a30375daedc8ed83e3960c91b098812127a0d99d1c8977667a70',
  'encoder-model.onnx': '98a74b21b4cc0017c1e7030319a4a96f4a9506e50f0708f3a516d02a77c96bb1',
  'encoder-model.onnx.data': '9a22d372c51455c34f13405da2520baefb7125bd16981397561423ed32d24f36',
  'decoder_joint-model.onnx': 'e978ddf6688527182c10fde2eb4b83068421648985ef23f7a86be732be8706c1',
};
const whisper = {
  repo: 'Systran/faster-whisper-large-v3/resolve/edaa852ec7e145841d8ffdb056a99866b5f0a478',
  'config.json': 'a9306624f5ec14270a014b647e5c316b6e03a662c369758d1b90697a7b0655b9',
  'model.bin': '69f74147e3334731bc3a76048724833325d2ec74642fb52620eda87352e3d4f1',
  'tokenizer.json': '6d8cbd7cd0d8d5815e478dac67b85a26bbe77c1f5e0c6d76d1ce2abc0e5f21ca',
  'preprocessor_config.json': '7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711',
  'vocabulary.json': 'c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1',
};

async function verified(file, sha256) {
  if (!fs.existsSync(file)) return false;
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex') === sha256;
}

function transfer(url, file, resume) {
  try {
    execFileSync('curl', ['-fsSL', '--retry', '3', ...(resume ? ['-C', '-'] : []), '-o', file, url],
      { stdio: 'inherit' });
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error('Install curl and run mafw setup-voice again.');
    throw err;
  }
}

export async function downloadFile(url, target, sha256, fetch = transfer) {
  if (await verified(target, sha256)) return;
  const partial = target + '.partial';
  if (!await verified(partial, sha256)) {
    const resume = !!fs.statSync(partial, { throwIfNoEntry: false })?.size;
    try {
      fetch(url, partial, resume);
    } catch (err) {
      // Keep interrupted transfers. Start over if the server refuses a range.
      if (!resume || err.status !== 33) throw err;
      fetch(url, partial, false);
    }
    if (!await verified(partial, sha256)) {
      fs.rmSync(partial, { force: true });
      throw new Error('SHA-256 mismatch for ' + path.basename(target) + '. Run mafw setup-voice again.');
    }
  }
  fs.renameSync(partial, target);
}

export async function download(engine) {
  const assets = engine === 'whisper' ? whisper : parakeet;
  const dir = weights(engine);
  fs.mkdirSync(dir, { recursive: true });
  for (const file of modelFiles(engine)) {
    await downloadFile('https://huggingface.co/' + assets.repo + '/' + file, path.join(dir, file), assets[file]);
  }
}
