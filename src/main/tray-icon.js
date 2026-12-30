'use strict';

const zlib = require('zlib');

/** Tepsi simgesi: durum renginde yuvarlatılmış kare üzerinde beyaz nabız çizgisi. */
const COLORS = {
  connected: [16, 160, 115],
  connecting: [217, 134, 10],
  tuning: [14, 140, 178],
  error: [214, 58, 58],
  idle: [97, 110, 120]
};

// Birim kare içindeki nabız çizgisi
const PULSE = [[0.12, 0.53], [0.3, 0.53], [0.41, 0.24], [0.57, 0.79], [0.68, 0.45], [0.74, 0.53], [0.88, 0.53]];
const LINE_HALF_WIDTH = 0.052;
const CORNER = 0.24;
const SAMPLES = 4;

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function insideTile(x, y) {
  const dx = Math.max(CORNER - x, x - (1 - CORNER), 0);
  const dy = Math.max(CORNER - y, y - (1 - CORNER), 0);
  return dx * dx + dy * dy <= CORNER * CORNER;
}

function onPulse(x, y) {
  for (let i = 1; i < PULSE.length; i++) {
    const [ax, ay] = PULSE[i - 1];
    const [bx, by] = PULSE[i];
    const vx = bx - ax;
    const vy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy)));
    if (Math.hypot(x - ax - t * vx, y - ay - t * vy) <= LINE_HALF_WIDTH) return true;
  }
  return false;
}

/** Simgeyi PNG olarak çizer (kenarlar örnekleme ile yumuşatılır). */
function renderTrayPng(state, size) {
  const color = COLORS[state] || COLORS.idle;
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let tile = 0;
      let line = 0;
      for (let s = 0; s < SAMPLES * SAMPLES; s++) {
        const x = (px + ((s % SAMPLES) + 0.5) / SAMPLES) / size;
        const y = (py + (Math.floor(s / SAMPLES) + 0.5) / SAMPLES) / size;
        if (!insideTile(x, y)) continue;
        tile += 1;
        if (onPulse(x, y)) line += 1;
      }
      if (!tile) continue;
      const offset = py * (1 + size * 4) + 1 + px * 4;
      const white = line / tile;
      for (let c = 0; c < 3; c++) raw[offset + c] = Math.round(color[c] + (255 - color[c]) * white);
      raw[offset + 3] = Math.round((tile / (SAMPLES * SAMPLES)) * 255);
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit derinliği
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

module.exports = { renderTrayPng };
