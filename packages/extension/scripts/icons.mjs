import { deflateSync } from 'node:zlib';

/** Generates the toolbar/store icons as PNGs (no binary assets in git): a purple tile with two "eyes". */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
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

function encodePng(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < size; x++) raw.set(pixel(x, y), row + 1 + x * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** @param {number} size */
export function iconPng(size) {
  const r = size * 0.2; // corner radius
  const inside = (x, y) => {
    const cx = Math.min(Math.max(x, r), size - r);
    const cy = Math.min(Math.max(y, r), size - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  };
  const eye = (x, y) => {
    const ey = size * 0.45;
    const er = size * 0.11;
    return (
      (x - size * 0.33) ** 2 + (y - ey) ** 2 <= er * er || (x - size * 0.67) ** 2 + (y - ey) ** 2 <= er * er
    );
  };
  const mouth = (x, y) => y > size * 0.66 && y < size * 0.74 && x > size * 0.3 && x < size * 0.7;
  return encodePng(size, (x, y) => {
    const px = x + 0.5;
    const py = y + 0.5;
    if (!inside(px, py)) return [0, 0, 0, 0];
    if (eye(px, py) || mouth(px, py)) return [255, 255, 255, 255];
    return [124, 58, 237, 255];
  });
}

export const ICON_SIZES = [16, 32, 48, 128];
