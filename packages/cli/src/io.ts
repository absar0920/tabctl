import { homedir } from 'node:os';

/** The process boundary of the CLI: streams, terminal facts, environment. Tests swap in a fake. */
export interface Io {
  readonly stdoutIsTTY: boolean;
  readonly stdinIsTTY: boolean;
  readonly stderrIsTTY: boolean;
  /** Terminal width for wrapping (80 when unknown). */
  readonly columns: number;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly home: string;
  /** Writes to stdout. */
  out(text: string): void;
  /** Writes to stderr. */
  err(text: string): void;
  /** Reads stdin to the end (empty string when stdin is a terminal). */
  readStdin(): Promise<string>;
  /** Resolves once everything written to stdout has been handed to the OS. */
  flush(): Promise<void>;
  /**
   * Resolves when the user interrupts (SIGINT/SIGTERM) or when stdout's reader went away (`EPIPE`, e.g.
   * `tabctl events -f | head -1`). Used by long-running commands (`events -f`, `daemon logs -f`,
   * `launch --detach false`), which then stop and clean up.
   */
  interrupted(): Promise<string>;
}

/** True for the error a write gets once the reading end of a pipe is closed. */
export const isBrokenPipe = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | undefined)?.code === 'EPIPE';

/** {@link Io} over the real process. */
export class ProcessIo implements Io {
  readonly stdoutIsTTY = process.stdout.isTTY === true;
  readonly stdinIsTTY = process.stdin.isTTY === true;
  readonly stderrIsTTY = process.stderr.isTTY === true;
  readonly env = process.env;
  readonly cwd = process.cwd();
  readonly home = homedir();
  #interrupt: Promise<string> | undefined;
  /** Set once stdout's reader went away: output is dropped from then on (like a SIGPIPE'd tool). */
  #broken = false;
  readonly #pipeClosed: Promise<void>;
  #closePipe: () => void = () => undefined;

  constructor() {
    this.#pipeClosed = new Promise((resolve) => {
      this.#closePipe = resolve;
    });
    process.stdout.on('error', (error) => {
      if (!isBrokenPipe(error)) throw error;
      this.#broken = true;
      this.#closePipe();
    });
  }

  get columns(): number {
    return process.stdout.columns || 80;
  }

  out(text: string): void {
    if (this.#broken || process.stdout.destroyed) return;
    process.stdout.write(text);
  }

  err(text: string): void {
    process.stderr.write(text);
  }

  async readStdin(): Promise<string> {
    if (this.stdinIsTTY) return '';
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  }

  /** Never hangs: also resolves when stdout errors or closes before the pending data drained. */
  flush(): Promise<void> {
    if (this.#broken || process.stdout.destroyed || process.stdout.writableLength === 0)
      return Promise.resolve();
    return Promise.race([
      new Promise<void>((resolve) => process.stdout.write('', () => resolve())),
      this.#pipeClosed,
      new Promise<void>((resolve) => process.stdout.once('close', () => resolve())),
    ]);
  }

  interrupted(): Promise<string> {
    this.#interrupt ??= new Promise((resolve) => {
      const on = (signal: string) => {
        process.off('SIGINT', on);
        process.off('SIGTERM', on);
        resolve(signal);
      };
      process.on('SIGINT', on);
      process.on('SIGTERM', on);
      void this.#pipeClosed.then(() => on('EPIPE'));
    });
    return this.#interrupt;
  }
}
