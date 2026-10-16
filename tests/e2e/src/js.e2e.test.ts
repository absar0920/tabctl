import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { cliFor, fixtureUrl } from './harness/context.js';
import { type CreatedGroup, closeGroup, createGroup } from './harness/fixtures.js';

const ctx = inject('e2e');
const cli = cliFor(ctx);
const url = (path: string) => fixtureUrl(ctx, path);

let group: CreatedGroup;
let tab: string;
beforeAll(async () => {
  group = await createGroup(cli, 'E2E JS', url('/forms.html'));
  tab = String(group.tabId);
});
afterAll(() => closeGroup(cli, group?.groupId));

const evaluate = (expression: string, ...extra: string[]) =>
  cli.ok(['eval', expression, '--tab', tab, ...extra]);

describe('js.eval / js.run', () => {
  it('evaluates expressions in the main world (page globals visible)', async () => {
    expect(await evaluate('document.title')).toEqual({ value: 'Forms', type: 'string', driver: 'cdp' });
    expect(await evaluate('window.__controlledState.value')).toMatchObject({ value: 'initial' });
    expect(await evaluate('[1, 2, 3].map((n) => n * 2)')).toMatchObject({ value: [2, 4, 6], type: 'array' });
  });

  it('isolated world cannot see page globals but sees the DOM', async () => {
    expect(await evaluate('typeof window.__controlledState', '--world', 'isolated')).toMatchObject({
      value: 'undefined',
    });
    expect(await evaluate("document.querySelector('h1').textContent", '--world', 'isolated')).toMatchObject({
      value: 'Sign up',
    });
  });

  it('awaits promises and returns JSON-safe values', async () => {
    expect(await evaluate('new Promise((r) => setTimeout(() => r(42), 50))')).toMatchObject({ value: 42 });
    const odd = await evaluate(
      '({ nan: NaN, inf: -Infinity, big: 10n, el: document.body, nested: { u: undefined } })',
    );
    expect(odd).toMatchObject({
      type: 'object',
      value: { nan: 'NaN', inf: '-Infinity', big: '10n', el: '<body>' },
    });
    const cyclic = await evaluate('(() => { const a = { name: "a" }; a.self = a; return a; })()');
    expect(cyclic).toMatchObject({ value: { name: 'a', self: '[Circular]' } });
    expect(await evaluate('undefined')).toMatchObject({ type: 'undefined' });
  });

  it('passes args to expressions and scripts', async () => {
    expect(
      await cli.ok(['eval', 'args[0] + args[1].n', '--args', '[40, {"n": 2}]', '--tab', tab]),
    ).toMatchObject({
      value: 42,
    });
    const run = await cli.ok([
      'js',
      'run',
      'const [a, b] = args; return a + "-" + b;',
      '--args',
      '["x", 7]',
      '--tab',
      tab,
    ]);
    expect(run).toMatchObject({ value: 'x-7', type: 'string' });
  });

  it('js run supports await, return and multi-statement bodies; --file and stdin', async () => {
    const code =
      "const h = [...document.querySelectorAll('h1, h2')].map((e) => e.textContent);\nawait new Promise((r) => setTimeout(r, 10));\nreturn h;";
    expect(await cli.ok(['js', 'run', code, '--tab', tab])).toMatchObject({
      value: ['Sign up', 'Controlled input'],
    });
    const file = join(ctx.root, 'extract.js');
    await writeFile(file, 'return document.querySelectorAll("input").length + (args[0] ?? 0);');
    expect(await cli.ok(['js', 'run', '--file', file, '--args', '[100]', '--tab', tab])).toMatchObject({
      value: 107,
    });
    expect(
      await cli.ok(['js', 'run', '--file', '-', '--tab', tab], { stdin: 'return location.pathname' }),
    ).toMatchObject({
      value: '/forms.html',
    });
  });

  it('script errors fail with E_SCRIPT_ERROR (exit 9) and carry the stack', async () => {
    const error = await cli.fail([
      'js',
      'run',
      'function inner() { throw new TypeError("boom") }\ninner();',
      '--tab',
      tab,
    ]);
    expect(error).toMatchObject({ code: 'E_SCRIPT_ERROR', exitCode: 9 });
    expect(error.message).toContain('TypeError: boom');
    expect((error.data as { stack: string }).stack).toContain('inner');
    expect(await cli.fail(['eval', 'Promise.reject(new Error("nope"))', '--tab', tab])).toMatchObject({
      code: 'E_SCRIPT_ERROR',
      message: expect.stringContaining('nope'),
    });
    expect(await cli.fail(['eval', 'this is not javascript', '--tab', tab])).toMatchObject({
      code: 'E_SCRIPT_ERROR',
    });
  });

  it('--raw prints the bare value', async () => {
    const run = await cli.run(['eval', 'document.title', '--tab', tab, '--raw'], { noJson: true });
    expect(run).toMatchObject({ exitCode: 0, stdout: 'Forms\n' });
  });
});

