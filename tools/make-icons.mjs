// 앱 아이콘 PNG를 만든다. 의존성 없음.
// 사용: node tools/make-icons.mjs
// 그림: 남색 바탕 위 흰 기록지, 글줄 세 개 중 하나에 형광펜.
import { deflateSync, crc32 } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const INK = [0x18, 0x22, 0x2f];
const PAPER = [0xff, 0xff, 0xff];
const LINE = [0xb9, 0xc3, 0xcf];
const MARK = [0xff, 0xe5, 0x66];
const ACCENT = [0x1f, 0x4e, 0x8c];

// 모든 좌표는 0~1. 둥근 사각형 안이면 true.
function inRoundRect(x, y, left, top, right, bottom, radius) {
  if (x < left || x > right || y < top || y > bottom) return false;
  const cx = Math.min(Math.max(x, left + radius), right - radius);
  const cy = Math.min(Math.max(y, top + radius), bottom - radius);
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
}

// scale: 그림을 가운데로 줄이는 비율(마스크 아이콘은 가장자리가 잘리므로 작게 그린다).
function colorAt(x, y, { rounded, scale }) {
  if (rounded && !inRoundRect(x, y, 0, 0, 1, 1, 0.22)) return null;
  const u = (x - 0.5) / scale + 0.5;
  const v = (y - 0.5) / scale + 0.5;
  if (inRoundRect(u, v, 0.24, 0.17, 0.76, 0.83, 0.05)) {
    if (inRoundRect(u, v, 0.24, 0.17, 0.3, 0.83, 0.0)) return ACCENT;
    if (inRoundRect(u, v, 0.36, 0.3, 0.68, 0.36, 0.02)) return LINE;
    if (inRoundRect(u, v, 0.37, 0.475, 0.6, 0.525, 0.02)) return INK;
    if (inRoundRect(u, v, 0.345, 0.44, 0.695, 0.56, 0.02)) return MARK;
    if (inRoundRect(u, v, 0.36, 0.64, 0.56, 0.7, 0.02)) return LINE;
    return PAPER;
  }
  return INK;
}

function render(size, options) {
  const SAMPLES = 4;
  const row = size * 4 + 1;
  const raw = Buffer.alloc(row * size);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const color = colorAt((px + (sx + 0.5) / SAMPLES) / size, (py + (sy + 0.5) / SAMPLES) / size, options);
          if (!color) continue;
          r += color[0];
          g += color[1];
          b += color[2];
          a += 1;
        }
      }
      const offset = py * row + 1 + px * 4;
      if (a > 0) {
        raw[offset] = Math.round(r / a);
        raw[offset + 1] = Math.round(g / a);
        raw[offset + 2] = Math.round(b / a);
        raw[offset + 3] = Math.round((a / (SAMPLES * SAMPLES)) * 255);
      }
    }
  }
  return raw;
}

function chunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([head, body, tail]);
}

function png(size, options) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // 비트 깊이
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(render(size, options), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const outDir = fileURLToPath(new URL('../icons/', import.meta.url));
await mkdir(outDir, { recursive: true });

const icons = [
  ['icon-192.png', 192, { rounded: true, scale: 1 }],
  ['icon-512.png', 512, { rounded: true, scale: 1 }],
  ['icon-maskable-512.png', 512, { rounded: false, scale: 0.72 }],
  ['apple-touch-icon.png', 180, { rounded: false, scale: 0.92 }],
];

for (const [name, size, options] of icons) {
  await writeFile(`${outDir}${name}`, png(size, options));
  console.log(`icons/${name} (${size}x${size})`);
}
