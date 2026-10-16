import { type ChildProcess, spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';

export interface ManagedProcess {
  readonly name: string;
  readonly pid: number;
  readonly child: ChildProcess;
  /** Resolves with the exit code (or signal name) once the process is gone. */
  readonly exited: Promise<number | string>;
  readonly hasExited: () => boolean;
}

export interface SpawnOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** stdout and stderr are appended to this file. */
  logFile: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal); // the whole process group (browser helpers included)
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      /* already gone */
    }
  }
}

/**
 * Spawns long-running processes in their own process groups and tears every one of them down,
 * even when the test runner exits abruptly (a synchronous `exit` hook SIGKILLs what is left).
 */
export class ProcessManager {
  /** pid → "has it exited?" for every process group still to be torn down. */
  readonly #live = new Map<number, () => boolean>();
  readonly #onExit = () => {
    for (const pid of this.#live.keys()) signalGroup(pid, 'SIGKILL');
  };

  constructor() {
    process.on('exit', this.#onExit);
  }

  spawn(name: string, command: string, args: readonly string[], options: SpawnOptions): ManagedProcess {
    const fd = openSync(options.logFile, 'a');
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      detached: true,
      stdio: ['ignore', fd, fd],
    });
    closeSync(fd);
    if (child.pid === undefined) throw new Error(`failed to spawn ${name} (${command})`);
    let done = false;
    const exited = new Promise<number | string>((resolve) => {
      child.once('exit', (code, signal) => {
        done = true;
        this.#live.delete(pid);
        resolve(code ?? signal ?? 'unknown');
      });
      child.once('error', (error) => {
        done = true;
        this.#live.delete(pid);
        resolve(error.message);
      });
    });
    const pid = child.pid;
    const managed: ManagedProcess = { name, pid, child, exited, hasExited: () => done };
    this.#live.set(pid, managed.hasExited);
    return managed;
  }

  /** Adopts a process started elsewhere (e.g. by `tabctl launch`) so teardown kills its group too. */
  adopt(pid: number): void {
    if (!this.#live.has(pid)) this.#live.set(pid, () => !isAlive(pid));
  }

  /** SIGTERM to the group, then SIGKILL after `graceMs`. */
  async kill(proc: ManagedProcess | number, graceMs = 3_000): Promise<void> {
    const pid = typeof proc === 'number' ? proc : proc.pid;
    const hasExited = this.#live.get(pid) ?? (() => !isAlive(pid));
    signalGroup(pid, 'SIGTERM');
    const deadline = Date.now() + graceMs;
    while (Date.now() < deadline && !hasExited()) await sleep(50);
    signalGroup(pid, 'SIGKILL');
    this.#live.delete(pid);
  }

  async killAll(): Promise<void> {
    await Promise.all([...this.#live.keys()].map((pid) => this.kill(pid)));
    process.off('exit', this.#onExit);
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
