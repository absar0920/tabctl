import type { TabctlError, WireError } from '@tabctl/protocol';
import type { Io } from '../io.js';
import { formatHuman, rawValue } from './human.js';

export type OutputMode = 'human' | 'json' | 'raw';

export interface OutputOptions {
  mode: OutputMode;
  /** `--json` was given explicitly (documents such as help then print as JSON too). */
  explicitJson: boolean;
  quiet: boolean;
  verbose: boolean;
}

/** What a command produced; the printer renders it for the chosen mode. */
export interface Outcome {
  /** The JSON result (`{"ok":true,"result":…}`). */
  result: unknown;
  /** Wire method, selects the human formatter. */
  method?: string;
  /** Pre-rendered human text (CLI-only commands). */
  human?: string;
  /**
   * A document (help, completion script, a path): printed as-is in every mode except an explicit
   * `--json`, so `$(tabctl extension path)` and `tabctl completion bash > file` work when piped.
   */
  text?: string;
  /** Non-zero to fail after printing (e.g. a batch with failed steps, doctor with failed checks). */
  exitCode?: number;
}

export interface Printer {
  readonly options: OutputOptions;
  print(outcome: Outcome): void;
  error(error: TabctlError): void;
  /** One NDJSON line (streams). */
  ndjson(value: unknown): void;
  /** Diagnostics on stderr, only with --verbose. */
  debug(message: string): void;
  /** Progress/notes on stderr in human mode (never pollutes stdout). */
  note(message: string): void;
}

/** CLI-specific additions to error hints (the protocol defaults stay generic). */
const CLI_HINTS: Partial<Record<string, string>> = {
  E_NO_BROWSER:
    'No browser is connected. On a server: `tabctl launch --headless`. On a desktop: load the unpacked extension from `tabctl extension path` (chrome://extensions, Developer mode) and paste ~/.config/tabctl/token into its options ("Pairing token"). Diagnose with `tabctl doctor`.',
  E_DAEMON_UNAVAILABLE:
    'Start it with `tabctl daemon start` (commands auto-start it unless --no-autostart), then check `tabctl doctor`.',
};

/** Hint for an error, preferring a specific hint from the daemon/extension over the CLI default. */
export function hintFor(error: TabctlError | WireError): string | undefined {
  const cli = CLI_HINTS[error.code];
  if (cli === undefined) return error.hint;
  // Keep a specific hint (e.g. the daemon's "pinned default X is not connected").
  return error.hint &&
    !error.hint.startsWith('No browser is connected') &&
    !error.hint.startsWith('Start the daemon')
    ? error.hint
    : cli;
}

export class StdPrinter implements Printer {
  readonly options: OutputOptions;
  readonly #io: Io;

  constructor(io: Io, options: OutputOptions) {
    this.#io = io;
    this.options = options;
  }

  print(outcome: Outcome): void {
    const { mode, explicitJson, quiet } = this.options;
    if (quiet && (outcome.exitCode ?? 0) === 0) return;
    if (outcome.text !== undefined && !explicitJson) {
      this.#line(outcome.text);
      return;
    }
    if (mode === 'json') {
      this.#line(JSON.stringify({ ok: true, result: outcome.result }));
    } else if (mode === 'raw') {
      this.#line(
        outcome.method === undefined && outcome.human !== undefined
          ? outcome.human
          : rawValue(outcome.result),
      );
    } else {
      this.#line(outcome.human ?? formatHuman(outcome.method, outcome.result, this.#io.columns));
    }
  }

  error(error: TabctlError): void {
    const hint = hintFor(error);
    if (this.options.mode === 'json') {
      const wire: Record<string, unknown> = { code: error.code, message: error.message };
      if (hint !== undefined) wire.hint = hint;
      if (error.data !== undefined) wire.data = error.data;
      this.#line(JSON.stringify({ ok: false, error: wire }));
      return;
    }
    let text = `error: ${error.message} [${error.code}]`;
    if (hint) text += `\nhint: ${hint}`;
    if (this.options.verbose && error.data !== undefined) text += `\ndata: ${JSON.stringify(error.data)}`;
    this.#io.err(`${text}\n`);
  }

  ndjson(value: unknown): void {
    this.#io.out(`${JSON.stringify(value)}\n`);
  }

  debug(message: string): void {
    if (this.options.verbose) this.#io.err(`[tabctl] ${message}\n`);
  }

  note(message: string): void {
    if (this.options.mode === 'human' && !this.options.quiet) this.#io.err(`${message}\n`);
  }

  #line(text: string): void {
    this.#io.out(text.endsWith('\n') ? text : `${text}\n`);
  }
}

/** Output mode from the global flags: `--raw` > `--json` > JSON when stdout is not a TTY > human. */
export function resolveOutput(
  flags: {
    json?: boolean | undefined;
    raw?: boolean | undefined;
    quiet?: boolean | undefined;
    verbose?: boolean | undefined;
  },
  stdoutIsTTY: boolean,
): OutputOptions {
  const explicitJson = flags.json === true;
  const mode: OutputMode = flags.raw ? 'raw' : explicitJson || !stdoutIsTTY ? 'json' : 'human';
  return { mode, explicitJson, quiet: flags.quiet === true, verbose: flags.verbose === true };
}
