import { once } from 'node:events';
import { createWriteStream, renameSync, statSync, type WriteStream } from 'node:fs';

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
export type LogFields = Readonly<Record<string, unknown>>;

export const isLogLevel = (value: unknown): value is LogLevel =>
  typeof value === 'string' && (LOG_LEVELS as readonly string[]).includes(value);

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  /** True if messages of this level are written (skip building expensive fields otherwise). */
  enabled(level: LogLevel): boolean;
}

/** Where formatted log lines go. */
export interface LogSink {
  write(line: string): void;
  close(): Promise<void>;
}

/** Rotate the log once it exceeds this size (checked at startup). */
const MAX_LOG_BYTES = 10 * 1024 * 1024;

export class FileLogSink implements LogSink {
  readonly #stream: WriteStream;

  constructor(path: string) {
    try {
      if (statSync(path).size > MAX_LOG_BYTES) renameSync(path, `${path}.1`);
    } catch {
      // No log yet.
    }
    this.#stream = createWriteStream(path, { flags: 'a', mode: 0o600 });
    this.#stream.on('error', () => {
      // Logging must never take the daemon down (disk full, permissions...).
    });
  }

  write(line: string): void {
    this.#stream.write(line);
  }

  async close(): Promise<void> {
    if (this.#stream.closed) return;
    const closed = once(this.#stream, 'close');
    this.#stream.end();
    await closed;
  }
}

export class StderrLogSink implements LogSink {
  write(line: string): void {
    process.stderr.write(line);
  }

  async close(): Promise<void> {}
}

/** Collects lines in memory (tests). */
export class MemoryLogSink implements LogSink {
  readonly lines: string[] = [];

  write(line: string): void {
    this.lines.push(line);
  }

  async close(): Promise<void> {}

  entries(): Record<string, unknown>[] {
    return this.lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  }
}

const errorFields = (value: unknown): unknown =>
  value instanceof Error ? { name: value.name, message: value.message, stack: value.stack } : value;

/** Structured JSON-lines logger: `{"ts":"…","level":"info","msg":"…",…fields}`. */
export class JsonLogger implements Logger, AsyncDisposable {
  readonly #min: number;
  readonly #sinks: readonly LogSink[];

  constructor(level: LogLevel, sinks: readonly LogSink[]) {
    this.#min = RANK[level];
    this.#sinks = sinks;
  }

  enabled(level: LogLevel): boolean {
    return this.#sinks.length > 0 && RANK[level] >= this.#min;
  }

  debug(msg: string, fields?: LogFields): void {
    this.#log('debug', msg, fields);
  }

  info(msg: string, fields?: LogFields): void {
    this.#log('info', msg, fields);
  }

  warn(msg: string, fields?: LogFields): void {
    this.#log('warn', msg, fields);
  }

  error(msg: string, fields?: LogFields): void {
    this.#log('error', msg, fields);
  }

  #log(level: LogLevel, msg: string, fields: LogFields | undefined): void {
    if (!this.enabled(level)) return;
    const entry: Record<string, unknown> = { ts: new Date().toISOString(), level, msg };
    if (fields) for (const key in fields) entry[key] = errorFields(fields[key]);
    let line: string;
    try {
      line = `${JSON.stringify(entry)}\n`;
    } catch {
      line = `${JSON.stringify({ ts: entry.ts, level, msg })}\n`;
    }
    for (const sink of this.#sinks) sink.write(line);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await Promise.all(this.#sinks.map((s) => s.close()));
  }
}
