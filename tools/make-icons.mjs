// 앱 아이콘 PNG를 만든다. 의존성 없음.
// 사용: node tools/make-icons.mjs
// 그림: 노란 바탕 위 흰 말풍선, 그 안에 글줄 세 개.
import { deflateSync, crc32 } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const INK = [0x1f, 0x29, 0x33];
const PAPER = [0xff, 0xff, 0xff];
const LINE = [0xc3, 0xcc, 0xd6];
const ACCENT = [0xff, 0xd4, 0x3b];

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
  if (inRoundRect(u, v, 0.31, 0.37, 0.69, 0.43, 0.03)) return INK;
  if (inRoundRect(u, v, 0.31, 0.49, 0.62, 0.55, 0.03)) return LINE;
  if (inRoundRect(u, v, 0.31, 0.61, 0.5, 0.67, 0.03)) return LINE;
  if (inRoundRect(u, v, 0.2, 0.26, 0.8, 0.78, 0.11) || inTail(u, v)) return PAPER;
  return ACCENT;
}

// 말풍선 왼쪽 위 꼬리: (0.2, 0.2)에서 풍선 윗변과 왼쪽 변으로 이어지는 삼각형.
function inTail(u, v) {
  const [ax, ay, bx, by, cx, cy] = [0.2, 0.2, 0.4, 0.3, 0.2, 0.42];
  const side = (px, py, qx, qy) => (qx - px) * (v - py) - (qy - py) * (u - px);
  const d1 = side(ax, ay, bx, by);
  const d2 = side(bx, by, cx, cy);
  const d3 = side(cx, cy, ax, ay);
  return (d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0);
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
