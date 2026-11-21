import {
  type CliCommandSpec,
  type CliFlag,
  type CommandSpec,
  cliChildren,
  GLOBAL_FLAGS,
  getCommand,
  type JsonSchema,
  kebab,
  methodFromToolName,
  positionalSlots,
  resolveCli,
  TabctlError,
  usageOf,
} from '@tabctl/protocol';
import { closest } from './suggest.js';

/** Global flags (SPEC §8), as parsed. Value flags are kept as strings; the app interprets them. */
export interface GlobalOptions {
  browser?: string;
  group?: string;
  tab?: string;
  timeout?: string;
  daemonUrl?: string;
  token?: string;
  params?: string;
  json?: boolean;
  raw?: boolean;
  quiet?: boolean;
  noAutostart?: boolean;
  verbose?: boolean;
  help?: boolean;
  version?: boolean;
}

/** CLI-only flag values: string, boolean, or string[] for repeatable flags. */
export type FlagValues = Record<string, string | boolean | string[]>;

export interface WireInvocation {
  kind: 'wire';
  command: CommandSpec;
  /** Params from positionals, `--kebab` flags and `--params` (not validated yet). */
  params: Record<string, unknown>;
  /** CLI-only flags of the command (`--file`, `--path`, `--base64`, `--follow`, `-e`). */
  flags: FlagValues;
  globals: GlobalOptions;
}

export interface CliInvocation {
  kind: 'cli';
  command: CliCommandSpec;
  positionals: string[];
  flags: FlagValues;
  globals: GlobalOptions;
}

/** `tabctl` alone, or a namespace without a command (`tabctl tab`): both show help. */
export interface HelpInvocation {
  kind: 'help';
  words: string[];
  globals: GlobalOptions;
}

export type Invocation = WireInvocation | CliInvocation | HelpInvocation;

type FlagKind = 'param' | 'cli' | 'global';

interface FlagDef {
  name: string;
  kind: FlagKind;
  boolean: boolean;
  repeatable: boolean;
  schema?: JsonSchema;
}

interface FlagTable {
  long: Map<string, FlagDef>;
  short: Map<string, FlagDef>;
}

const invalid = (message: string, hint?: string): TabctlError =>
  new TabctlError('E_INVALID_PARAMS', message, { hint });

const typesOf = (schema: JsonSchema | undefined): readonly string[] =>
  schema?.type === undefined ? [] : typeof schema.type === 'string' ? [schema.type] : schema.type;

const cliFlagDef = (f: CliFlag, kind: FlagKind): FlagDef => ({
  name: f.name,
  kind,
  boolean: f.type === 'boolean',
  repeatable: f.repeatable === true,
});

/**
 * Builds the flag lookup for one command. Precedence on name clashes: command params, then the
 * command's CLI-only flags, then global flags (so `--tab` is the `tab` param of tab-scoped commands
 * and `launch --browser` is launch's own flag).
 */
function buildTable(params: Readonly<Record<string, JsonSchema>>, cliFlags: readonly CliFlag[]): FlagTable {
  const long = new Map<string, FlagDef>();
  const short = new Map<string, FlagDef>();
  for (const [name, schema] of Object.entries(params)) {
    const types = typesOf(schema);
    long.set(kebab(name), {
      name,
      kind: 'param',
      boolean: types.length === 1 && types[0] === 'boolean',
      repeatable: types.includes('array'),
      schema,
    });
  }
  const addFlags = (flags: readonly CliFlag[], kind: FlagKind) => {
    for (const f of flags) {
      const key = kebab(f.name);
      if (!long.has(key)) long.set(key, cliFlagDef(f, kind));
      const effective = long.get(key) as FlagDef;
      if (f.short && !short.has(f.short)) short.set(f.short, effective);
    }
  };
  addFlags(cliFlags, 'cli');
  addFlags(GLOBAL_FLAGS, 'global');
  return { long, short };
}

const GLOBAL_TABLE = buildTable({}, []);

/** A token that is a value, not a flag: `-`, negative numbers. */
const isFlagToken = (token: string): boolean =>
  token.length > 1 && token.startsWith('-') && !/^-\.?\d/.test(token);

