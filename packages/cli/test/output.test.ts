import { TabctlError } from '@tabctl/protocol';
import { describe, expect, it } from 'vitest';
import { formatGeneric, formatHuman, rawValue } from '../src/output/human.js';
import { hintFor, resolveOutput, StdPrinter } from '../src/output/printer.js';
import { renderTable, truncate } from '../src/output/table.js';
import { MemoryIo } from './helpers.js';

describe('resolveOutput', () => {
  it('picks raw > explicit json > json when piped > human', () => {
    expect(resolveOutput({ raw: true, json: true }, true).mode).toBe('raw');
    expect(resolveOutput({ json: true }, true)).toMatchObject({ mode: 'json', explicitJson: true });
    expect(resolveOutput({}, false)).toMatchObject({ mode: 'json', explicitJson: false });
    expect(resolveOutput({}, true).mode).toBe('human');
    expect(resolveOutput({ quiet: true, verbose: true }, true)).toMatchObject({ quiet: true, verbose: true });
  });
});

describe('StdPrinter', () => {
  const printer = (flags: Parameters<typeof resolveOutput>[0], tty = false) => {
    const io = new MemoryIo({ tty });
    return { io, printer: new StdPrinter(io, resolveOutput(flags, tty)) };
  };

  it('prints one JSON envelope', () => {
    const { io, printer: p } = printer({});
    p.print({ result: { a: 1 }, method: 'tab.info' });
    expect(io.stdout).toBe('{"ok":true,"result":{"a":1}}\n');
  });

  it('prints documents as text unless --json is explicit', () => {
    const piped = printer({});
    piped.printer.print({ result: { path: '/x' }, text: '/x' });
    expect(piped.io.stdout).toBe('/x\n');
    const json = printer({ json: true });
    json.printer.print({ result: { path: '/x' }, text: '/x' });
    expect(json.io.stdout).toBe('{"ok":true,"result":{"path":"/x"}}\n');
  });

  it('is silent with --quiet unless the outcome failed', () => {
    const { io, printer: p } = printer({ quiet: true }, true);
    p.print({ result: { a: 1 } });
    expect(io.stdout).toBe('');
    p.print({ result: { failed: 1 }, human: 'failed', exitCode: 3 });
    expect(io.stdout).toBe('failed\n');
  });

  it('prints errors as JSON on stdout or as text on stderr', () => {
    const err = new TabctlError('E_TIMEOUT', 'too slow', { hint: 'raise --timeout', data: { ms: 5 } });
    const json = printer({});
    json.printer.error(err);
    expect(JSON.parse(json.io.stdout)).toEqual({
      ok: false,
      error: { code: 'E_TIMEOUT', message: 'too slow', hint: 'raise --timeout', data: { ms: 5 } },
    });
    const human = printer({ verbose: true }, true);
    human.printer.error(err);
    expect(human.io.stderr).toBe('error: too slow [E_TIMEOUT]\nhint: raise --timeout\ndata: {"ms":5}\n');
    const raw = printer({ raw: true });
    raw.printer.error(err);
    expect(raw.io.stdout).toBe('');
    expect(raw.io.stderr).toContain('error: too slow');
  });

  it('writes notes only in human mode and debug only with --verbose', () => {
    const human = printer({ verbose: true }, true);
    human.printer.note('hello');
    human.printer.debug('dbg');
    expect(human.io.stderr).toBe('hello\n[tabctl] dbg\n');
    const piped = printer({});
    piped.printer.note('hello');
    piped.printer.debug('dbg');
    expect(piped.io.stderr).toBe('');
  });

  it('prints NDJSON lines', () => {
    const { io, printer: p } = printer({}, true);
    p.ndjson({ event: 'x' });
    p.ndjson({ event: 'y' });
    expect(io.stdout).toBe('{"event":"x"}\n{"event":"y"}\n');
  });
});

