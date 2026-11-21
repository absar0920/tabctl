import type { Capability } from '../frames.js';
import type { JsonSchema, ObjectSchema } from '../schema.js';

export type Executor = 'daemon' | 'extension';

/** A CLI-only flag that does not map to a wire param (e.g. `--file` read by the CLI, `--follow`). */
export interface CliFlag {
  /** camelCase name; the CLI exposes it as `--kebab-case`. */
  name: string;
  short?: string;
  type: 'string' | 'boolean';
  repeatable?: boolean;
  description: string;
}

export interface CliSpec {
  /** Canonical command words, e.g. `['tab', 'open']`. */
  path: readonly string[];
  /** Alternative command words, e.g. `[['open']]`. */
  aliases: readonly (readonly string[])[];
  /**
   * Positional arguments, mapped in order to params (or CLI flags). If the last one is an array
   * param it is variadic and collects the remaining positionals.
   */
  positionals: readonly string[];
  /** CLI-only flags. Every param is also available as `--kebab-case`. */
  flags: readonly CliFlag[];
}

/** One entry of the command registry: the single source of truth for a command. */
export interface CommandSpec {
  /** Wire method, e.g. `tab.open`. */
  method: string;
  /** One line, imperative, LLM-friendly. */
  summary: string;
  /** When to use it, gotchas, related commands. */
  description: string;
  params: ObjectSchema;
  /** Shape of the JSON result, in prose. */
  result: string;
  executor: Executor;
  /** Accepts `tab` (defaults to the group's current tab) and only operates on controlled tabs. */
  tabScoped: boolean;
  /** Does not change browser or page state. */
  readOnly: boolean;
  /** Closes, deletes or clears something. */
  destructive: boolean;
  /** Produces a stream of events instead of one result. */
  streaming: boolean;
  /** Exported by `tools`/MCP as an agent tool (false for daemon management and streams). */
  tool: boolean;
  cli: CliSpec;
  /** Complete CLI invocations, starting with `tabctl`. */
  examples: readonly string[];
  /** Browser capabilities needed; without them the command fails with E_UNSUPPORTED. */
  requires?: readonly Capability[];
  /**
   * Evaluates caller-supplied JavaScript in the page. Fails with E_PERMISSION when the user turned off
   * "Allow JavaScript evaluation" in the extension options.
   */
  evaluatesCode?: boolean;
}

/** Commands handled entirely by the CLI binary (no wire method). */
export interface CliCommandSpec {
  path: readonly string[];
  summary: string;
  description: string;
  usage: string;
  flags: readonly CliFlag[];
  examples: readonly string[];
}

export type ParamMap = Readonly<Record<string, JsonSchema>>;
