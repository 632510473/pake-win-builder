/**
 * Generate a crisp default app icon (PNG + multi-size Windows ICO) using only Node.js built-ins.
 * Run once: node scripts/generate-default-icon.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const outDir = path.resolve('template/src-tauri/icons');
fs.mkdirSync(outDir, { recursive: true });

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const mx = Math.max(qx, 0);
  const my = Math.max(qy, 0);
  return Math.hypot(mx, my) + Math.min(Math.max(qx, qy), 0) - r;
}

function renderIconPng(size) {
  const stride = 1 + size * 4;
  const raw = Buffer.alloc(stride * size);
  const half = size / 2;
  const box = size * 0.44;
  const radius = size * 0.11;

  for (let y = 0; y < size; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // filter None
    for (let x = 0; x < size; x++) {
      const px = x + 0.5 - half;
      const py = y + 0.5 - half;
      const d = sdRoundedBox(px, py, box, box, radius);
      const aa = 1 - smoothstep(-0.7, 0.7, d);
      if (aa <= 0) continue;

      const t = (x + y) / (2 * size);
      // Clean blue gradient (#2563EB -> #0EA5E9)
      let r = 37 + (14 - 37) * t;
      let g = 99 + (165 - 99) * t;
      let b = 235 + (233 - 235) * t;

      // Inner layered window/cube emblem (white)
      const outerCard = sdRoundedBox(px, py + size * 0.01, size * 0.23, size * 0.19, size * 0.045);
      const innerCut = sdRoundedBox(px, py + size * 0.04, size * 0.175, size * 0.11, size * 0.025);
      const titleDot1 = Math.hypot(px + size * 0.12, py + size * 0.12) - size * 0.022;
      const titleDot2 = Math.hypot(px + size * 0.055, py + size * 0.12) - size * 0.022;
      const titleDot3 = Math.hypot(px - size * 0.01, py + size * 0.12) - size * 0.022;

      const frameAlpha =
        (1 - smoothstep(-0.7, 0.7, outerCard)) * smoothstep(-0.7, 0.7, innerCut);
      const dotsAlpha =
        1 - smoothstep(-0.6, 0.6, Math.min(titleDot1, titleDot2, titleDot3));
      const emblem = Math.max(frameAlpha * 0.96, dotsAlpha * 0.85);

      r = r * (1 - emblem) + 255 * emblem;
      g = g * (1 - emblem) + 255 * emblem;
      b = b * (1 - emblem) + 255 * emblem;

      const off = rowOff + 1 + x * 4;
      raw[off] = Math.round(r);
      raw[off + 1] = Math.round(g);
      raw[off + 2] = Math.round(b);
      raw[off + 3] = Math.round(255 * aa);
    }
  }

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = icon
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;

  entries.forEach(({ size, png }, i) => {
    const pos = i * 16;
    dir[pos] = size >= 256 ? 0 : size;
    dir[pos + 1] = size >= 256 ? 0 : size;
    dir[pos + 2] = 0;
    dir[pos + 3] = 0;
    dir.writeUInt16LE(1, pos + 4); // planes
    dir.writeUInt16LE(32, pos + 6); // bpp
    dir.writeUInt32LE(png.length, pos + 8);
    dir.writeUInt32LE(offset, pos + 12);
    offset += png.length;
  });

  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

const sizes = [16, 32, 48, 256];
const entries = sizes.map((size) => ({ size, png: renderIconPng(size) }));
const ico = buildIco(entries);
fs.writeFileSync(path.join(outDir, 'icon.ico'), ico);
fs.writeFileSync(path.join(outDir, 'icon.png'), renderIconPng(512));

console.log(`Generated icon.ico (${ico.length} bytes) and icon.png in ${outDir}`);
