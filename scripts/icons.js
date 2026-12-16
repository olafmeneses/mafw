// Draws the toolbar icons: a dark rounded square with a white lowercase "m". No dependencies.
// Run: node scripts/icons.js   (writes 16.png, 32.png, 48.png, 128.png under extension/icons)
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const BG = [0x1a, 0x1a, 0x1a];
const FG = [0xff, 0xff, 0xff];
const SS = 4; // supersampling per axis

// Shapes in unit coordinates (0..1).
const RADIUS = 0.22;
const STROKE = 0.105;
const X = [0.275, 0.5, 0.725]; // the three stems
const TOP = 0.36;
const BASE = 0.69;
const ARCH = (X[1] - X[0]) / 2; // arch radius
const ARCH_Y = TOP + ARCH;

function inRoundedSquare(x, y) {
  const dx = Math.max(RADIUS - x, x - (1 - RADIUS), 0);
  const dy = Math.max(RADIUS - y, y - (1 - RADIUS), 0);
  return dx * dx + dy * dy <= RADIUS * RADIUS;
}

const distSegment = (x, y, x0, y0, y1) => Math.hypot(x - x0, y < y0 ? y0 - y : y > y1 ? y - y1 : 0);
function distUpperArc(x, y, cx) {
  if (y <= ARCH_Y) return Math.abs(Math.hypot(x - cx, y - ARCH_Y) - ARCH);
  return Math.min(Math.hypot(x - (cx - ARCH), y - ARCH_Y), Math.hypot(x - (cx + ARCH), y - ARCH_Y));
}

function inGlyph(x, y) {
  const d = Math.min(
    distSegment(x, y, X[0], TOP, BASE),
    distSegment(x, y, X[1], ARCH_Y, BASE),
    distSegment(x, y, X[2], ARCH_Y, BASE),
    distUpperArc(x, y, (X[0] + X[1]) / 2),
    distUpperArc(x, y, (X[1] + X[2]) / 2),
  );
  return d <= STROKE / 2;
}

function render(size) {
  const px = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let pxl = 0; pxl < size; pxl++) {
      let cover = 0;
      let glyph = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = (pxl + (sx + 0.5) / SS) / size;
          const y = (py + (sy + 0.5) / SS) / size;
          if (!inRoundedSquare(x, y)) continue;
          cover++;
          if (inGlyph(x, y)) glyph++;
        }
      }
      const i = (py * size + pxl) * 4;
      const g = cover ? glyph / cover : 0;
      for (let c = 0; c < 3; c++) px[i + c] = Math.round(BG[c] + (FG[c] - BG[c]) * g);
      px[i + 3] = Math.round((cover / (SS * SS)) * 255);
    }
  }
  return png(size, px);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const size of [16, 32, 48, 128]) writeFileSync(new URL(`../extension/icons/${size}.png`, import.meta.url), render(size));
