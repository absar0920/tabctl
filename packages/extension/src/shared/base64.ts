/** Base64 helpers usable in service workers (no Buffer). */

/** Encodes bytes as base64 (chunked to stay below the argument-count limit of `fromCharCode`). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Decoded size in bytes of a base64 string (no decoding). */
export function base64ByteLength(b64: string): number {
  const length = b64.length;
  if (length === 0) return 0;
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((length * 3) / 4) - padding;
}

/** Decodes the first `count` bytes of a base64 string (enough to sniff image headers). */
export function base64Prefix(b64: string, count: number): Uint8Array {
  const chars = Math.ceil(count / 3) * 4;
  const binary = atob(b64.slice(0, Math.min(chars, b64.length - (b64.length % 4))));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out.subarray(0, count);
}
