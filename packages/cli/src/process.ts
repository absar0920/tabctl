import { closeSync, openSync } from 'node:fs';

export interface SpawnOptions {
  env?: Readonly<Record<string, string | undefined>>;
  /** New process group that outlives the CLI. */
  detached?: boolean;
  /** `inherit` (share the terminal), `ignore`, or append stdout+stderr to a log file. */
  stdio: 'inherit' | 'ignore' | { logFile: string };
}

/** A started child process. */
export interface ChildHandle {
  readonly pid: number | undefined;
  /** Resolves with the exit code (null when killed by a signal); rejects when it could not start. */
  readonly exited: Promise<number | null>;
  /** True once the process has exited. */
  readonly hasExited: boolean;
  kill(signal?: NodeJS.Signals): void;
  /** Lets the CLI exit while the child keeps running. */
  unref(): void;
}

/** Starts processes (browsers, web-ext, the foreground daemon). Tests inject a fake. */
export interface ProcessRunner {
  spawn(command: string, args: readonly string[], options: SpawnOptions): ChildHandle;
}

export class NodeProcessRunner implements ProcessRunner {
  spawn(command: string, args: readonly string[], options: SpawnOptions): ChildHandle {
    let fd: number | undefined;
    let stdio: 'inherit' | 'ignore' | ['ignore', number, number];
    if (typeof options.stdio === 'object') {
      fd = openSync(options.stdio.logFile, 'a', 0o600);
      stdio = ['ignore', fd, fd];
    } else stdio = options.stdio;
    // Loaded on first use: child_process (and net) cost ~5 ms of start-up for every command otherwise.
    const { spawn } = process.getBuiltinModule('node:child_process');
    const child = spawn(command, [...args], {
      env: (options.env ?? process.env) as NodeJS.ProcessEnv,
      detached: options.detached === true,
      stdio,
      windowsHide: true,
    });
    if (fd !== undefined) closeSync(fd);
    let hasExited = false;
    const exited = new Promise<number | null>((resolve, reject) => {
      child.once('exit', (code) => {
        hasExited = true;
        resolve(code);
      });
      child.once('error', (error) => {
        hasExited = true;
        reject(error);
      });
    });
    // Callers that never await `exited` must not crash on a spawn error.
    exited.catch(() => {});
    return {
      get pid() {
        return child.pid;
      },
      exited,
      get hasExited() {
        return hasExited;
      },
      kill: (signal) => {
        // A detached child leads its own process group: signal all of it, so a launcher's browser
        // (web-ext -> firefox) goes too, even after the launcher itself has exited.
        if (options.detached === true && child.pid !== undefined && process.platform !== 'win32') {
          try {
            process.kill(-child.pid, signal);
            return;
          } catch {
            /* group gone: fall through */
          }
        }
        if (!hasExited) child.kill(signal);
      },
      unref: () => child.unref(),
    };
  }
}