describe('hintFor', () => {
  it('upgrades generic hints with CLI-specific ones but keeps specific ones', () => {
    expect(hintFor(new TabctlError('E_NO_BROWSER', 'x'))).toContain('tabctl launch --headless');
    expect(
      hintFor(new TabctlError('E_NO_BROWSER', 'x', { hint: 'Pinned default "work" is not connected.' })),
    ).toBe('Pinned default "work" is not connected.');
    expect(hintFor(new TabctlError('E_TIMEOUT', 'x', { hint: 'h' }))).toBe('h');
  });
});

describe('human formatting', () => {
  it('shows whether find matches and links are visible, and when the list was cut', () => {
    const out = formatHuman('page.find', {
      matches: [
        { ref: 'e1abc', role: 'button', name: 'Checkout', text: 'Checkout', tag: 'button', visible: true },
        { ref: 'e2abc', role: 'link', name: 'Checkout', text: 'Checkout', tag: 'a', visible: false },
      ],
      count: 5,
      truncated: true,
    });
    expect(out).toMatch(/VISIBLE/);
    expect(out).toMatch(/e1abc\s+yes/);
    expect(out).toMatch(/e2abc\s+hidden/);
    expect(out).toMatch(/\[showing 2 of 5; more with --limit\]$/);
    const links = formatHuman('page.links', {
      links: [{ ref: 'e3abc', text: 'Docs', href: 'https://x/', visible: false }],
      count: 1,
      truncated: false,
    });
    expect(links).toMatch(/e3abc\s+hidden/);
    expect(links).not.toMatch(/showing/);
  });

  it('prints a response body as text, binary ones as a note', () => {
    expect(
      formatHuman('network.body', { text: '{"a":1}', base64: false, length: 7, offset: 0, truncated: false }),
    ).toBe('{"a":1}');
    expect(
      formatHuman('network.body', { text: 'iVBO', base64: true, mimeType: 'image/png', length: 4 }),
    ).toBe('image/png body: 4 characters of base64 (print it with --raw)');
  });

  it('shows the file a download.wait returned', () => {
    expect(
      formatHuman('download.wait', {
        id: 12,
        state: 'complete',
        bytesReceived: 2048,
        filename: '/dl/report.csv',
      }),
    ).toBe('download 12  complete  2.0 KB\n/dl/report.csv');
    expect(formatHuman('download.wait', { id: 3, state: 'interrupted', error: 'NETWORK_FAILED' })).toBe(
      'download 3  interrupted\nerror: NETWORK_FAILED',
    );
  });

  it('shows an action result and its warning', () => {
    expect(formatHuman('el.type', { ok: true, locator: null, driver: 'cdp' })).toBe('ok (cdp)');
    expect(
      formatHuman('el.type', { ok: true, locator: null, driver: 'cdp', warning: 'not a text field' }),
    ).toBe('ok (cdp)\nwarning: not a text field');
  });

  it('formats tab lists as tables and single tabs as a line', () => {
    const tab = { id: 7, title: 'T', url: 'https://t/', status: 'complete', groupId: 2, current: true };
    const table = formatHuman('tab.list', { tabs: [tab] });
    expect(table.split('\n')[0]).toMatch(/^\s+TAB\s+GROUP\s+STATUS\s+TITLE\s+URL$/);
    expect(table.split('\n')[1]).toMatch(/^\*\s+7\s+2\s+complete\s+T\s+https:\/\/t\/$/);
    expect(formatHuman('tab.list', { tabs: [] })).toBe('No controlled tabs.');
    expect(formatHuman('tab.open', tab)).toBe('tab 7 (current)  complete  T\nhttps://t/');
  });

  it('prints text results verbatim with a truncation note', () => {
    expect(formatHuman('page.text', { text: 'abc', length: 3, truncated: false })).toBe('abc');
    expect(formatHuman('page.markdown', { markdown: '# A', truncated: true, length: 3 })).toBe(
      '# A\n[truncated at 3 chars]',
    );
    expect(
      formatHuman('page.text', { text: 'cde', length: 10, offset: 2, nextOffset: 5, truncated: true }),
    ).toBe('cde\n[characters 2-5 of 10; more with --offset 5]');
  });

  it('prints a map outline as is: it explains its own truncation', () => {
    const text =
      '# A — https://a/\n[e1abc] link "x"\n… truncated at 1 elements (use --max, --within or --viewport-only)';
    expect(formatHuman('page.map', { text, count: 1, truncated: true })).toBe(text);
  });

  it('prints script values as raw strings or pretty JSON', () => {
    expect(formatHuman('js.eval', { value: 'Title', type: 'string' })).toBe('Title');
    expect(formatHuman('js.eval', { value: [1, 2], type: 'object' })).toBe('[\n  1,\n  2\n]');
  });

  it('formats groups, browsers, status, batches and captures', () => {
    const groups = formatHuman('group.list', {
      groups: [{ groupId: 1, title: 'Agent', color: 'purple', windowId: 3, tabs: [] }],
      uncontrolled: [{ groupId: 9, title: 'Mine', color: 'red' }],
    });
    expect(groups).toContain('group 1  "Agent"  purple  window 3');
    expect(groups).toContain('tabctl group adopt <id>');
    expect(formatHuman('browser.list', { instances: [] })).toContain('tabctl launch');
    expect(
      formatHuman('daemon.status', {
        version: '1',
        pid: 2,
        host: 'h',
        port: 3,
        uptimeMs: 61_000,
        instances: [],
      }),
    ).toContain('up 1m 1s');
    const batch = formatHuman('batch', {
      results: [
        { method: 'tab.reload', ok: true, result: { url: 'u' } },
        { method: 'el.click', ok: false, error: { code: 'E_X', message: 'boom', hint: 'h' } },
      ],
      completed: 2,
      failed: 1,
    });
    expect(batch).toBe(
      '✓ 1 tab.reload  {"url":"u"}\n✗ 2 el.click  E_X: boom\n    hint: h\n2 step(s) run, 1 failed',
    );
    expect(formatHuman('capture.screenshot', { path: '/a.png', width: 10, height: 5, bytes: 2048 })).toBe(
      '/a.png  (10x5, 2.0 KB)',
    );
  });

  it('falls back to a generic key/value view', () => {
    expect(formatGeneric({ a: 1, b: 'x', c: { d: true } })).toBe('a: 1\nb: x\nc: {"d":true}');
    expect(formatGeneric({})).toBe('ok');
    expect(formatGeneric({ rows: [{ a: 1 }, { a: 2 }] })).toBe('rows:\n  A\n  1\n  2');
    expect(formatHuman('tools', [{ name: 'x' }])).toBe('[\n  {\n    "name": "x"\n  }\n]');
  });
});

describe('rawValue', () => {
  it('extracts the meaningful field', () => {
    expect(rawValue({ text: 'hi', length: 2 })).toBe('hi');
    expect(rawValue({ value: 42, type: 'number' })).toBe('42');
    expect(rawValue({ value: 'x', type: 'string' })).toBe('x');
    expect(rawValue({ path: '/a.png', bytes: 3 })).toBe('/a.png');
    expect(rawValue({ tabs: [{ id: 1 }], extra: 1 })).toBe('[{"id":1}]');
    expect(rawValue({ a: 1, b: 2 })).toBe('{"a":1,"b":2}');
    expect(rawValue('plain')).toBe('plain');
  });
});

describe('tables', () => {
  it('aligns columns and fits the last one into the width', () => {
    const out = renderTable(
      [{ n: 1, s: 'a'.repeat(50) }],
      [
        { header: 'N', get: (r) => r.n, align: 'right' },
        { header: 'TEXT', get: (r) => r.s },
      ],
      30,
    );
    const [, row] = out.split('\n');
    expect(row?.length).toBeLessThanOrEqual(30);
    expect(row?.endsWith('…')).toBe(true);
    expect(truncate('abcdef', 4)).toBe('abc…');
  });
});
