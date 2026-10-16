import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { TabctlError } from '@tabctl/protocol';

/** Content of `daemon.pid`: lets clients discover a running daemon (and its actual port). */
export interface PidFileInfo {
  pid: number;
  host?: string;
  port?: number;
  version?: string;
  startedAt?: string;
}

export const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

export function readPidFile(path: string): PidFileInfo | undefined {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as PidFileInfo;
    return Number.isInteger(value.pid) && value.pid > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Exclusive lock on the config directory: one daemon per config dir (and therefore per token,
 * script library and log). Stale files left by crashed daemons are taken over.
 */
export class PidLock {
  readonly #path: string;
  #held = false;

  constructor(path: string) {
    this.#path = path;
  }

  acquire(): void {
    mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        writeFileSync(this.#path, JSON.stringify({ pid: process.pid }), { flag: 'wx', mode: 0o600 });
        this.#held = true;
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      const owner = readPidFile(this.#path);
      if (owner && isProcessAlive(owner.pid)) {
        throw new TabctlError(
          'E_INTERNAL',
          `tabctld is already running (pid ${owner.pid}${owner.port ? `, port ${owner.port}` : ''})`,
          { hint: 'Stop it with `tabctl daemon stop`.', data: owner },
        );
      }
      try {
        unlinkSync(this.#path); // stale
      } catch {
        // Someone else removed it first; retry.
      }
    }
    throw new TabctlError('E_INTERNAL', `Could not acquire ${this.#path}`);
  }

  /** Records the bound address once listening. */
  update(info: Omit<PidFileInfo, 'pid'>): void {
    if (!this.#held) return;
    writeFileSync(this.#path, JSON.stringify({ pid: process.pid, ...info }), { mode: 0o600 });
  }

  release(): void {
    if (!this.#held) return;
    this.#held = false;
    try {
      if (readPidFile(this.#path)?.pid === process.pid) unlinkSync(this.#path);
    } catch {
      // Already gone.
    }
  }
}