interface ParsedFlags {
  values: Map<FlagDef, string[] | boolean>;
  positionals: string[];
}

function unknownFlag(flag: string, table: FlagTable, where: string): TabctlError {
  const name = flag.replace(/^-+/, '').replace(/=.*$/, '');
  const suggestion = closest(name, table.long.keys());
  return invalid(
    `Unknown flag ${flag}${where ? ` for ${where}` : ''}`,
    suggestion ? `Did you mean --${suggestion}?` : `See \`tabctl help${where ? ` ${where}` : ''}\`.`,
  );
}

/**
 * Parses flags and positionals of `tokens[start..]`. With `stopAtPositional`, stops at the first
 * positional and reports where (used for global flags before the command words).
 */
function parseFlags(
  tokens: readonly string[],
  start: number,
  table: FlagTable,
  where: string,
  stopAtPositional: boolean,
  into: ParsedFlags = { values: new Map(), positionals: [] },
): { parsed: ParsedFlags; next: number } {
  const { values, positionals } = into;
  const setBool = (def: FlagDef, value: boolean) => values.set(def, value);
  const addValue = (def: FlagDef, value: string) => {
    const prev = values.get(def);
    if (def.repeatable && Array.isArray(prev)) prev.push(value);
    else values.set(def, [value]);
  };
  let i = start;
  for (; i < tokens.length; i++) {
    const token = tokens[i] as string;
    if (token === '--') {
      if (stopAtPositional) return { parsed: into, next: i + 1 };
      positionals.push(...tokens.slice(i + 1));
      i = tokens.length;
      break;
    }
    if (!isFlagToken(token)) {
      if (stopAtPositional) break;
      positionals.push(token);
      continue;
    }
    let def: FlagDef | undefined;
    let inline: string | undefined;
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
      inline = eq === -1 ? undefined : token.slice(eq + 1);
      def = table.long.get(name);
      if (!def && name.startsWith('no-') && inline === undefined) {
        const negated = table.long.get(name.slice(3));
        if (negated?.boolean) {
          setBool(negated, false);
          continue;
        }
      }
      if (!def) throw unknownFlag(token, table, where);
    } else {
      const letters = token.slice(1);
      if (letters.length > 1) {
        // A cluster of boolean short flags (-qv).
        const defs = [...letters].map((l) => table.short.get(l));
        if (defs.every((d) => d?.boolean)) {
          for (const d of defs) setBool(d as FlagDef, true);
          continue;
        }
        throw unknownFlag(token, table, where);
      }
      def = table.short.get(letters);
      if (!def) throw unknownFlag(token, table, where);
    }
    if (def.boolean) {
      const explicit =
        inline ?? (tokens[i + 1] === 'true' || tokens[i + 1] === 'false' ? tokens[++i] : undefined);
      if (explicit !== undefined && explicit !== 'true' && explicit !== 'false') {
        throw invalid(`Flag --${kebab(def.name)} takes true or false, got "${explicit}"`);
      }
      setBool(def, explicit !== 'false');
      continue;
    }
    let value = inline;
    if (value === undefined) {
      if (i + 1 >= tokens.length) throw invalid(`Flag ${token} needs a value`);
      value = tokens[++i] as string;
    }
    addValue(def, value);
  }
  return { parsed: into, next: i };
}

/**
 * Parses a JSON value when the text is valid JSON, else returns the text (for untyped params). A bare
 * number that would lose precision (unsafe integer, overflow to Infinity) stays a string.
 */
