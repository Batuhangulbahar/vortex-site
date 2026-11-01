'use strict';
// Generates the Vortex logo assets (PNG + ICO) with no dependencies:
// an anti-aliased swirl of three curved arms, violet -> cyan, on transparency.
// Usage: node tools/make-icons.js [outDir]   (default: <repo>/assets)

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const VIOLET = [124, 58, 237];
const CYAN = [34, 211, 238];
const LIGHT = [233, 213, 255];

// ---------- CRC32 / PNG encoder ----------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

// rgba: Uint8Array of width*height*4, straight (non-premultiplied) alpha.
function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

// ICO container with PNG-compressed entries (supported since Windows Vista).
function encodeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + 16 * images.length;
  for (const img of images) {
    const e = Buffer.alloc(16);
    e[0] = img.size >= 256 ? 0 : img.size;
    e[1] = img.size >= 256 ? 0 : img.size;
    e[2] = 0; // palette colors
    e[3] = 0; // reserved
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(img.png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += img.png.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

// ---------- Logo geometry ----------

function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function wrapAngle(a) {
  a = (a + Math.PI) % (2 * Math.PI);
  if (a < 0) a += 2 * Math.PI;
  return a - Math.PI;
}

// Returns [r, g, b] if the normalized point (x, y) in [-1, 1] is inside the logo, else null.
function makeShape(size) {
  const small = size <= 24;
  const ARMS = 3;
  const TWIST = 2.6; // radians of swirl from inner to outer radius
  const R0 = 0.16;
  const R1 = 0.98;
  const HALF_WIDTH = small ? 0.27 : 0.22;
  const CORE_OUT = small ? 0.27 : 0.24;
  const CORE_IN = small ? 0 : 0.085;

  function armHalfWidth(u) {
    // Thick body near the core, tapering to a sharp tip at the outer edge.
    const body = Math.pow(1 - u, 1.15);
    const ease = Math.min(1, 0.55 + u * 3);
    return HALF_WIDTH * body * ease;
  }

  return function sample(x, y) {
    const r = Math.hypot(x, y);
    if (r > 1) return null;
    const theta = Math.atan2(y, x);
    if (r <= CORE_OUT && r >= CORE_IN) {
      return mix(LIGHT, VIOLET, Math.min(1, r / CORE_OUT));
    }
    if (r < R0 || r > R1) return null;
    const u = (r - R0) / (R1 - R0);
    const hw = armHalfWidth(u);
    const slope = Math.sqrt(1 + (TWIST / (R1 - R0)) * r * ((TWIST / (R1 - R0)) * r));
    for (let i = 0; i < ARMS; i++) {
      const base = (i * 2 * Math.PI) / ARMS - Math.PI / 2;
      const armAngle = base + TWIST * u;
      const d = (Math.abs(wrapAngle(theta - armAngle)) * r) / slope;
      if (d <= hw) {
        // Gradient runs along the arm; edges get a touch lighter for depth.
        const edge = hw > 0 ? d / hw : 0;
        const c = mix(VIOLET, CYAN, Math.pow(u, 0.85));
        return mix(c, LIGHT, 0.12 * edge * (1 - u));
      }
    }
    return null;
  };
}

function renderLogo(size) {
  const ss = size <= 64 ? 8 : 4;
  const margin = size <= 24 ? 0.5 : size * 0.04;
  const radius = size / 2 - margin;
  const shape = makeShape(size);
  const out = new Uint8Array(size * size * 4);
  const n = ss * ss;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let cr = 0;
      let cg = 0;
      let cb = 0;
      let hits = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (px + (sx + 0.5) / ss - size / 2) / radius;
          const y = (py + (sy + 0.5) / ss - size / 2) / radius;
          const c = shape(x, y);
          if (c) {
            cr += c[0];
            cg += c[1];
            cb += c[2];
            hits++;
          }
        }
      }
      const o = (py * size + px) * 4;
      if (hits) {
        out[o] = Math.round(cr / hits);
        out[o + 1] = Math.round(cg / hits);
        out[o + 2] = Math.round(cb / hits);
        out[o + 3] = Math.round((hits / n) * 255);
      }
    }
  }
  return out;
}

function pngFor(size) {
  return encodePng(size, size, renderLogo(size));
}

function main(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const written = [];
  const write = (name, buf) => {
    const file = path.join(outDir, name);
    fs.writeFileSync(file, buf);
    written.push(`${name} (${buf.length} bytes)`);
  };
  const cache = new Map();
  const get = (size) => {
    if (!cache.has(size)) cache.set(size, pngFor(size));
    return cache.get(size);
  };
  write('icon.png', get(256));
  write('tray-16.png', get(16));
  write('tray-32.png', get(32));
  const icoSizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
  write('icon.ico', encodeIco(icoSizes.map((size) => ({ size, png: get(size) }))));
  return written;
}

if (require.main === module) {
  const outDir = path.resolve(process.argv[2] || path.join(__dirname, '..', 'assets'));
  const written = main(outDir);
  console.log(`Vortex icons written to ${outDir}:\n  ${written.join('\n  ')}`);
}

module.exports = { encodePng, encodeIco, crc32, renderLogo, main };
