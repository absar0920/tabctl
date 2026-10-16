import { COMMANDS, type CommandSpec, TabctlError } from '@tabctl/protocol';
import { describe, expect, it } from 'vitest';
import {
  type Invocation,
  parseArgv,
  scanOutputFlags,
  smartValue,
  type WireInvocation,
} from '../src/argv/parser.js';
import { shellSplit } from '../src/argv/shell-split.js';
import { closest } from '../src/argv/suggest.js';
import { validateParams } from '../src/wire/params.js';

const wire = (argv: string[]): WireInvocation => {
  const inv = parseArgv(argv);
  if (inv.kind !== 'wire') throw new Error(`expected a wire invocation, got ${inv.kind}`);
  return inv;
};

const fails = (fn: () => unknown): TabctlError => {
  try {
    fn();
  } catch (error) {
    if (error instanceof TabctlError) return error;
    throw error;
  }
  throw new Error('expected a TabctlError');
};

describe('parseArgv', () => {
  it('resolves aliases and maps positionals to params', () => {
    const inv = wire(['open', 'https://example.com']);
    expect(inv.command.method).toBe('tab.open');
    expect(inv.params).toEqual({ url: 'https://example.com' });
  });

  it('accepts global flags before and after the command', () => {
    const inv = wire(['--json', '-b', 'work', 'tab', 'list', '--timeout', '5000', '-q']);
    expect(inv.command.method).toBe('tab.list');
    expect(inv.globals).toMatchObject({ json: true, browser: 'work', timeout: '5000', quiet: true });
  });

  it('maps --tab/-t to the tab param of tab-scoped commands, before or after the command', () => {
    expect(wire(['click', 'e3', '--tab', '12']).params).toEqual({ locator: 'e3', tab: '12' });
    expect(wire(['-t', '7', 'click', 'e3']).params).toEqual({ locator: 'e3', tab: '7' });
    expect(wire(['click', '-t', '9', 'e3']).params).toEqual({ locator: 'e3', tab: '9' });
  });

  it('rejects --tab for commands without a tab', () => {
    expect(fails(() => parseArgv(['--tab', '3', 'browsers'])).code).toBe('E_INVALID_PARAMS');
  });

  it('parses booleans with optional explicit values and --no- negation', () => {
    expect(wire(['tab', 'open', 'x.com', '--active']).params.active).toBe(true);
    expect(wire(['tab', 'open', 'x.com', '--active', 'false']).params.active).toBe(false);
    expect(wire(['tab', 'open', 'x.com', '--active=false']).params.active).toBe(false);
    expect(wire(['tab', 'open', 'x.com', '--no-active']).params.active).toBe(false);
    expect(wire(['status', '--no-autostart']).globals.noAutostart).toBe(true);
    expect(fails(() => parseArgv(['tab', 'open', '--active=maybe'])).message).toContain('true or false');
  });

  it('supports --flag=value and kebab-case params', () => {
    const inv = wire(['map', '--viewport-only', '--max=20', '--within', 'css=main']);
    expect(inv.params).toEqual({ viewportOnly: true, max: '20', within: 'css=main' });
  });

  it('collects variadic array positionals and repeated array flags', () => {
    expect(wire(['select', 'e1', 'a', 'b', 'c']).params).toEqual({ locator: 'e1', values: ['a', 'b', 'c'] });
    expect(wire(['press', 'Control+A', 'Enter']).params.keys).toEqual(['Control+A', 'Enter']);
    expect(wire(['press', '--keys', 'Tab', '--keys', 'Enter']).params.keys).toEqual(['Tab', 'Enter']);
  });

  it('spreads a JSON array literal for array params but keeps CSS-like values', () => {
    expect(wire(['press', '--keys', '["Enter","Tab"]']).params.keys).toEqual(['Enter', 'Tab']);
    expect(wire(['query', 'a', '[href]']).params).toEqual({ selector: 'a', attrs: ['[href]'] });
  });

  it('parses object params as JSON', () => {
    const inv = wire(['screenshot', '--clip', '{"x":0,"y":0,"width":10,"height":20}']);
    expect(inv.params.clip).toEqual({ x: 0, y: 0, width: 10, height: 20 });
    expect(fails(() => parseArgv(['screenshot', '--clip', 'nope'])).message).toContain('JSON object');
  });

  it('parses untyped values (script args) as JSON when possible', () => {
    const inv = wire(['run', 'prices', '10', 'EUR', 'true', '{"a":1}']);
    expect(inv.params).toEqual({ name: 'prices', args: [10, 'EUR', true, { a: 1 }] });
  });

  it('maps a positional that names a CLI flag (screenshot path)', () => {
    const inv = wire(['screenshot', 'out.png', '--full-page']);
    expect(inv.flags).toEqual({ path: 'out.png' });
    expect(inv.params).toEqual({ fullPage: true });
  });

  it('keeps CLI-only flags apart from params', () => {
    const inv = wire(['js', 'run', '--file', 'x.js', '--world', 'isolated']);
    expect(inv.flags).toEqual({ file: 'x.js' });
    expect(inv.params).toEqual({ world: 'isolated' });
    const batch = wire(['batch', '-e', 'goto x.com', '-e', 'map']);
    expect(batch.flags.exec).toEqual(['goto x.com', 'map']);
  });

  it('merges --params under explicit flags', () => {
    const inv = wire(['tab', 'open', '--params', '{"url":"a.com","active":true}', '--active', 'false']);
    expect(inv.params).toEqual({ url: 'a.com', active: false });
    expect(fails(() => parseArgv(['tab', 'list', '--params', '[1]'])).message).toContain('JSON object');
    expect(fails(() => parseArgv(['tab', 'list', '--params', '{'])).message).toContain('not valid JSON');
  });

  it('treats negative numbers and lone dashes as values', () => {
    expect(wire(['scroll', '--y', '-500']).params).toEqual({ y: '-500' });
    expect(wire(['mouse', 'move', '-5', '10']).params).toEqual({ action: 'move', x: '-5', y: '10' });
    expect(wire(['js', 'run', '--file', '-']).flags.file).toBe('-');
  });

  it('stops flag parsing at --', () => {
    expect(wire(['eval', '--', '--x']).params.expression).toBe('--x');
  });

  it('accepts clustered boolean short flags', () => {
    expect(wire(['status', '-qv']).globals).toMatchObject({ quiet: true, verbose: true });
  });

  it('accepts wire method names and tool names as the command', () => {
    expect(wire(['tab.open', 'a.com']).command.method).toBe('tab.open');
    expect(wire(['el_click', 'e1']).command.method).toBe('el.click');
  });

  it('gives "did you mean" hints for unknown flags and commands', () => {
    const flag = fails(() => parseArgv(['tab', 'open', '--actve']));
    expect(flag.code).toBe('E_INVALID_PARAMS');
    expect(flag.hint).toContain('--active');
    const cmd = fails(() => parseArgv(['tab', 'opn']));
    expect(cmd.code).toBe('E_UNKNOWN_METHOD');
    expect(cmd.hint).toContain('tabctl tab open');
    expect(fails(() => parseArgv(['frobnicate'])).code).toBe('E_UNKNOWN_METHOD');
  });

  it('binds a lone positional to the required slot after an optional one (type <text>)', () => {
    expect(wire(['type', 'hello']).params).toEqual({ text: 'hello' });
    expect(wire(['type', 'e3', 'hello']).params).toEqual({ locator: 'e3', text: 'hello' });
    expect(wire(['type', 'e3', '--text', 'hi']).params).toEqual({ locator: 'e3', text: 'hi' });
    expect(wire(['type', '--locator', 'e3', 'hi']).params).toEqual({ locator: 'e3', text: 'hi' });
    // A trailing optional slot is unaffected.
    expect(wire(['open', 'a.com']).params).toEqual({ url: 'a.com' });
  });

  it('every usage line means what it says: one positional per required slot is enough', () => {
    for (const command of COMMANDS) {
      const required = command.cli.positionals.filter((p) => command.params.required?.includes(p));
      if (required.length === 0) continue;
      const argv = [...command.cli.path, ...required.map((p) => `v-${p}`)];
      const inv = wire(argv);
      for (const slot of required) {
        const value = inv.params[slot];
        expect(Array.isArray(value) ? value[0] : value, `${argv.join(' ')} -> ${slot}`).toBe(`v-${slot}`);
      }
    }
  });

  it('rejects surplus positionals with a usage hint', () => {
    const e = fails(() => parseArgv(['click', 'e1', 'e2']));
    expect(e.message).toContain('Unexpected argument "e2"');
    expect(e.hint).toContain('tabctl el click');
  });

  it('rejects a value given both as argument and flag', () => {
    expect(fails(() => parseArgv(['open', 'a.com', '--url', 'b.com'])).message).toContain('given twice');
  });

  it('requires values for value flags', () => {
    expect(fails(() => parseArgv(['tab', 'open', '--url'])).message).toContain('needs a value');
  });

  it('returns help invocations for no command and for namespaces', () => {
    expect(parseArgv([])).toMatchObject({ kind: 'help', words: [] });
    expect(parseArgv(['--version']).globals.version).toBe(true);
    expect(parseArgv(['tab'])).toMatchObject({ kind: 'help', words: ['tab'] });
    expect(parseArgv(['daemon', '--json'])).toMatchObject({
      kind: 'help',
      words: ['daemon'],
      globals: { json: true },
    });
  });

  it('parses CLI-only commands with their own flags shadowing globals', () => {
    const inv = parseArgv([
      'launch',
      '--browser',
      'firefox',
      '--headless',
      '--arg=--a',
      '--arg',
      '--b=1',
    ]) as Extract<Invocation, { kind: 'cli' }>;
    expect(inv.kind).toBe('cli');
    expect(inv.flags).toEqual({ browser: 'firefox', headless: true, arg: ['--a', '--b=1'] });
    expect(inv.globals.browser).toBeUndefined();
    const config = parseArgv(['config', 'set', 'port', '47400']) as Extract<Invocation, { kind: 'cli' }>;
    expect(config.positionals).toEqual(['port', '47400']);
  });

  it('parses every registry example into params that validate', () => {
    const checked: string[] = [];
    for (const c of COMMANDS) {
      for (const example of c.examples) {
        const words = shellSplit(example);
        const cut = words.findIndex((w) => w === '<' || w === '>');
        const argv = (cut === -1 ? words : words.slice(0, cut)).slice(1);
        const inv = parseArgv(argv);
        expect(inv.kind, example).toBe('wire');
        const w = inv as WireInvocation;
        expect(w.command, example).toBe(c as CommandSpec);
        // Steps/code read by hooks (stdin, -e, --file) are filled in later.
        if (w.flags.file !== undefined || w.flags.exec !== undefined || c.method === 'batch') continue;
        expect(() => validateParams(c, w.params), example).not.toThrow();
        checked.push(example);
      }
    }
    expect(checked.length).toBeGreaterThan(150);
  });
});