export function smartValue(text: string): unknown {
  const t = text.trim();
  if (t === '') return text;
  const c = t[0] as string;
  if (
    c === '{' ||
    c === '[' ||
    c === '"' ||
    c === '-' ||
    (c >= '0' && c <= '9') ||
    t === 'true' ||
    t === 'false' ||
    t === 'null'
  ) {
    let value: unknown;
    try {
      value = JSON.parse(t);
    } catch {
      return text;
    }
    // A number JSON cannot carry exactly (ids longer than 2^53, 1e999) stays the text it was.
    if (
      typeof value === 'number' &&
      (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
    ) {
      return text;
    }
    return value;
  }
  return text;
}

/**
 * Converts one CLI string to a param value. Strings stay strings (numbers/booleans are coerced by
 * the validator later), objects must be JSON, untyped values are parsed as JSON when possible.
 */
export function convertValue(schema: JsonSchema | undefined, raw: string, label: string): unknown {
  const types = typesOf(schema);
  if (types.length === 0) return smartValue(raw);
  if (types.includes('object') && !types.includes('string')) {
    try {
      return JSON.parse(raw);
    } catch {
      throw invalid(`${label} expects a JSON object, got ${JSON.stringify(raw)}`);
    }
  }
  return raw;
}

/** Converts the values of an array param; a JSON array literal is spread. */
function convertArray(schema: JsonSchema | undefined, raws: readonly string[], label: string): unknown[] {
  const out: unknown[] = [];
  for (const raw of raws) {
    if (raw.trimStart().startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          out.push(...parsed);
          continue;
        }
      } catch {
        // Not JSON (e.g. a CSS attribute selector): a plain value.
      }
    }
    out.push(convertValue(schema?.items, raw, label));
  }
  return out;
}

function collectGlobals(values: Map<FlagDef, string[] | boolean>): GlobalOptions {
  const globals: Record<string, string | boolean> = {};
  for (const [def, value] of values) {
    if (def.kind !== 'global') continue;
    globals[def.name] = Array.isArray(value) ? (value[value.length - 1] as string) : value;
  }
  return globals as GlobalOptions;
}

function collectCliFlags(values: Map<FlagDef, string[] | boolean>): FlagValues {
  const flags: FlagValues = {};
  for (const [def, value] of values) {
    if (def.kind !== 'cli') continue;
    flags[def.name] = Array.isArray(value) && !def.repeatable ? (value[value.length - 1] as string) : value;
  }
  return flags;
}

function parseParamsJson(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw invalid(`--params is not valid JSON: ${(error as Error).message}`);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalid('--params must be a JSON object');
  }
  return value as Record<string, unknown>;
}

function buildWire(command: CommandSpec, parsed: ParsedFlags, globals: GlobalOptions): WireInvocation {
  const where = command.cli.path.join(' ');
  const props = command.params.properties;
  const flags = collectCliFlags(parsed.values);
  const explicit: Record<string, unknown> = {};
  for (const [def, value] of parsed.values) {
    if (def.kind !== 'param') continue;
    const label = `--${kebab(def.name)}`;
    if (typeof value === 'boolean') explicit[def.name] = value;
    else if (def.repeatable) explicit[def.name] = convertArray(def.schema, value, label);
    else explicit[def.name] = convertValue(def.schema, value[value.length - 1] as string, label);
  }

  const { positionals } = parsed;
  const given = new Set([...Object.keys(explicit), ...Object.keys(flags)]);
  const slots = positionalSlots(command, positionals.length, given);
  const last = slots[slots.length - 1];
  const variadic = last !== undefined && typesOf(props[last]).includes('array');
  if (positionals.length > slots.length && !variadic) {
    const extra = positionals[slots.length] as string;
    throw invalid(
      `Unexpected argument "${extra}" for ${where}`,
      `Usage: ${usageOf(command)}. Quote values that contain spaces.`,
    );
  }
  positionals.forEach((value, i) => {
    const slot = slots[Math.min(i, slots.length - 1)] as string;
    const schema = props[slot];
    if (!schema) {
      // A positional naming a CLI-only flag (e.g. `screenshot out.png` -> --path).
      if (flags[slot] === undefined) flags[slot] = value;
      return;
    }
    if (typesOf(schema).includes('array')) {
      const prev = (explicit[slot] as unknown[] | undefined) ?? [];
      explicit[slot] = [...prev, ...convertArray(schema, [value], kebab(slot))];
    } else if (explicit[slot] === undefined) {
      explicit[slot] = convertValue(schema, value, kebab(slot));
    } else {
      throw invalid(`${kebab(slot)} given twice (as argument and as --${kebab(slot)})`);
    }
  });

  if (globals.tab !== undefined) {
    // `--tab` given before the command words is parsed as a global flag.
    if (!props.tab) throw invalid(`${where} does not take --tab`, `See \`tabctl help ${where}\`.`);
    explicit.tab ??= globals.tab;
  }
  const params =
    globals.params === undefined ? explicit : { ...parseParamsJson(globals.params), ...explicit };
  return { kind: 'wire', command, params, flags, globals };
}

