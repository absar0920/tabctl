import { describe, expect, it } from 'vitest';
import {
  CLI_COMMANDS,
  COMMANDS,
  type CommandSpec,
  cliChildren,
  GLOBAL_FLAGS,
  getCommand,
  type JsonSchema,
  kebab,
  namespaceOf,
  positionalSlots,
  resolveCli,
  toolName,
  validate,
} from '../src/index.js';

/** Every method named in SPEC §7. The registry may add more, never fewer. */
const SPEC_METHODS = `
daemon.status daemon.stop browser.list browser.use events.subscribe
group.create group.list group.adopt group.adoptByTitle group.release group.close group.update
tab.list tab.open tab.close tab.select tab.activate tab.navigate tab.back tab.forward tab.reload
tab.info tab.duplicate tab.wait tab.pin tab.mute tab.zoom
page.map page.text page.html page.markdown page.links page.forms page.find page.query page.info page.accessibility
el.click el.dblclick el.hover el.type el.fill el.clear el.select el.check el.uncheck el.focus el.scrollIntoView
el.upload el.drag el.info input.press input.scroll input.mouse
wait.selector wait.text wait.url wait.idle wait.function wait.time
js.eval js.run script.save script.list script.get script.delete script.exec js.inject
capture.screenshot capture.pdf capture.snapshot
console.start console.read network.start network.read network.har network.block network.unblock
cookies.get cookies.set cookies.clear storage.get storage.set storage.clear
emulate.viewport emulate.userAgent emulate.device emulate.media emulate.geolocation emulate.offline emulate.reset
dialog.policy dialog.list download.url download.list batch schema tools
`
  .trim()
  .split(/\s+/);

const DAEMON_METHODS = new Set([
  'daemon.status',
  'daemon.stop',
  'browser.list',
  'browser.use',
  'events.subscribe',
  'wait.time',
  'script.save',
  'script.list',
  'script.get',
  'script.delete',
  'script.exec',
  'batch',
  'schema',
  'tools',
]);

/** Walks a schema and yields every sub-schema with its path. */
function* walk(schema: JsonSchema, path: string): Generator<[string, JsonSchema]> {
  yield [path, schema];
  for (const [k, v] of Object.entries(schema.properties ?? {})) yield* walk(v, `${path}.${k}`);
  if (schema.items) yield* walk(schema.items, `${path}[]`);
}

/** Minimal shell-like tokenizer for examples: quotes, backslash escapes; stops at a redirection. */
function shellSplit(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inToken = false;
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (quote) {
      if (ch === quote) quote = undefined;
      else if (ch === '\\' && quote === '"' && i + 1 < line.length) cur += line[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
    } else if (ch === '\\' && i + 1 < line.length) {
      cur += line[++i];
      inToken = true;
    } else if (ch === ' ') {
      if (inToken) out.push(cur);
      cur = '';
      inToken = false;
    } else if ((ch === '<' || ch === '>') && !inToken) {
      break;
    } else {
      cur += ch;
      inToken = true;
    }
  }
  if (quote) throw new Error(`unterminated quote in: ${line}`);
  if (inToken) out.push(cur);
  return out;
}

const camel = (flag: string): string => flag.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

interface ParsedExample {
  params: Record<string, unknown>;
  usedCliFlags: Set<string>;
}

/** Parses a CLI example the way the CLI is specified to (SPEC §8) and returns the wire params. */
function parseExample(command: CommandSpec, argv: string[]): ParsedExample {
  const props = command.params.properties;
  const cliFlags = new Map(command.cli.flags.map((f) => [f.name, f]));
  const globals = new Map(GLOBAL_FLAGS.map((f) => [f.name, f]));
  const shorts = new Map<string, string>();
  for (const f of [...GLOBAL_FLAGS, ...command.cli.flags]) if (f.short) shorts.set(f.short, f.name);

  const params: Record<string, unknown> = {};
  const usedCliFlags = new Set<string>();
  const positionals: string[] = [];
  const isBool = (name: string): boolean =>
    props[name]?.type === 'boolean' ||
    cliFlags.get(name)?.type === 'boolean' ||
    globals.get(name)?.type === 'boolean';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    let name: string | undefined;
    if (arg.startsWith('--')) name = camel(arg.slice(2));
    else if (/^-[A-Za-z]$/.test(arg)) {
      name = shorts.get(arg.slice(1));
      if (!name) throw new Error(`unknown short flag ${arg}`);
    }
    if (name === undefined) {
      positionals.push(arg);
      continue;
    }
    if (!(name in props) && !cliFlags.has(name) && !globals.has(name))
      throw new Error(`unknown flag --${kebab(name)}`);
    let value: unknown;
    if (isBool(name)) {
      const next = argv[i + 1];
      value = next === 'true' || next === 'false' ? argv[++i] === 'true' : true;
    } else {
      value = argv[++i];
      if (value === undefined) throw new Error(`flag --${kebab(name)} needs a value`);
    }
    if (name === 'params') {
      Object.assign(params, JSON.parse(value as string));
    } else if (cliFlags.has(name)) {
      usedCliFlags.add(name);
    } else if (globals.has(name) && !(name in props)) {
      // global flag, not a param
    } else if (props[name]?.type === 'array') {
      params[name] = [...((params[name] as unknown[]) ?? []), value];
    } else {
      params[name] = value;
    }
  }

  const slots = positionalSlots(
    command,
    positionals.length,
    new Set([...Object.keys(params), ...usedCliFlags]),
  );
  if (positionals.length > slots.length) {
    const last = slots[slots.length - 1];
    if (!last || props[last]?.type !== 'array') {
      throw new Error(`too many positionals (${positionals.length} > ${slots.length})`);
    }
  }
  positionals.forEach((value, i) => {
    const slot = slots[Math.min(i, slots.length - 1)] as string;
    if (cliFlags.has(slot)) usedCliFlags.add(slot);
    else if (props[slot]?.type === 'array') params[slot] = [...((params[slot] as unknown[]) ?? []), value];
    else params[slot] = value;
  });
  return { params, usedCliFlags };
}

