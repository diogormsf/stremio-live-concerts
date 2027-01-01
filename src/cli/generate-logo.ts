#!/usr/bin/env node
/**
 * Generate a crisp, antialiased 256x256 PNG logo for Stremio Live Concerts.
 * Uses only Node.js built-ins (node:zlib, node:fs, node:path).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const WIDTH = 256;
const HEIGHT = 256;

type RGB = [number, number, number];
type RGBA = [number, number, number, number];

const clamp = (v: number, lo = 0, hi = 1): number => (v < lo ? lo : v > hi ? hi : v);
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const mixColor = (c1: RGB, c2: RGB, t: number): RGB => [
  mix(c1[0], c2[0], t),
  mix(c1[1], c2[1], t),
  mix(c1[2], c2[2], t),
];
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

function alphaOver(dst: RGBA, src: RGB, srcA: number): RGBA {
  const sa = clamp(srcA);
  const da = dst[3];
  const outA = sa + da * (1 - sa);
  if (outA <= 1e-6) return [0, 0, 0, 0];
  return [
    (src[0] * sa + dst[0] * da * (1 - sa)) / outA,
    (src[1] * sa + dst[1] * da * (1 - sa)) / outA,
    (src[2] * sa + dst[2] * da * (1 - sa)) / outA,
    outA,
  ];
}

function sdRoundedBox(px: number, py: number, cx: number, cy: number, hx: number, hy: number, r: number): number {
  const dx = Math.abs(px - cx) - hx + r;
  const dy = Math.abs(py - cy) - hy + r;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

const sdCircle = (px: number, py: number, cx: number, cy: number, r: number): number =>
  Math.hypot(px - cx, py - cy) - r;

function sdSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay + 1e-12));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function sdPlayTriangle(px: number, py: number, cx: number, cy: number, size: number): number {
  const x = px - cx;
  const y = py - cy;
  const v0: [number, number] = [-size * 0.62, -size * 0.72];
  const v1: [number, number] = [-size * 0.62, size * 0.72];
  const v2: [number, number] = [size * 0.85, 0];
  const minD = Math.min(
    sdSegment(x, y, v0[0], v0[1], v1[0], v1[1]),
    sdSegment(x, y, v1[0], v1[1], v2[0], v2[1]),
    sdSegment(x, y, v2[0], v2[1], v0[0], v0[1]),
  );
  const sign = (ax: number, ay: number, bx: number, by: number): number => (x - bx) * (ay - by) - (ax - bx) * (y - by);
  const b1 = sign(v0[0], v0[1], v1[0], v1[1]) < 0;
  const b2 = sign(v1[0], v1[1], v2[0], v2[1]) < 0;
  const b3 = sign(v2[0], v2[1], v0[0], v0[1]) < 0;
  return b1 === b2 && b2 === b3 ? -minD : minD;
}

function renderPixel(x: number, y: number): RGBA {
  const tileD = sdRoundedBox(x, y, 128, 128, 120, 120, 52);
  const tileA = clamp(0.5 - tileD);
  if (tileA <= 0) return [0, 0, 0, 0];

  const gradT = clamp((x * 0.45 + y * 0.55) / 256);
  const bg = mixColor([0.08, 0.06, 0.16], [0.14, 0.08, 0.28], gradT);
  const glowL = Math.exp(-(((x - 68) / 86) ** 2 + ((y - 42) / 96) ** 2));
  const glowR = Math.exp(-(((x - 188) / 86) ** 2 + ((y - 42) / 96) ** 2));
  const glowC = Math.exp(-(((x - 128) / 90) ** 2 + ((y - 134) / 80) ** 2));

  let col: RGB = [
    bg[0] + 0.34 * glowL + 0.46 * glowR + 0.18 * glowC,
    bg[1] + 0.18 * glowL + 0.15 * glowR + 0.08 * glowC,
    bg[2] + 0.68 * glowL + 0.32 * glowR + 0.35 * glowC,
  ];

  const cone = (ox: number, oy: number, tx: number, ty: number, spread: number): number => {
    const vx = tx - ox;
    const vy = ty - oy;
    const len = Math.hypot(vx, vy);
    const ux = vx / len;
    const uy = vy / len;
    const dx = x - ox;
    const dy = y - oy;
    const proj = dx * ux + dy * uy;
    if (proj < 0 || proj > 260) return 0;
    const perp = Math.abs(-dx * uy + dy * ux);
    const halfW = 8 + proj * spread;
    return smoothstep(halfW + 18, halfW - 8, perp) * (1 - proj / 260) ** 1.45;
  };

  col = mixColor(col, [0.55, 0.39, 1.0], cone(48, 22, 148, 210, 0.22) * 0.18);
  col = mixColor(col, [0.98, 0.68, 0.26], cone(208, 22, 108, 210, 0.22) * 0.16);

  let px: RGBA = [clamp(col[0]), clamp(col[1]), clamp(col[2]), tileA];

  const borderD = Math.abs(tileD + 2.5) - 1.5;
  px = alphaOver(px, mixColor([0.68, 0.52, 1.0], [1.0, 0.72, 0.35], clamp(x / 256)), clamp(0.5 - borderD) * 0.28 * tileA);

  const bars: ReadonlyArray<[number, number]> = [
    [52, 30],
    [72, 56],
    [92, 42],
    [164, 42],
    [184, 58],
    [204, 30],
  ];
  for (const [bx, halfH] of bars) {
    const ba = clamp(0.5 - sdRoundedBox(x, y, bx, 134, 6.2, halfH, 6.2));
    if (ba > 0) {
      const bt = clamp((y - (134 - halfH)) / (2 * halfH));
      px = alphaOver(px, mixColor([0.99, 0.76, 0.32], [0.54, 0.36, 0.98], bt), ba * 0.92 * tileA);
    }
  }

  const ringOuter = sdCircle(x, y, 128, 128, 50);
  px = alphaOver(px, [0.62, 0.42, 1.0], Math.exp(-((Math.max(ringOuter, 0) / 14) ** 2)) * 0.3 * tileA);

  const discA = clamp(0.5 - ringOuter);
  if (discA > 0) {
    const dt = clamp(((x - 78) * 0.55 + (y - 78) * 0.45) / 100);
    let discCol = mixColor([0.46, 0.29, 0.98], [0.93, 0.39, 0.56], dt * 0.78);
    discCol = mixColor(discCol, [0.99, 0.71, 0.27], clamp((dt - 0.55) / 0.45));
    px = alphaOver(px, discCol, discA * tileA);
  }

  px = alphaOver(px, [1, 1, 1], clamp(0.5 - (Math.abs(sdCircle(x, y, 128, 128, 44.5)) - 1.5)) * 0.32 * tileA);
  px = alphaOver(px, [0.98, 0.98, 1], clamp(0.5 - (sdPlayTriangle(x, y, 130, 128, 22) - 2.2)) * tileA);

  const ha = clamp(0.5 - sdRoundedBox(x, y, 128, 206, 68, 3.2, 3.2));
  if (ha > 0) {
    px = alphaOver(px, mixColor([0.48, 0.36, 0.98], [0.99, 0.74, 0.3], clamp((x - 60) / 136)), ha * 0.65 * tileA);
  }

  const dotD = sdCircle(x, y, 198, 58, 7);
  px = alphaOver(px, [1, 0.3, 0.36], Math.exp(-((Math.max(dotD, 0) / 9) ** 2)) * 0.55 * tileA);
  px = alphaOver(px, [1, 0.34, 0.38], clamp(0.5 - dotD) * tileA);

  return px;
}

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function main(): void {
  const offsets: ReadonlyArray<[number, number]> = [
    [0.25, 0.25],
    [0.75, 0.25],
    [0.25, 0.75],
    [0.75, 0.75],
  ];
  const raw = Buffer.alloc(HEIGHT * (1 + WIDTH * 4));
  for (let y = 0; y < HEIGHT; y += 1) {
    const rowStart = y * (1 + WIDTH * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < WIDTH; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (const [ox, oy] of offsets) {
        const [pr, pg, pb, pa] = renderPixel(x + ox, y + oy);
        r += pr * pa;
        g += pg * pa;
        b += pb * pa;
        a += pa;
      }
      a /= 4;
      if (a > 1e-6) {
        r = r / 4 / a;
        g = g / 4 / a;
        b = b / 4 / a;
      }
      const p = rowStart + 1 + x * 4;
      raw[p] = Math.round(clamp(r) * 255);
      raw[p + 1] = Math.round(clamp(g) * 255);
      raw[p + 2] = Math.round(clamp(b) * 255);
      raw[p + 3] = Math.round(clamp(a) * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(WIDTH, 0);
  ihdr.writeUInt32BE(HEIGHT, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const outPath = path.join(repoRoot, 'assets', 'logo.png');
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, png);
  console.log(`Generated ${outPath} (${png.length} bytes)`);
}

main();
