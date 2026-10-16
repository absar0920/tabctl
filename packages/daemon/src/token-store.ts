import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const TOKEN_RE = /^[A-Za-z0-9._~+/=-]{16,}$/;

/** Generates a new token: 32 random bytes, hex encoded. */
export const generateToken = (): string => randomBytes(32).toString('hex');

/**
 * Returns the auth token stored at `path`, creating it (mode 0600, directory 0700) on first use.
 * An existing file with an unusable token is regenerated. Exclusive creation makes concurrent
 * daemon starts agree on a single token.
 */
export function ensureTokenFile(path: string): string {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const existing = readToken(path);
  if (existing) return existing;
  const token = generateToken();
  try {
    writeFileSync(path, `${token}\n`, { mode: 0o600, flag: 'wx' });
    return token;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const raced = readToken(path);
    if (raced) return raced;
    writeFileSync(path, `${token}\n`, { mode: 0o600 });
    chmodSync(path, 0o600);
    return token;
  }
}

function readToken(path: string): string | undefined {
  try {
    const value = readFileSync(path, 'utf8').trim();
    return TOKEN_RE.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
