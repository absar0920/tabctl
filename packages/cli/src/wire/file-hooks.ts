import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { TabctlError } from '@tabctl/protocol';
import type { Io } from '../io.js';
import type { Outcome } from '../output/printer.js';
import type { CommandHook, WireContext } from './types.js';

/** Reads `--file <path>` (or `-` for stdin) into a string param (js.run, js.inject, script.save). */
export class CodeFileHook implements CommandHook {
  readonly #io: Io;
  readonly #param: string;

  constructor(io: Io, param = 'code') {
    this.#io = io;
    this.#param = param;
  }

  async prepare(ctx: WireContext): Promise<void> {
    const file = ctx.flags.file;
    if (typeof file !== 'string') return;
    if (ctx.params[this.#param] !== undefined) {
      throw new TabctlError(
        'E_INVALID_PARAMS',
        `Give the ${this.#param} either inline or with --file, not both`,
      );
    }
    ctx.params[this.#param] = await readInput(this.#io, file);
  }
}

/** Reads a file relative to the working directory, or stdin for `-`. */
export async function readInput(io: Io, file: string): Promise<string> {
  if (file === '-') return io.readStdin();
  try {
    return await readFile(resolve(io.cwd, file), 'utf8');
  } catch (error) {
    throw new TabctlError(
      'E_INVALID_PARAMS',
      `Cannot read ${file}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`,
      {
        cause: error,
      },
    );
  }
}

const stamp = (): string => new Date().toISOString().replace(/[:.]/g, '-');

/** Resolves the output path: explicit path (a directory gets the default name inside), else ./<base>-<ts>.<ext>. */
async function outputPath(io: Io, given: string | undefined, base: string, ext: string): Promise<string> {
  const name = `${base}-${stamp()}.${ext}`;
  if (given === undefined) return resolve(io.cwd, name);
  const path = resolve(io.cwd, given);
  const isDir = await stat(path).then(
    (s) => s.isDirectory(),
    () => given.endsWith('/'),
  );
  return isDir ? join(path, name) : path;
}

async function write(path: string, data: Buffer | string): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  } catch (error) {
    throw new TabctlError(
      'E_PERMISSION',
      `Cannot write ${path}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`,
      {
        cause: error,
      },
    );
  }
}

export interface BinaryCaptureOptions {
  /** File name prefix of the default path. */
  base: string;
  /** Extension; for screenshots it follows `params.format`. */
  ext: (params: Record<string, unknown>) => string;
  /** Result fields kept next to `path` and `bytes`. */
  keep: readonly string[];
}

/**
 * capture.screenshot / pdf / snapshot: the extension returns base64 `data`; the CLI writes it to a
 * file and returns `{path, bytes, …}` (or keeps the base64 with `--base64`).
 */
export class BinaryCaptureHook implements CommandHook {
  readonly #io: Io;
  readonly #options: BinaryCaptureOptions;

  constructor(io: Io, options: BinaryCaptureOptions) {
    this.#io = io;
    this.#options = options;
  }

  async finish(result: unknown, ctx: WireContext): Promise<Outcome> {
    const method = ctx.command.method;
    const r = (result ?? {}) as Record<string, unknown>;
    if (ctx.flags.base64 === true || typeof r.data !== 'string') return { result, method };
    const data = Buffer.from(r.data, 'base64');
    const given = typeof ctx.flags.path === 'string' ? ctx.flags.path : undefined;
    const path = await outputPath(this.#io, given, this.#options.base, this.#options.ext(ctx.params));
    await write(path, data);
    const out: Record<string, unknown> = { path, bytes: data.length };
    for (const key of this.#options.keep) if (r[key] !== undefined) out[key] = r[key];
    return { result: out, method };
  }
}

/** network.har: writes the HAR JSON to a file and returns `{path, entries}`. */
export class HarFileHook implements CommandHook {
  readonly #io: Io;

  constructor(io: Io) {
    this.#io = io;
  }

  async finish(result: unknown, ctx: WireContext): Promise<Outcome> {
    const r = (result ?? {}) as Record<string, unknown>;
    const method = ctx.command.method;
    if (r.har === undefined) return { result, method };
    const given = typeof ctx.flags.path === 'string' ? ctx.flags.path : undefined;
    const path = await outputPath(this.#io, given, 'network', 'har');
    await write(path, `${JSON.stringify(r.har, null, 2)}\n`);
    return { result: { path, entries: r.entries }, method };
  }
}

export const screenshotExt = (params: Record<string, unknown>): string =>
  params.format === 'jpeg' ? 'jpg' : typeof params.format === 'string' ? params.format : 'png';
