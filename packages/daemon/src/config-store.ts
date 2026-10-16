import { readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { LogLevel } from './logger.js';

/** Persisted daemon settings (`config.json` in the config directory). Unknown keys are preserved. */
export interface DaemonConfig {
  host?: string;
  port?: number;
  logLevel?: LogLevel;
  requireExtensionToken?: boolean;
  /** Allow an unencrypted non-loopback bind (SPEC §3). */
  insecureRemote?: boolean;
  /** Selector pinned with `browser.use` (instance id, label or browser name). */
  defaultInstance?: string;
  [key: string]: unknown;
}

export interface ConfigStore {
  get(): Readonly<DaemonConfig>;
  /** Merges `patch` (keys set to `undefined` are removed) and persists atomically. */
  update(patch: Partial<DaemonConfig>): Promise<Readonly<DaemonConfig>>;
}

/** Reads config.json; a missing or malformed file yields `{}` (the daemon must still start). */
export function readConfigFile(path: string): DaemonConfig {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as DaemonConfig)
      : {};
  } catch {
    return {};
  }
}

export class FileConfigStore implements ConfigStore {
  readonly #path: string;
  #config: DaemonConfig;
  #writes: Promise<unknown> = Promise.resolve();

  constructor(path: string, initial: DaemonConfig = readConfigFile(path)) {
    this.#path = path;
    this.#config = initial;
  }

  get(): Readonly<DaemonConfig> {
    return this.#config;
  }

  update(patch: Partial<DaemonConfig>): Promise<Readonly<DaemonConfig>> {
    // The file is the source of truth: keep edits made by `tabctl config set` since startup.
    const next: DaemonConfig = readConfigFile(this.#path);
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete next[key];
      else next[key] = value;
    }
    this.#config = next;
    const text = `${JSON.stringify(next, null, 2)}\n`;
    // Serialize writes so the file always ends with the latest state.
    const write = this.#writes.then(() => this.#write(text));
    this.#writes = write.catch(() => undefined);
    return write.then(() => next);
  }

  async #write(text: string): Promise<void> {
    await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
    const tmp = `${this.#path}.${process.pid}.tmp`;
    await writeFile(tmp, text, { mode: 0o600 });
    await rename(tmp, this.#path);
  }
}

/** In-memory store (tests, or when persistence is not wanted). */
export class MemoryConfigStore implements ConfigStore {
  #config: DaemonConfig;

  constructor(initial: DaemonConfig = {}) {
    this.#config = { ...initial };
  }

  get(): Readonly<DaemonConfig> {
    return this.#config;
  }

  async update(patch: Partial<DaemonConfig>): Promise<Readonly<DaemonConfig>> {
    const next: DaemonConfig = { ...this.#config };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete next[key];
      else next[key] = value;
    }
    this.#config = next;
    return next;
  }
}