describe('command registry', () => {
  it('covers every method of SPEC §7', () => {
    const methods = new Set(COMMANDS.map((c) => c.method));
    expect(SPEC_METHODS.filter((m) => !methods.has(m))).toEqual([]);
  });

  it('has unique methods and tool names', () => {
    const methods = COMMANDS.map((c) => c.method);
    expect(new Set(methods).size).toBe(methods.length);
    const tools = methods.map(toolName);
    expect(new Set(tools).size).toBe(tools.length);
    for (const t of tools) expect(t).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  });

  it('has unique CLI paths and aliases across wire and CLI-only commands', () => {
    const seen = new Map<string, string>();
    const add = (words: readonly string[], owner: string) => {
      const key = words.join(' ');
      expect(seen.get(key), `"${key}" used by ${seen.get(key)} and ${owner}`).toBeUndefined();
      seen.set(key, owner);
      for (const w of words) expect(w).toMatch(/^[a-z][a-z0-9-]*$/);
    };
    for (const c of COMMANDS) for (const words of [c.cli.path, ...c.cli.aliases]) add(words, c.method);
    for (const c of CLI_COMMANDS) add(c.path, `cli:${c.path.join(' ')}`);
  });

  it('resolves every path and alias back to its command', () => {
    for (const c of COMMANDS) {
      for (const words of [c.cli.path, ...c.cli.aliases]) {
        const hit = resolveCli([...words, 'extra-positional']);
        expect(hit?.kind).toBe('wire');
        expect(hit?.command).toBe(c);
        expect(hit?.consumed).toBe(words.length);
      }
    }
    for (const c of CLI_COMMANDS) expect(resolveCli(c.path)).toMatchObject({ kind: 'cli', command: c });
    expect(resolveCli(['nope'])).toBeUndefined();
    expect(cliChildren(['tab'])).toContain('open');
    expect(cliChildren(['daemon'])).toEqual(['logs', 'start', 'status', 'stop']);
    expect(cliChildren(['nope'])).toEqual([]);
  });

  it('assigns the right executor and tab scoping', () => {
    for (const c of COMMANDS) {
      expect(c.executor, c.method).toBe(DAEMON_METHODS.has(c.method) ? 'daemon' : 'extension');
      if (c.tabScoped) expect(c.params.properties.tab, c.method).toBeDefined();
      else expect(c.params.properties.tab, c.method).toBeUndefined();
    }
    expect(getCommand('script.exec')?.tabScoped).toBe(true);
    expect(getCommand('tab.open')?.tabScoped).toBe(false);
    expect(getCommand('el.click')?.tabScoped).toBe(true);
  });

  it('documents every command and every param', () => {
    for (const c of COMMANDS) {
      expect(c.summary.length, c.method).toBeGreaterThan(10);
      expect(c.summary.length, `${c.method} summary too long`).toBeLessThanOrEqual(120);
      expect(c.summary, c.method).toMatch(/\.$/);
      expect(c.description.length, c.method).toBeGreaterThan(10);
      expect(c.result.length, c.method).toBeGreaterThan(3);
      expect(c.examples.length, c.method).toBeGreaterThan(0);
      expect(c.params.type).toBe('object');
      expect(c.params.additionalProperties).toBe(false);
      for (const [path, sub] of walk(c.params, c.method)) {
        // Array items are described by their parent property.
        if (path === c.method || path.endsWith('[]')) continue;
        expect(sub.description, `${path} needs a description`).toBeTruthy();
      }
      for (const r of c.params.required ?? []) {
        const p = c.params.properties[r];
        expect(p, `${c.method}: required "${r}" missing from properties`).toBeDefined();
        expect(p?.default, `${c.method}: required "${r}" must not have a default`).toBeUndefined();
      }
    }
  });

  it('has defaults that satisfy their own schema', () => {
    for (const c of COMMANDS) {
      for (const [path, sub] of walk(c.params, c.method)) {
        if (sub.default === undefined) continue;
        const res = validate(sub, sub.default);
        expect(res.ok, `${path} default ${JSON.stringify(sub.default)}`).toBe(true);
      }
    }
  });

  it('maps positionals to params or CLI flags, variadic only at the end', () => {
    for (const c of COMMANDS) {
      const { positionals, flags } = c.cli;
      expect(new Set(positionals).size, c.method).toBe(positionals.length);
      positionals.forEach((p, i) => {
        const isParam = p in c.params.properties;
        const isFlag = flags.some((f) => f.name === p);
        expect(isParam || isFlag, `${c.method}: positional "${p}"`).toBe(true);
        if (c.params.properties[p]?.type === 'array')
          expect(i, `${c.method}: array positional "${p}"`).toBe(positionals.length - 1);
      });
    }
  });

  it('keeps param flags, CLI flags and global flags from colliding', () => {
    const globals = new Map(GLOBAL_FLAGS.map((f) => [f.name, f]));
    const globalShorts = new Set(GLOBAL_FLAGS.flatMap((f) => (f.short ? [f.short] : [])));
    for (const c of COMMANDS) {
      for (const name of Object.keys(c.params.properties)) {
        if (name === 'tab') continue;
        expect(globals.has(name), `${c.method}: param "${name}" shadows a global flag`).toBe(false);
        expect(name, c.method).toMatch(/^[a-z][A-Za-z0-9]*$/);
      }
      for (const f of c.cli.flags) {
        expect(f.name in c.params.properties, `${c.method}: CLI flag "${f.name}" shadows a param`).toBe(
          false,
        );
        expect(globals.has(f.name), `${c.method}: CLI flag "${f.name}" shadows a global flag`).toBe(false);
        if (f.short) expect(globalShorts.has(f.short), `${c.method}: -${f.short}`).toBe(false);
      }
    }
  });

  it('has examples that parse and validate against the params schema', () => {
    for (const c of COMMANDS) {
      for (const example of c.examples) {
        const argv = shellSplit(example);
        expect(argv[0], example).toBe('tabctl');
        const hit = resolveCli(argv.slice(1));
        expect(hit?.command, `"${example}" should resolve to ${c.method}`).toBe(c);
        let parsed: ParsedExample;
        try {
          parsed = parseExample(c, argv.slice(1 + (hit?.consumed ?? 0)));
        } catch (error) {
          throw new Error(`${example}: ${(error as Error).message}`);
        }
        // CLI-only input flags (--file, --exec) or stdin redirection supply params outside argv.
        if (parsed.usedCliFlags.has('file') || parsed.usedCliFlags.has('exec') || example.includes('<'))
          continue;
        const res = validate(c.params, parsed.params, { coerce: true });
        expect(res.ok ? [] : res.errors, `${example} -> ${JSON.stringify(parsed.params)}`).toEqual([]);
      }
    }
  });

  it('has CLI-only commands with usage and examples', () => {
    for (const c of CLI_COMMANDS) {
      expect(c.usage.startsWith(`tabctl ${c.path.join(' ')}`), c.usage).toBe(true);
      expect(c.examples.length).toBeGreaterThan(0);
      for (const e of c.examples) expect(e).toContain(`tabctl ${c.path.join(' ')}`);
    }
  });

  it('lists required capabilities only from the known set', () => {
    expect(getCommand('el.upload')?.requires).toBeUndefined(); // page-script fallback without the debugger
    expect(getCommand('capture.pdf')?.requires).toEqual(['debugger']);
    expect(getCommand('el.click')?.requires).toBeUndefined();
  });

  it('marks non-agent commands as non-tools and read-only commands correctly', () => {
    expect(getCommand('events.subscribe')).toMatchObject({ streaming: true, tool: false });
    expect(getCommand('daemon.stop')?.tool).toBe(false);
    expect(getCommand('page.map')?.readOnly).toBe(true);
    expect(getCommand('tab.close')?.destructive).toBe(true);
    for (const c of COMMANDS) expect(c.readOnly && c.destructive, c.method).toBe(false);
  });

  it('derives namespaces', () => {
    expect(namespaceOf('tab.open')).toBe('tab');
    expect(namespaceOf('batch')).toBe('batch');
    expect(kebab('scrollIntoView')).toBe('scroll-into-view');
    expect(getCommand('el.scrollIntoView')?.cli.path).toEqual(['el', 'scroll-into-view']);
  });
});
