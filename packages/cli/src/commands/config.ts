import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_HOST, DEFAULT_PORT, TabctlError } from '@tabctl/protocol';
import type { CliInvocation } from '../argv/parser.js';
import { smartValue } from '../argv/parser.js';
import { closest } from '../argv/suggest.js';
import type { Outcome } from '../output/printer.js';
import { type CliCommandHandler, positionals } from './types.js';

/** Reads and writes `config.json` (shared with the daemon). */
export interface ConfigFile {
  readonly path: string;
  read(): Record<string, unknown>;
  write(values: Record<string, unknown>): void;
}

export class JsonConfigFile implements ConfigFile {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  read(): Record<string, unknown> {
    let text: string;
    try {
      text = readFileSync(this.path, 'utf8');
    } catch {
      return {};
    }
    try {
      const value: unknown = JSON.parse(text);
      if (typeof value === 'object' && value !== null && !Array.isArray(value))
        return value as Record<string, unknown>;
    } catch {
      // Reported below.
    }
    throw new TabctlError('E_INTERNAL', `${this.path} is not a JSON object`, {
      hint: 'Fix or delete the file.',
    });
  }

  write(values: Record<string, unknown>): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(values, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}

interface KeySpec {
  description: string;
  default?: unknown;
  /** Returns the value to store or throws. */
  parse(value: unknown): unknown;
}

const LOG_LEVELS = ['debug', 'info', 'warn', 'error', 'silent'];

const bad = (key: string, message: string) =>
  new TabctlError('E_INVALID_PARAMS', `config ${key}: ${message}`);

/** Keys of config.json (SPEC §2 Files). */
export const CONFIG_KEYS: Readonly<Record<string, KeySpec>> = {
  host: {
    description:
      'Interface the daemon binds (non-loopback needs insecureRemote and forces requireExtensionToken).',
    default: DEFAULT_HOST,
    parse: (v) => {
      if (typeof v !== 'string' || v.trim() === '') throw bad('host', 'expected a host name or IP');
      return v.trim();
    },
  },
  port: {
    description: 'Daemon port.',
    default: DEFAULT_PORT,
    parse: (v) => {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 65_535)
        throw bad('port', 'expected 1-65535');
      return v;
    },
  },
  logLevel: {
    description: 'Daemon log level.',
    default: 'info',
    parse: (v) => {
      if (typeof v !== 'string' || !LOG_LEVELS.includes(v))
        throw bad('logLevel', `expected ${LOG_LEVELS.join('|')}`);
      return v;
    },
  },
  requireExtensionToken: {
    description:
      'Extensions must prove they know the pairing token (default true; false only takes effect on loopback).',
    default: true,
    parse: (v) => {
      if (typeof v !== 'boolean') throw bad('requireExtensionToken', 'expected true or false');
      return v;
    },
  },
  insecureRemote: {
    description:
      'Allow a non-loopback host although traffic is unencrypted (default false; prefer an SSH tunnel or a TLS proxy).',
    default: false,
    parse: (v) => {
      if (typeof v !== 'boolean') throw bad('insecureRemote', 'expected true or false');
      return v;
    },
  },
  defaultInstance: {
    description: 'Pinned default browser (same as `tabctl browser use`).',
    parse: (v) => {
      if (typeof v !== 'string' && typeof v !== 'number') throw bad('defaultInstance', 'expected a selector');
      return String(v);
    },
  },
};

const RESTART_KEYS = new Set([
  'host',
  'port',
  'logLevel',
  'requireExtensionToken',
  'insecureRemote',
  'defaultInstance',
]);

function keySpec(key: string): KeySpec {
  const spec = CONFIG_KEYS[key];
  if (spec) return spec;
  const suggestion = closest(key, Object.keys(CONFIG_KEYS));
  throw new TabctlError('E_INVALID_PARAMS', `Unknown config key "${key}"`, {
    hint: suggestion ? `Did you mean "${suggestion}"?` : `Keys: ${Object.keys(CONFIG_KEYS).join(', ')}.`,
  });
}

const show = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v));

export class ConfigGetCommand implements CliCommandHandler {
  readonly path = 'config get';
  readonly #file: ConfigFile;

  constructor(file: ConfigFile) {
    this.#file = file;
  }

  async run(invocation: CliInvocation): Promise<Outcome> {
    const [key] = positionals(invocation, 0, 1);
    const stored = this.#file.read();
    if (key !== undefined) {
      const spec = keySpec(key);
      const value = stored[key] ?? spec.default ?? null;
      return { result: { key, value, default: stored[key] === undefined }, human: show(value) };
    }
    const lines = [`# ${this.#file.path}`];
    const effective: Record<string, unknown> = {};
    for (const [name, spec] of Object.entries(CONFIG_KEYS)) {
      const isSet = stored[name] !== undefined;
      const value = isSet ? stored[name] : spec.default;
      if (value !== undefined) effective[name] = value;
      lines.push(
        `${name} = ${value === undefined ? '(unset)' : show(value)}${isSet ? '' : value === undefined ? '' : '  (default)'}`,
      );
    }
    return { result: { path: this.#file.path, config: stored, effective }, human: lines.join('\n') };
  }
}

export class ConfigSetCommand implements CliCommandHandler {
  readonly path = 'config set';
  readonly #file: ConfigFile;

  constructor(file: ConfigFile) {
    this.#file = file;
  }

  async run(invocation: CliInvocation): Promise<Outcome> {
    const [key, raw] = positionals(invocation, 2, 2) as [string, string];
    const value = keySpec(key).parse(smartValue(raw));
    const stored = this.#file.read();
    stored[key] = value;
    this.#file.write(stored);
    const note = RESTART_KEYS.has(key) ? ' (restart the daemon to apply: tabctl daemon stop)' : '';
    return { result: { key, value, path: this.#file.path }, human: `${key} = ${show(value)}${note}` };
  }
}

export class ConfigUnsetCommand implements CliCommandHandler {
  readonly path = 'config unset';
  readonly #file: ConfigFile;

  constructor(file: ConfigFile) {
    this.#file = file;
  }

  async run(invocation: CliInvocation): Promise<Outcome> {
    const [key] = positionals(invocation, 1, 1) as [string];
    keySpec(key);
    const stored = this.#file.read();
    const removed = key in stored;
    delete stored[key];
    if (removed) this.#file.write(stored);
    return {
      result: { key, removed, path: this.#file.path },
      human: removed ? `${key} unset` : `${key} was not set`,
    };
  }
}
