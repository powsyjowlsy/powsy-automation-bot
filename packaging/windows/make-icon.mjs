// Draws the app's icon: a white P on a rounded square in the app's blue (--accent in tokens.css).
// Run `node packaging/windows/make-icon.mjs` after changing it, and commit powsy.ico with it.
import { Buffer } from "node:buffer";
import { writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const BLUE = [0x25, 0x57, 0xd6];
const WHITE = [0xff, 0xff, 0xff];
/** Small ones for the taskbar and the clock at every screen scaling, the big one for Explorer. */
const SIZES = [16, 20, 24, 32, 40, 48, 64, 256];
const SAMPLES = 4;

/** All shapes are on a square from 0 to 1. */
function inRoundedSquare(x, y) {
  const r = 0.22;
  const dx = Math.max(r - x, 0, x - (1 - r));
  const dy = Math.max(r - y, 0, y - (1 - r));
  return dx * dx + dy * dy <= r * r;
}

/** A rectangle from `left` to `x0`, closed by a half circle to its right. */
function inBowl(x, y, left, x0, top, bottom) {
  const r = (bottom - top) / 2;
  if (y < top || y > bottom || x < left) return false;
  return x <= x0 || (x - x0) ** 2 + (y - (top + r)) ** 2 <= r * r;
}

function inLetter(x, y) {
  const stem = x >= 0.28 && x <= 0.43 && y >= 0.2 && y <= 0.8;
  const bowl = inBowl(x, y, 0.28, 0.54, 0.2, 0.62) && !inBowl(x, y, 0.43, 0.52, 0.33, 0.49);
  return stem || bowl;
}

/** Pixels from the top left, four bytes each: red, green, blue, alpha. */
function draw(size) {
  const pixels = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let inside = 0;
      const sum = [0, 0, 0];
      for (let i = 0; i < SAMPLES * SAMPLES; i++) {
        const x = (px + ((i % SAMPLES) + 0.5) / SAMPLES) / size;
        const y = (py + (Math.floor(i / SAMPLES) + 0.5) / SAMPLES) / size;
        if (!inRoundedSquare(x, y)) continue;
        inside++;
        const colour = inLetter(x, y) ? WHITE : BLUE;
        for (let c = 0; c < 3; c++) sum[c] += colour[c];
      }
      const at = (py * size + px) * 4;
      for (let c = 0; c < 3; c++) pixels[at + c] = inside ? Math.round(sum[c] / inside) : 0;
      pixels[at + 3] = Math.round((inside * 255) / (SAMPLES * SAMPLES));
    }
  }
  return pixels;
}

/** The old bitmap form, which .NET reads at every size: rows from the bottom, blue first, then an empty mask. */
function bitmap(size) {
  const pixels = draw(size);
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const body = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const from = (y * size + x) * 4;
      const to = ((size - 1 - y) * size + x) * 4;
      body.set([pixels[from + 2], pixels[from + 1], pixels[from], pixels[from + 3]], to);
    }
  }
  const mask = Buffer.alloc(Math.ceil(size / 32) * 4 * size);
  return Buffer.concat([header, body, mask]);
}

function chunk(type, data) {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function png(size) {
  const pixels = draw(size);
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) pixels.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([signature, chunk("IHDR", head), chunk("IDAT", deflateSync(rows, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

export function makeIcon() {
  const images = SIZES.map((size) => (size < 256 ? bitmap(size) : png(size)));
  const directory = Buffer.alloc(6 + 16 * SIZES.length);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(SIZES.length, 4);
  let offset = directory.length;
  SIZES.forEach((size, i) => {
    const at = 6 + 16 * i;
    directory.writeUInt8(size % 256, at); // 0 stands for 256.
    directory.writeUInt8(size % 256, at + 1);
    directory.writeUInt16LE(1, at + 4);
    directory.writeUInt16LE(32, at + 6);
    directory.writeUInt32LE(images[i].length, at + 8);
    directory.writeUInt32LE(offset, at + 12);
    offset += images[i].length;
  });
  return Buffer.concat([directory, ...images]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(new URL("powsy.ico", import.meta.url), makeIcon());
}
