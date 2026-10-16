import { spawn } from 'node:child_process';
import type { ErrorCode } from '@tabctl/protocol';
import { CLI_BIN } from './paths.js';

export interface CliError {
  code: ErrorCode;
  message: string;
  hint?: string;
  data?: unknown;
}

export interface CliRun {
  exitCode: number;
  stdout: string;
  stderr: string;
  /** Parsed `--json` envelope; undefined when stdout is not one JSON document. */
  envelope?: { ok: true; result: unknown } | { ok: false; error: CliError };
  durationMs: number;
}

export interface CliOptions {
  stdin?: string;
  env?: NodeJS.ProcessEnv;
  /** Do not add `--json` (e.g. to test `--raw` or plain documents). */
  noJson?: boolean;
  /** Kill the CLI after this long (ms). */
  killAfterMs?: number;
}

export class CliFailure extends Error {
  constructor(
    readonly args: readonly string[],
    readonly run: CliRun,
  ) {
    const detail =
      run.envelope && !run.envelope.ok
        ? `${run.envelope.error.code}: ${run.envelope.error.message}`
        : `exit ${run.exitCode}: ${run.stdout.slice(0, 500)} ${run.stderr.slice(0, 500)}`;
    super(`tabctl ${args.join(' ')} failed — ${detail}`);
  }
}

/**
 * Runs the bundled `tabctl` binary as a subprocess against one test environment (its own config
 * dir, daemon and browsers). Inherited `TABCTL_*` variables are dropped so a developer's setup can
 * never leak in.
 */
export class Cli {
  readonly #env: NodeJS.ProcessEnv;

  constructor(env: Record<string, string>) {
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TABCTL_')));
    this.#env = { ...base, ...env, NO_COLOR: '1' };
  }

  /** Runs `tabctl <args> --json` and parses the envelope; never throws on a failed command. */
  run(args: readonly string[], options: CliOptions = {}): Promise<CliRun> {
    const argv = options.noJson ? [...args] : [...args, '--json'];
    const started = performance.now();
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI_BIN, ...argv], {
        env: { ...this.#env, ...options.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout.on('data', (c: Buffer) => out.push(c));
      child.stderr.on('data', (c: Buffer) => err.push(c));
      const timer = options.killAfterMs
        ? setTimeout(() => child.kill('SIGKILL'), options.killAfterMs)
        : undefined;
      child.on('error', reject);
      child.on('close', (code, signal) => {
        if (timer) clearTimeout(timer);
        const stdout = Buffer.concat(out).toString('utf8');
        const run: CliRun = {
          exitCode: code ?? (signal ? 128 : 1),
          stdout,
          stderr: Buffer.concat(err).toString('utf8'),
          durationMs: performance.now() - started,
        };
        try {
          run.envelope = JSON.parse(stdout) as CliRun['envelope'];
        } catch {
          /* not JSON */
        }
        resolve(run);
      });
      child.stdin.end(options.stdin ?? '');
    });
  }

  /** Runs a command that must succeed (exit 0, `ok: true`) and returns its result. */
  async ok<T = Record<string, unknown>>(args: readonly string[], options?: CliOptions): Promise<T> {
    const run = await this.run(args, options);
    if (run.exitCode !== 0 || !run.envelope?.ok) throw new CliFailure(args, run);
    return run.envelope.result as T;
  }

  /** Runs a command that must fail; returns the error and exit code. */
  async fail(args: readonly string[], options?: CliOptions): Promise<CliError & { exitCode: number }> {
    const run = await this.run(args, options);
    if (run.exitCode === 0 || !run.envelope || run.envelope.ok) {
      throw new Error(`expected tabctl ${args.join(' ')} to fail, got exit ${run.exitCode}: ${run.stdout}`);
    }
    return { ...run.envelope.error, exitCode: run.exitCode };
  }
}
