import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isPidFileOwnerRunning, type PidProbe, procStatStartTime, TabctlError } from '@tabctl/protocol';

/** Content of `daemon.pid`: lets clients discover a running daemon (and its actual port). */
export interface PidFileInfo {
  pid: number;
  /** Process start time (Linux `/proc/<pid>/stat`): tells the daemon from a process that reused its pid. */
  startTime?: string;
  host?: string;
  port?: number;
  version?: string;
  startedAt?: string;
}

/** Pid files this process holds right now (several daemons may run in one process, e.g. tests). */
const HELD = new Set<string>();

export const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** A process of this user runs under `pid` (EPERM: someone else's, so not our daemon). */
const isOwnProcess = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** What runs under `pid` now: alive (ours), and its start time / command line where the platform tells. */
export function probePid(pid: number): PidProbe {
  if (!isOwnProcess(pid)) return { alive: false };
  const probe: PidProbe = { alive: true };
  try {
    const startTime = procStatStartTime(readFileSync(`/proc/${pid}/stat`, 'utf8'));
    if (startTime !== undefined) probe.startTime = startTime;
  } catch {
    // Not Linux (or /proc hidden).
  }
  try {
    probe.cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').trim();
  } catch {
    if (process.platform !== 'win32') {
      const ps = spawnSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8', timeout: 2_000 });
      if (ps.status === 0 && ps.stdout.trim() !== '') probe.cmdline = ps.stdout.trim();
    }
  }
  return probe;
}

/** This process's start time (Linux), recorded in the pid file. */
const ownStartTime = (): string | undefined => {
  try {
    return procStatStartTime(readFileSync('/proc/self/stat', 'utf8'));
  } catch {
    return undefined;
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
 * script library and log). Stale files are taken over: left by a crashed daemon, or naming a pid that
 * now belongs to another process (reused after a crash, reboot or container restart, or this very
 * process) — the recorded start time (else the command line) tells them apart.
 */
export class PidLock {
  readonly #path: string;
  #held = false;

  constructor(path: string) {
    this.#path = resolve(path);
  }

  acquire(): void {
    mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        writeFileSync(this.#path, JSON.stringify(this.#record()), { flag: 'wx', mode: 0o600 });
        this.#held = true;
        HELD.add(this.#path);
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      const owner = readPidFile(this.#path);
      if (owner && this.#running(owner)) {
        throw new TabctlError(
          'E_INTERNAL',
          `tabctld is already running (pid ${owner.pid}${owner.port ? `, port ${owner.port}` : ''})`,
          {
            hint: `Stop it with \`tabctl daemon stop\`. If no tabctld is running, delete ${this.#path}.`,
            data: owner,
          },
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
  update(info: Omit<PidFileInfo, 'pid' | 'startTime'>): void {
    if (!this.#held) return;
    writeFileSync(this.#path, JSON.stringify({ ...this.#record(), ...info }), { mode: 0o600 });
  }

  release(): void {
    if (!this.#held) return;
    this.#held = false;
    HELD.delete(this.#path);
    try {
      if (readPidFile(this.#path)?.pid === process.pid) unlinkSync(this.#path);
    } catch {
      // Already gone.
    }
  }

  #record(): Pick<PidFileInfo, 'pid' | 'startTime'> {
    const startTime = ownStartTime();
    return startTime === undefined ? { pid: process.pid } : { pid: process.pid, startTime };
  }

  /** Whether the recorded owner still runs as the daemon that wrote the file. */
  #running(owner: PidFileInfo): boolean {
    // Our own pid: a daemon of this process holds it, or the file is from an earlier incarnation.
    if (owner.pid === process.pid) return HELD.has(this.#path);
    return isPidFileOwnerRunning(owner, probePid(owner.pid));
  }
}
