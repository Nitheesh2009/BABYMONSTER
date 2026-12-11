import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUTPUT_DIR = path.resolve(process.cwd(), 'assets', 'icons');
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

// Standard CRC32 table for PNG chunk checksums
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // no interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter type 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp(v, min = 0, max = 255) {
  return Math.max(min, Math.min(max, Math.round(v)));
}

/**
 * Renders the BABYMONSTER monochrome obsidian & luminous silver orb emblem
 * as an anti-aliased RGBA pixel buffer at any resolution.
 */
function renderBabymonsterIcon(size, isTray = false) {
  const rgba = Buffer.alloc(size * size * 4);
  const half = size / 2;
  const radius = size * 0.46;
  const cornerRadius = size * 0.22;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      const dx = px - half;
      const dy = py - half;
      const dist = Math.hypot(dx, dy);

      // Rounded-square squircle mask for app icon; circular mask for tray icon
      let alpha = 255;
      if (isTray) {
        const edge = radius - dist;
        alpha = clamp((edge + 0.75) * 180);
      } else {
        const boxHalf = size * 0.455;
        const qx = Math.abs(dx) - (boxHalf - cornerRadius);
        const qy = Math.abs(dy) - (boxHalf - cornerRadius);
        const sd =
          Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
          Math.min(Math.max(qx, qy), 0) -
          cornerRadius;
        alpha = clamp((-sd + 0.75) * 180);
      }

      if (alpha <= 0) {
        continue;
      }

      // Deep obsidian radial base
      const normDist = dist / (size * 0.5);
      let r = 9 + (1 - Math.min(1, normDist)) * 12;
      let g = 10 + (1 - Math.min(1, normDist)) * 14;
      let b = 14 + (1 - Math.min(1, normDist)) * 20;

      // Subtle top-left metallic sheen
      const sheen = Math.max(0, 1 - Math.hypot((dx + size * 0.16) / (size * 0.55), (dy + size * 0.18) / (size * 0.55)));
      r += sheen * 16;
      g += sheen * 18;
      b += sheen * 24;

      // Outer precision ring
      const outerRingR = size * (isTray ? 0.36 : 0.33);
      const outerThickness = Math.max(1.1, size * 0.032);
      const outerRingDist = Math.abs(dist - outerRingR);
      if (outerRingDist < outerThickness) {
        const intensity = 1 - outerRingDist / outerThickness;
        r += intensity * 195;
        g += intensity * 200;
        b += intensity * 212;
      }

      // Inner orbital arc (shifted slightly for dynamic depth)
      const innerRingR = size * (isTray ? 0.21 : 0.215);
      const innerThickness = Math.max(1.0, size * 0.022);
      const innerRingDist = Math.abs(Math.hypot(dx - size * 0.015, dy + size * 0.015) - innerRingR);
      if (innerRingDist < innerThickness) {
        const intensity = 1 - innerRingDist / innerThickness;
        r += intensity * 150;
        g += intensity * 158;
        b += intensity * 172;
      }

      // Central luminous core sphere
      const coreR = size * (isTray ? 0.13 : 0.125);
      if (dist < coreR * 1.9) {
        const glow = Math.exp(-Math.pow(dist / (coreR * 0.95), 2));
        r += glow * 238;
        g += glow * 242;
        b += glow * 248;
      }

      // Subtle border highlight on squircle app icon
      if (!isTray) {
        const boxHalf = size * 0.455;
        const qx = Math.abs(dx) - (boxHalf - cornerRadius);
        const qy = Math.abs(dy) - (boxHalf - cornerRadius);
        const sd =
          Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
          Math.min(Math.max(qx, qy), 0) -
          cornerRadius;
        if (sd > -Math.max(1.2, size * 0.012) && sd < 0.5) {
          r += 42;
          g += 45;
          b += 54;
        }
      }

      const idx = (y * size + x) * 4;
      rgba[idx] = clamp(r);
      rgba[idx + 1] = clamp(g);
      rgba[idx + 2] = clamp(b);
      rgba[idx + 3] = alpha;
    }
  }

  return encodeRgbaPng(size, size, rgba);
}

/**
 * Packages multiple PNG frames (16, 32, 48, 64, 128, 256) into a valid Windows .ico file.
 */
function buildWindowsIco(pngFrames) {
  const count = pngFrames.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;

  for (const frame of pngFrames) {
    const entry = Buffer.alloc(16);
    entry[0] = frame.size >= 256 ? 0 : frame.size;
    entry[1] = frame.size >= 256 ? 0 : frame.size;
    entry[2] = 0; // palette colors
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(frame.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += frame.data.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngFrames.map((f) => f.data)]);
}

const icon512 = renderBabymonsterIcon(512, false);
fs.writeFileSync(path.join(OUTPUT_DIR, 'icon.png'), icon512);

const tray32 = renderBabymonsterIcon(32, true);
fs.writeFileSync(path.join(OUTPUT_DIR, 'tray.png'), tray32);

const icoSizes = [16, 32, 48, 64, 128, 256];
const frames = icoSizes.map((sz) => ({ size: sz, data: renderBabymonsterIcon(sz, false) }));
const icoBuffer = buildWindowsIco(frames);
fs.writeFileSync(path.join(OUTPUT_DIR, 'icon.ico'), icoBuffer);

console.log(
  `Generated BABYMONSTER Windows icons in ${OUTPUT_DIR}: icon.ico (${icoBuffer.length} bytes), icon.png (${icon512.length} bytes), tray.png (${tray32.length} bytes)`,
);
