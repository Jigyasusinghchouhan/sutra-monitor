// Regenerates the favicon set in public/ (no dependencies): node scripts/make-favicons.mjs
// Design: deep-green rounded square, white hub node linked to four mint satellite nodes.
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";

const GREEN = [28, 80, 62], WHITE = [255, 255, 255], MINT = [159, 224, 190];
const nodes = [[0.22, 0.24], [0.78, 0.24], [0.22, 0.76], [0.78, 0.76]];
const dist = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};
function sample(x, y) { // x,y in 0..1 -> [r,g,b,a]
  const r = 0.22; // corner radius
  const cx = Math.min(Math.max(x, r), 1 - r), cy = Math.min(Math.max(y, r), 1 - r);
  if (Math.hypot(x - cx, y - cy) > r) return [0, 0, 0, 0];
  for (const [nx, ny] of nodes) if (Math.hypot(x - nx, y - ny) < 0.095) return [...MINT, 255];
  if (Math.hypot(x - 0.5, y - 0.5) < 0.17) return [...WHITE, 255];
  for (const [nx, ny] of nodes) if (dist(x, y, 0.5, 0.5, nx, ny) < 0.028) return [...MINT, 255];
  return [...GREEN, 255];
}
function render(size) {
  const ss = 4, px = Buffer.alloc(size * size * 4);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sj = 0; sj < ss; sj++) for (let si = 0; si < ss; si++) {
      const [cr, cg, cb, ca] = sample((i + (si + .5) / ss) / size, (j + (sj + .5) / ss) / size);
      r += cr * ca; g += cg * ca; b += cb * ca; a += ca;
    }
    const o = (j * size + i) * 4, n = ss * ss;
    px[o] = a ? r / a : 0; px[o + 1] = a ? g / a : 0; px[o + 2] = a ? b / a : 0; px[o + 3] = a / n;
  }
  return px;
}
const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcT[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const t = Buffer.from(type), l = Buffer.alloc(4), c = Buffer.alloc(4); l.writeUInt32BE(data.length); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([l, t, data, c]); };
function png(size) {
  const px = render(size), raw = Buffer.alloc((size * 4 + 1) * size);
  for (let j = 0; j < size; j++) { raw[j * (size * 4 + 1)] = 0; px.copy(raw, j * (size * 4 + 1) + 1, j * size * 4, (j + 1) * size * 4); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function ico(sizes) {
  const imgs = sizes.map(png), head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let off = head.length;
  sizes.forEach((s, i) => { const o = 6 + i * 16; head[o] = s; head[o + 1] = s; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(imgs[i].length, o + 8); head.writeUInt32LE(off, o + 12); off += imgs[i].length; });
  return Buffer.concat([head, ...imgs]);
}
const out = (f) => new URL(`../public/${f}`, import.meta.url);
writeFileSync(out("favicon-16x16.png"), png(16));
writeFileSync(out("favicon-32x32.png"), png(32));
writeFileSync(out("apple-touch-icon.png"), png(180));
writeFileSync(out("icon-192.png"), png(192));
writeFileSync(out("icon-512.png"), png(512));
writeFileSync(out("favicon.ico"), ico([16, 32, 48]));
const svgNodes = nodes.map(([x, y]) => `<line x1="32" y1="32" x2="${x * 64}" y2="${y * 64}" stroke="#9FE0BE" stroke-width="3.6" stroke-linecap="round"/><circle cx="${x * 64}" cy="${y * 64}" r="6.1" fill="#9FE0BE"/>`).join("");
writeFileSync(out("favicon.svg"), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="Sutra"><rect width="64" height="64" rx="14" fill="#1C503E"/>${svgNodes}<circle cx="32" cy="32" r="10.9" fill="#fff"/></svg>\n`);
console.log("favicons written");