/** Resolves command words, also accepting wire method names (`tab.open`) and tool names (`tab_open`). */
function resolveWords(words: readonly string[]): ReturnType<typeof resolveCli> {
  const hit = resolveCli(words);
  if (hit) return hit;
  const first = words[0];
  if (first === undefined) return undefined;
  const method = getCommand(first) ? first : methodFromToolName(first);
  const command = method === undefined ? undefined : getCommand(method);
  return command ? { kind: 'wire', command, consumed: 1 } : undefined;
}

function unknownCommand(words: readonly string[]): TabctlError {
  // Longest valid prefix, to suggest a sibling.
  let depth = 0;
  while (depth < words.length && cliChildren(words.slice(0, depth + 1)).length > 0) depth++;
  const prefix = words.slice(0, depth);
  const wrong = words[depth] ?? '';
  const suggestion = closest(wrong, cliChildren(prefix));
  const shown = words.slice(0, depth + 1).join(' ');
  return new TabctlError('E_UNKNOWN_METHOD', `Unknown command "${shown}"`, {
    hint: suggestion
      ? `Did you mean \`tabctl ${[...prefix, suggestion].join(' ')}\`?`
      : `Run \`tabctl help${prefix.length > 0 ? ` ${prefix.join(' ')}` : ''}\` to list commands.`,
  });
}

/**
 * Parses a full `tabctl` argument vector (without the node/script prefix).
 * Shape: `[global flags] <command words> [positionals and flags in any order]`.
 */
export function parseArgv(argv: readonly string[]): Invocation {
  const lead = parseFlags(argv, 0, GLOBAL_TABLE, '', true);
  let i = lead.next;
  const words: string[] = [];
  while (i + words.length < argv.length && !isFlagToken(argv[i + words.length] as string)) {
    words.push(argv[i + words.length] as string);
  }
  const leadGlobals = collectGlobals(lead.parsed.values);
  if (words.length === 0) {
    // Flags only: `tabctl --version`, `tabctl --help`. Anything after `--` is not a command.
    return { kind: 'help', words: [], globals: leadGlobals };
  }
  const hit = resolveWords(words);
  if (!hit) {
    if (cliChildren(words).length > 0) {
      const rest = parseFlags(argv, i + words.length, GLOBAL_TABLE, words.join(' '), false);
      return { kind: 'help', words, globals: { ...leadGlobals, ...collectGlobals(rest.parsed.values) } };
    }
    throw unknownCommand(words);
  }
  i += hit.consumed;
  if (hit.kind === 'wire') {
    const table = buildTable(hit.command.params.properties, hit.command.cli.flags);
    const rest = parseFlags(argv, i, table, hit.command.cli.path.join(' '), false);
    const globals = { ...leadGlobals, ...collectGlobals(rest.parsed.values) };
    return buildWire(hit.command, rest.parsed, globals);
  }
  const table = buildTable({}, hit.command.flags);
  const rest = parseFlags(argv, i, table, hit.command.path.join(' '), false);
  return {
    kind: 'cli',
    command: hit.command,
    positionals: rest.parsed.positionals,
    flags: collectCliFlags(rest.parsed.values),
    globals: { ...leadGlobals, ...collectGlobals(rest.parsed.values) },
  };
}

/** Cheap pre-scan for output flags, used to format errors thrown before parsing completes. */
export function scanOutputFlags(argv: readonly string[]): { json: boolean; raw: boolean; quiet: boolean } {
  let json = false;
  let raw = false;
  let quiet = false;
  for (const a of argv) {
    if (a === '--') break;
    if (a === '--json' || a === '--json=true') json = true;
    else if (a === '--raw' || a === '--raw=true') raw = true;
    else if (a === '--quiet' || a === '-q') quiet = true;
  }
  return { json, raw, quiet };
}
