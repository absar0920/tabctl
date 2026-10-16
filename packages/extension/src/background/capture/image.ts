import { base64Prefix } from '../../shared/base64.js';

/** Pixel size of a PNG, JPEG or WebP image from its first bytes (no decoding). */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  const u16be = (i: number) => ((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0);
  const u32be = (i: number) => ((u16be(i) << 16) >>> 0) + u16be(i + 2);
  const u16le = (i: number) => (bytes[i] ?? 0) | ((bytes[i + 1] ?? 0) << 8);
  const u24le = (i: number) => u16le(i) | ((bytes[i + 2] ?? 0) << 16);
  // PNG: signature + IHDR width/height.
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { width: u32be(16), height: u32be(20) };
  }
  // JPEG: walk segments to the first SOFn marker.
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return undefined;
      const marker = bytes[i + 1] ?? 0;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: u16be(i + 7), height: u16be(i + 5) };
      }
      i += 2 + u16be(i + 2);
    }
    return undefined;
  }
  // WebP: RIFF....WEBP + VP8 / VP8L / VP8X chunk.
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45) {
    const chunk = String.fromCharCode(bytes[12] ?? 0, bytes[13] ?? 0, bytes[14] ?? 0, bytes[15] ?? 0);
    if (chunk === 'VP8 ') return { width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff };
    if (chunk === 'VP8L') {
      const b = (i: number) => bytes[21 + i] ?? 0;
      return {
        width: 1 + (((b(1) & 0x3f) << 8) | b(0)),
        height: 1 + (((b(3) & 0x0f) << 10) | (b(2) << 2) | ((b(1) & 0xc0) >> 6)),
      };
    }
    if (chunk === 'VP8X') return { width: 1 + u24le(24), height: 1 + u24le(27) };
  }
  return undefined;
}

/** {@link imageSize} of base64 data. JPEG headers can be long (EXIF), so up to 64 KiB are decoded. */
export function base64ImageSize(b64: string): { width: number; height: number } {
  for (const count of [32, 65_536]) {
    const size = imageSize(base64Prefix(b64, count));
    if (size) return size;
  }
  return { width: 0, height: 0 };
}

/** Paper sizes in inches (Page.printToPDF uses inches). */
export const PAPER_SIZES: Readonly<Record<string, { width: number; height: number }>> = {
  Letter: { width: 8.5, height: 11 },
  Legal: { width: 8.5, height: 14 },
  Tabloid: { width: 11, height: 17 },
  Ledger: { width: 17, height: 11 },
  A0: { width: 33.1, height: 46.8 },
  A1: { width: 23.4, height: 33.1 },
  A2: { width: 16.54, height: 23.4 },
  A3: { width: 11.7, height: 16.54 },
  A4: { width: 8.27, height: 11.7 },
  A5: { width: 5.83, height: 8.27 },
  A6: { width: 4.13, height: 5.83 },
};
