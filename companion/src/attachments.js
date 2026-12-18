import path from 'node:path';
import { writeAtomic } from './files.js';

const limit = 8 * 1024 * 1024;

// Only generated names become paths. Clipboard names and MIME types are untrusted metadata.
export function decodeFiles(files = []) {
  if (!Array.isArray(files) || files.length > 8) throw new Error('Attach up to 8 files');
  let remaining = limit;
  return files.map((file, i) => {
    const { name, type, data } = file ?? {};
    if (typeof name !== 'string' || typeof type !== 'string' || typeof data !== 'string' ||
        !data || data.length > 4 * Math.ceil(remaining / 3)) throw new Error('Invalid attachment or over 8 MiB');
    const bytes = Buffer.from(data, 'base64');
    remaining -= bytes.length;
    if (remaining < 0 || bytes.toString('base64') !== data) throw new Error('Invalid attachment or over 8 MiB');
    const ext = name.match(/\.[a-z0-9]{1,10}$/i)?.[0].toLowerCase() || '.bin';
    return { bytes, info: { path: 'attachments/' + (i + 1) + ext, name: name.slice(0, 255),
      type: type.slice(0, 120), size: bytes.length } };
  });
}

export function saveFiles(dir, files) {
  return files.map(({ bytes, info }) => {
    writeAtomic(path.join(dir, info.path), bytes, 0o600);
    return info;
  });
}