describe('validateParams', () => {
  it('coerces CLI strings to the schema types', () => {
    const tabOpen = COMMANDS.find((c) => c.method === 'el.click') as CommandSpec;
    expect(validateParams(tabOpen, { locator: 'e1', tab: '12', clickCount: '2' })).toEqual({
      locator: 'e1',
      tab: 12,
      clickCount: 2,
    });
  });

  it('fails with the issues and a usage hint', () => {
    const fill = COMMANDS.find((c) => c.method === 'el.fill') as CommandSpec;
    const e = fails(() => validateParams(fill, { locator: 'e1' }));
    expect(e.code).toBe('E_INVALID_PARAMS');
    expect(e.message).toContain('value is required');
    expect(e.hint).toContain('tabctl el fill <locator> <value>');
  });
});

describe('helpers', () => {
  it('shellSplit handles quotes and escapes', () => {
    expect(shellSplit(`goto "https://x.com/a b" 'it''s' a\\ b "q\\"x"`)).toEqual([
      'goto',
      'https://x.com/a b',
      'its',
      'a b',
      'q"x',
    ]);
    expect(shellSplit('  ')).toEqual([]);
    expect(() => shellSplit('"open')).toThrow(/Unterminated/);
  });

  it('smartValue parses JSON-looking text only', () => {
    expect(smartValue('10')).toBe(10);
    expect(smartValue('-1.5')).toBe(-1.5);
    expect(smartValue('null')).toBeNull();
    expect(smartValue('[1,2]')).toEqual([1, 2]);
    expect(smartValue('EUR')).toBe('EUR');
    expect(smartValue('10px')).toBe('10px');
  });

  it('smartValue keeps numbers that would lose precision as strings', () => {
    expect(smartValue('12345678901234567890')).toBe('12345678901234567890');
    expect(smartValue('-12345678901234567890')).toBe('-12345678901234567890');
    expect(smartValue('1e999')).toBe('1e999');
    expect(smartValue('9007199254740991')).toBe(9007199254740991);
    expect(smartValue('0.10')).toBe(0.1);
    expect(smartValue('1e3')).toBe(1000);
  });

  it('closest suggests small typos only', () => {
    expect(closest('opne', ['open', 'close'])).toBe('open');
    expect(closest('scr', ['screenshot', 'scroll'])).toBe('screenshot');
    expect(closest('zzzzzz', ['open', 'close'])).toBeUndefined();
  });

  it('scanOutputFlags finds output flags without parsing', () => {
    expect(scanOutputFlags(['bad', '--json', '-q'])).toEqual({ json: true, raw: false, quiet: true });
    expect(scanOutputFlags(['eval', '--', '--json'])).toEqual({ json: false, raw: false, quiet: false });
  });
});