describe('js under a strict page CSP', () => {
  beforeAll(() => cli.ok(['goto', url('/csp.html'), '--tab', tab]));

  it('the page itself cannot run inline scripts', async () => {
    expect(await cli.ok(['text', '#msg', '--tab', tab])).toMatchObject({
      text: 'Inline scripts and eval are blocked here.',
    });
  });

  it('js.eval and js.run still work in both worlds (CDP bypasses the CSP)', async () => {
    expect(await evaluate("document.getElementById('msg').textContent")).toMatchObject({
      value: 'Inline scripts and eval are blocked here.',
      driver: 'cdp',
    });
    expect(await evaluate("eval('6 * 7')")).toMatchObject({ value: 42 });
    expect(await evaluate('document.title', '--world', 'isolated')).toMatchObject({ value: 'Strict CSP' });
    expect(
      await cli.ok([
        'js',
        'run',
        'document.body.dataset.agent = args[0]; return document.body.dataset.agent',
        '--args',
        '["ok"]',
        '--tab',
        tab,
      ]),
    ).toMatchObject({ value: 'ok' });
    expect(await cli.ok(['map', '--tab', tab])).toMatchObject({ title: 'Strict CSP', count: 1 });
  });
});

describe('script library', () => {
  afterAll(async () => {
    for (const name of ['e2e-heading', 'e2e-stdin', 'e2e-file']) await cli.run(['script', 'delete', name]);
  });

  it('save, list, get, exec and delete', async () => {
    await cli.ok(['goto', url('/forms.html'), '--tab', tab]);
    const saved = await cli.ok<{ name: string; path: string; bytes: number }>([
      'script',
      'save',
      'e2e-heading',
      "return document.querySelector('h1').textContent + (args[0] ?? '')",
      '--description',
      'First heading plus suffix',
    ]);
    expect(saved).toMatchObject({
      name: 'e2e-heading',
      path: join(ctx.configDir, 'scripts', 'e2e-heading.js'),
    });
    expect(saved.bytes).toBeGreaterThan(0);

    const list = await cli.ok<{ scripts: { name: string; description?: string }[] }>(['scripts']);
    expect(list.scripts).toContainEqual(
      expect.objectContaining({ name: 'e2e-heading', description: 'First heading plus suffix' }),
    );
    expect(await cli.ok(['script', 'get', 'e2e-heading'])).toMatchObject({
      name: 'e2e-heading',
      description: 'First heading plus suffix',
      code: "return document.querySelector('h1').textContent + (args[0] ?? '')",
    });

    expect(await cli.ok(['run', 'e2e-heading', '--tab', tab])).toMatchObject({
      value: 'Sign up',
      driver: 'cdp',
    });
    expect(await cli.ok(['script', 'exec', 'e2e-heading', '!', '--tab', tab])).toMatchObject({
      value: 'Sign up!',
    });

    expect(await cli.ok(['script', 'delete', 'e2e-heading'])).toEqual({ deleted: true });
    expect(await cli.fail(['script', 'get', 'e2e-heading'])).toMatchObject({ code: 'E_INVALID_PARAMS' });
    expect(await cli.fail(['run', 'e2e-heading', '--tab', tab])).toMatchObject({ code: 'E_INVALID_PARAMS' });
  });

  it('saves code from stdin and files; variadic args become JSON values', async () => {
    await cli.ok(['script', 'save', 'e2e-stdin', '--file', '-'], {
      stdin: 'return [typeof args[0], args.length]',
    });
    expect(await cli.ok(['run', 'e2e-stdin', '1', 'two', 'true', '--tab', tab])).toMatchObject({
      value: ['number', 3],
    });
    const file = join(ctx.root, 'lib.js');
    await writeFile(file, 'return location.pathname;\n');
    await cli.ok(['script', 'save', 'e2e-file', '--file', file]);
    expect(await cli.ok(['script', 'exec', 'e2e-file', '--tab', tab])).toMatchObject({
      value: '/forms.html',
    });
  });

  it('library scripts that throw report E_SCRIPT_ERROR', async () => {
    await cli.ok(['script', 'save', 'e2e-stdin', 'throw new Error("library boom")']);
    expect(await cli.fail(['run', 'e2e-stdin', '--tab', tab])).toMatchObject({
      code: 'E_SCRIPT_ERROR',
      message: expect.stringContaining('library boom'),
    });
  });

  it('rejects invalid script names', async () => {
    expect(await cli.fail(['script', 'save', '../escape', 'return 1'])).toMatchObject({
      code: 'E_INVALID_PARAMS',
    });
    expect(await cli.fail(['script', 'save', 'has space', 'return 1'])).toMatchObject({
      code: 'E_INVALID_PARAMS',
    });
  });
});
