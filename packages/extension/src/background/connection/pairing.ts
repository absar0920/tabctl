/**
 * Crypto of the extension ↔ daemon pairing (SPEC §3): random nonces and HMAC-SHA256 proofs over
 * WebCrypto. The pairing token is the HMAC key and never leaves the extension.
 */

const hex = (bytes: ArrayBuffer | Uint8Array): string =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');

/** 32 random bytes as lowercase hex (what `isPairingNonce` accepts). */
export function pairingNonce(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return hex(bytes);
}

/** HMAC-SHA256 of `input` keyed with `key`, as lowercase hex. */
export async function hmacHex(key: string, input: string): Promise<string> {
  const encoder = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return hex(await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(input)));
}

/** Compares two hex proofs without an early exit. */
export function sameProof(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
