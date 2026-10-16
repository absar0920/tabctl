import { describe, expect, it } from 'vitest';
import { base64ImageSize, imageSize } from '../src/background/capture/image.js';
import { compactAxTree, formatAxTree } from '../src/background/devtools/a11y.js';
import { blockedPatterns, planBlock, planUnblock } from '../src/background/devtools/blocking.js';
import {
  atLeast,
  consoleLevel,
  formatArgs,
  fromConsoleApi,
  fromException,
  fromLogEntry,
} from '../src/background/devtools/console-format.js';
import { isValidTimezone } from '../src/background/devtools/emulation.js';
import { buildHar, harTimings } from '../src/background/devtools/har.js';
import { cdpResourceType, NetworkLog, webRequestType } from '../src/background/devtools/network-log.js';
import { RingBuffer } from '../src/background/devtools/ring.js';
import { primitiveResult } from '../src/background/drivers/cdp.js';
import { typingSteps } from '../src/background/drivers/keys.js';
import { cookieUrl, relatedHosts } from '../src/background/handlers/cookies.js';
import { functionBody } from '../src/background/handlers/js.js';
import { actionProblem } from '../src/background/page/actionability.js';
import type { ProbeResult } from '../src/page/protocol.js';
import { base64ByteLength, base64Prefix, bytesToBase64 } from '../src/shared/base64.js';
import { toJsonSafe } from '../src/shared/json-safe.js';

describe('toJsonSafe', () => {
  const safe = (v: unknown, max = 1e6) => JSON.parse(toJsonSafe(v, max).json);

  it('reports the kind of the value', () => {
    expect(toJsonSafe(undefined, 100)).toEqual({ json: 'null', type: 'undefined' });
    expect(toJsonSafe(null, 100).type).toBe('null');
    expect(toJsonSafe([1], 100).type).toBe('array');
    expect(toJsonSafe(new Date(0), 100).type).toBe('date');
    expect(toJsonSafe(new Map(), 100).type).toBe('map');
    expect(toJsonSafe(new TypeError('x'), 1e6).type).toBe('error');
    expect(toJsonSafe(Promise.resolve(), 100).type).toBe('promise');
    expect(toJsonSafe(() => 1, 100).type).toBe('function');
    expect(
      toJsonSafe({ nodeType: 1, nodeName: 'DIV', tagName: 'DIV', id: '', className: '' }, 100).type,
    ).toBe('node');
  });

  it('converts exotic values without throwing', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    const shared = { x: 1 };
    expect(
      safe({
        nan: Number.NaN,
        inf: Number.NEGATIVE_INFINITY,
        big: 12n,
        fn: function named() {},
        sym: Symbol('s'),
        date: new Date(0),
        re: /a+/g,
        map: new Map<unknown, unknown>([
          ['k', 1],
          [2, 'two'],
        ]),
        set: new Set([1, 2]),
        typed: new Uint8Array([1, 2]),
        err: new RangeError('bad'),
        cyclic,
        twice: [shared, shared],
        undef: undefined,
      }),
    ).toMatchObject({
      nan: 'NaN',
      inf: '-Infinity',
      big: '12n',
      fn: '[Function named]',
      sym: 'Symbol(s)',
      date: '1970-01-01T00:00:00.000Z',
      re: '/a+/g',
      map: { k: 1, '2': 'two' },
      set: [1, 2],
      typed: [1, 2],
      err: { name: 'RangeError', message: 'bad' },
      cyclic: { a: 1, self: '[Circular]' },
      twice: [{ x: 1 }, { x: 1 }],
    });
  });

  it('describes DOM-like nodes', () => {
    const el = { nodeType: 1, nodeName: 'BUTTON', tagName: 'BUTTON', id: 'save', className: 'btn primary' };
    expect(safe(el)).toBe('<button#save.btn.primary>');
    expect(safe({ nodeType: 3, nodeName: '#text', data: 'hello' })).toBe('hello');
    expect(safe({ nodeType: 9, nodeName: '#document' })).toBe('#document');
  });

  it('survives throwing getters and honours toJSON', () => {
    const tricky = {
      get boom() {
        throw new Error('nope');
      },
    };
    expect(safe(tricky)).toEqual({ boom: '[Throws: nope]' });
    expect(safe(new URL('https://x.test/a'))).toBe('https://x.test/a');
  });

  it('enforces the size cap', () => {
    expect(() => toJsonSafe('x'.repeat(100), 50)).toThrow(/too large/);
  });

  it('is self-contained (survives toString re-evaluation)', () => {
    const rebuilt = new Function(`return (${toJsonSafe.toString()})`)() as typeof toJsonSafe;
    expect(JSON.parse(rebuilt({ a: [1, { b: 2 }] }, 1000).json)).toEqual({ a: [1, { b: 2 }] });
  });
});

describe('CDP primitives and js.run wrapper', () => {
  it('converts primitive remote objects', () => {
    expect(primitiveResult({ type: 'number', unserializableValue: 'NaN' })).toEqual({
      value: 'NaN',
      type: 'number',
    });
    expect(primitiveResult({ type: 'object', subtype: 'null', value: null })).toEqual({
      value: null,
      type: 'null',
    });
    expect(primitiveResult({ type: 'undefined' })).toEqual({ value: null, type: 'undefined' });
    expect(primitiveResult({ type: 'number', unserializableValue: '-0' })).toEqual({
      value: 0,
      type: 'number',
    });
    expect(primitiveResult({ type: 'string', value: 'x' })).toEqual({ value: 'x', type: 'string' });
  });

  it('wraps js.run code in an async function with args', async () => {
    const expression = functionBody('const [a] = args; return a * 2;', [21]);
    expect(await new Function(`return ${expression}`)()).toBe(42);
  });
});

describe('typingSteps', () => {
  it('maps characters to key presses or raw text', () => {
    const steps = typingSteps('aB\n\tü\r');
    expect(steps.map((s) => ('key' in s ? s.key.key : `text:${s.text}`))).toEqual([
      'a',
      'B',
      'Enter',
      'Tab',
      'text:ü',
    ]);
    expect(steps[1]).toMatchObject({ key: { code: 'KeyB', text: 'B' } });
  });
});

describe('RingBuffer', () => {
  it('keeps the newest entries and counts drops', () => {
    const ring = new RingBuffer<number>(3);
    for (let i = 1; i <= 5; i++) ring.push(i);
    expect(ring.toArray()).toEqual([3, 4, 5]);
    expect(ring.dropped).toBe(2);
    expect(ring.size).toBe(3);
    ring.clear();
    expect(ring.toArray()).toEqual([]);
    expect(ring.dropped).toBe(0);
    expect(() => new RingBuffer(0)).toThrow(RangeError);
  });
});

describe('console formatting', () => {
  it('maps levels and filters by minimum', () => {
    expect(consoleLevel('warning')).toBe('warn');
    expect(consoleLevel('assert')).toBe('error');
    expect(consoleLevel('dir')).toBe('log');
    expect(consoleLevel('verbose')).toBe('debug');
    expect(atLeast('info', 'log')).toBe(true);
    expect(atLeast('log', 'warn')).toBe(false);
    expect(atLeast('debug', undefined)).toBe(true);
  });

  it('formats arguments with previews and printf substitutions', () => {
    expect(
      formatArgs([
        { type: 'string', value: 'n=%d s=%s %c|' },
        { type: 'number', value: 4.7 },
        { type: 'string', value: 'x' },
        { type: 'string', value: 'color: red' },
        {
          type: 'object',
          subtype: 'array',
          preview: { properties: [{ name: '0', type: 'number', value: '1' }], overflow: true },
        },
      ]),
    ).toBe('n=4 s=x | [1, …]');
    expect(
      formatArgs([
        { type: 'object', preview: { properties: [{ name: 'a', type: 'string', value: 'b' }] } },
        { type: 'undefined' },
        { type: 'object', subtype: 'null', value: null },
        { type: 'function', description: 'function f() {}' },
      ]),
    ).toBe('{a: "b"} undefined null function f() {}');
  });

  it('converts console, exception and log events', () => {
    expect(
      fromConsoleApi({
        type: 'warning',
        args: [{ type: 'string', value: 'careful' }],
        timestamp: 1000.4,
        stackTrace: { callFrames: [{ url: 'https://x.test/app.js', lineNumber: 9 }] },
      }),
    ).toEqual({ level: 'warn', text: 'careful', ts: 1000, url: 'https://x.test/app.js', line: 10 });
    expect(
      fromException({
        timestamp: 5,
        exceptionDetails: {
          text: 'Uncaught',
          exception: { type: 'object', description: 'Error: boom' },
          url: 'u',
          lineNumber: 0,
        },
      }),
    ).toEqual({ level: 'error', text: 'Uncaught Error: boom', ts: 5, url: 'u', line: 1 });
    expect(
      fromLogEntry({ entry: { level: 'error', text: 'Failed to load resource', timestamp: 7 } }),
    ).toEqual({
      level: 'error',
      text: 'Failed to load resource',
      ts: 7,
    });
  });
});

describe('NetworkLog', () => {
  const request = (requestId: string, url: string, timestamp: number, extra: object = {}) => ({
    requestId,
    request: { url, method: 'GET', headers: { Accept: '*/*' } },
    timestamp,
    wallTime: 1_700_000_000 + timestamp,
    type: 'Fetch',
    ...extra,
  });

  it('records CDP request lifecycles, redirects and failures', () => {
    const finished: string[] = [];
    const log = new NetworkLog(10, (e) => finished.push(e.id));
    log.requestWillBeSent(request('1', 'https://x.test/old', 1));
    log.requestWillBeSent(
      request('1', 'https://x.test/new', 1.1, {
        redirectResponse: { status: 301, headers: { Location: '/new' }, mimeType: 'text/html' },
      }),
    );
    log.responseReceived({
      requestId: '1',
      type: 'Fetch',
      response: {
        status: 200,
        mimeType: 'application/json',
        headers: { 'content-type': 'application/json' },
        protocol: 'h2',
      },
    });
    expect(log.inflight).toBe(1);
    log.loadingFinished({ requestId: '1', timestamp: 1.35, encodedDataLength: 120 });
    log.requestWillBeSent(request('2', 'https://x.test/broken', 2, { type: 'Script' }));
    log.loadingFailed({
      requestId: '2',
      timestamp: 2.5,
      errorText: 'net::ERR_FAILED',
      blockedReason: 'inspector',
    });
    expect(finished).toEqual(['1.r1', '1', '2']);
    const all = log.read({ failed: false, limit: 10 });
    expect(all.map((r) => [r.id, r.status, r.type, r.durationMs, r.size])).toEqual([
      ['1.r1', 301, 'fetch', 100, 0],
      ['1', 200, 'fetch', 250, 120],
      ['2', null, 'script', 500, 0],
    ]);
    expect(log.read({ failed: true, limit: 10 })).toEqual([
      expect.objectContaining({ id: '2', error: 'blocked:inspector' }),
    ]);
    expect(log.read({ filter: 'NEW', failed: false, limit: 10 }).map((r) => r.id)).toEqual(['1']);
    expect(log.read({ type: 'script', failed: false, limit: 10 })).toHaveLength(1);
    expect(log.read({ failed: false, limit: 1 }).map((r) => r.id)).toEqual(['2']);
  });

  it('records webRequest events', () => {
    const log = new NetworkLog(2);
    log.webRequestStarted({
      requestId: 'a',
      url: 'https://x.test/',
      method: 'GET',
      type: 'main_frame',
      timeStamp: 100,
    });
    log.webRequestCompleted({
      requestId: 'a',
      statusCode: 404,
      timeStamp: 150,
      responseHeaders: [
        { name: 'Content-Type', value: 'text/html; charset=utf-8' },
        { name: 'Content-Length', value: '42' },
      ],
    });
    log.webRequestStarted({
      requestId: 'b',
      url: 'https://x.test/x.js',
      method: 'GET',
      type: 'script',
      timeStamp: 160,
    });
    log.webRequestFailed({ requestId: 'b', error: 'net::ERR_BLOCKED_BY_CLIENT', timeStamp: 170 });
    log.webRequestStarted({
      requestId: 'c',
      url: 'https://x.test/y',
      method: 'POST',
      type: 'xmlhttprequest',
      timeStamp: 180,
    });
    const read = log.read({ failed: false, limit: 10 });
    expect(read.map((r) => [r.id, r.type, r.status, r.failed])).toEqual([
      ['b', 'script', null, true],
      ['c', 'xhr', null, false],
    ]);
    expect(log.dropped).toBe(1);
  });

  it('maps resource types', () => {
    expect(cdpResourceType('XHR')).toBe('xhr');
    expect(cdpResourceType('Ping')).toBe('other');
    expect(cdpResourceType(undefined)).toBe('other');
    expect(webRequestType('sub_frame')).toBe('document');
    expect(webRequestType('csp_report')).toBe('other');
  });
});

describe('HAR export', () => {
  it('builds HAR 1.2 entries with headers, query, bodies and timings', () => {
    const log = new NetworkLog(10);
    log.requestWillBeSent({
      requestId: '7',
      request: {
        url: 'https://x.test/api?q=1&r=two',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        postData: '{"a":1}',
      },
      timestamp: 10,
      wallTime: 1_700_000_000,
      type: 'XHR',
    });
    log.responseReceived({
      requestId: '7',
      response: {
        status: 201,
        statusText: 'Created',
        mimeType: 'application/json',
        headers: { 'Set-Cookie': 'a=1\nb=2' },
        protocol: 'h2',
        remoteIPAddress: '[::1]',
        timing: {
          requestTime: 10,
          dnsStart: 1,
          dnsEnd: 3,
          connectStart: 3,
          connectEnd: 8,
          sslStart: 4,
          sslEnd: 8,
          sendStart: 9,
          sendEnd: 10,
          receiveHeadersEnd: 40,
        },
      },
    });
    const entry = log.loadingFinished({ requestId: '7', timestamp: 10.05, encodedDataLength: 99 });
    if (entry) entry.body = { text: 'eyJvayI6dHJ1ZX0=', base64: true };
    const har = buildHar(log.entries(), { name: 'tabctl', version: '1' }, { name: 'Chrome', version: '156' });
    const e = har.log.entries[0] as Record<string, unknown>;
    expect(har.log).toMatchObject({
      version: '1.2',
      creator: { name: 'tabctl' },
      browser: { name: 'Chrome' },
    });
    expect(e.startedDateTime).toBe('2023-11-14T22:13:20.000Z');
    expect(e.request).toMatchObject({
      method: 'POST',
      httpVersion: 'HTTP/2',
      queryString: [
        { name: 'q', value: '1' },
        { name: 'r', value: 'two' },
      ],
      postData: { mimeType: 'application/json', text: '{"a":1}' },
    });
    expect(e.response).toMatchObject({
      status: 201,
      statusText: 'Created',
      headers: [
        { name: 'Set-Cookie', value: 'a=1' },
        { name: 'Set-Cookie', value: 'b=2' },
      ],
      content: { mimeType: 'application/json', text: 'eyJvayI6dHJ1ZX0=', encoding: 'base64' },
      bodySize: 99,
    });
    expect(e.serverIPAddress).toBe('::1');
    expect(e.timings).toEqual({ blocked: 1, dns: 2, connect: 5, ssl: 4, send: 1, wait: 30, receive: 10 });
    expect(harTimings({ ...(entry as object), timing: undefined, durationMs: 12 } as never)).toMatchObject({
      wait: 12,
      dns: -1,
    });
  });
});

describe('request blocking plans', () => {
  const rules = [
    { id: 3, action: { type: 'block' }, condition: { urlFilter: '*.mp4', tabIds: [1] } },
    { id: 9, action: { type: 'block' }, condition: { urlFilter: 'ads', tabIds: [2] } },
    { id: 4, action: { type: 'allow' }, condition: { urlFilter: 'x', tabIds: [1] } },
  ];
  it('adds only new patterns with fresh ids, scoped to the tab', () => {
    expect(planBlock(rules, 1, ['*.mp4', '||ads.test^', '||ads.test^'])).toEqual([
      {
        id: 10,
        priority: 1,
        action: { type: 'block' },
        condition: { urlFilter: '||ads.test^', tabIds: [1] },
      },
    ]);
    expect(blockedPatterns(rules, 1)).toEqual(['*.mp4']);
  });
  it('removes some or all block rules of a tab', () => {
    expect(planUnblock(rules, 1)).toEqual([3]);
    expect(planUnblock(rules, 1, ['nope'])).toEqual([]);
    expect(planUnblock(rules, 2, ['ads'])).toEqual([9]);
  });
});

describe('accessibility tree compaction', () => {
  const nodes = [
    { nodeId: '1', role: { value: 'RootWebArea' }, name: { value: 'Page' }, childIds: ['2', '5'] },
    { nodeId: '2', parentId: '1', role: { value: 'generic' }, name: { value: '' }, childIds: ['3', '4'] },
    {
      nodeId: '3',
      parentId: '2',
      role: { value: 'button' },
      name: { value: 'Save' },
      properties: [
        { name: 'focused', value: { value: true } },
        { name: 'expanded', value: { value: false } },
      ],
      childIds: ['6'],
    },
    { nodeId: '4', parentId: '2', ignored: true, role: { value: 'none' }, childIds: ['7'] },
    {
      nodeId: '5',
      parentId: '1',
      role: { value: 'heading' },
      name: { value: 'Title' },
      properties: [{ name: 'level', value: { value: 2 } }],
    },
    { nodeId: '6', parentId: '3', role: { value: 'StaticText' }, name: { value: 'Save' } },
    { nodeId: '7', parentId: '4', role: { value: 'textbox' }, name: { value: 'Q' }, value: { value: 'hi' } },
  ];
  it('drops ignored/structural nodes and redundant text, hoisting children', () => {
    const tree = compactAxTree(nodes, { interestingOnly: true });
    expect(formatAxTree(tree)).toBe(
      [
        '- RootWebArea "Page"',
        '  - button "Save" focused collapsed',
        '  - textbox "Q" value="hi"',
        '  - heading "Title" level=2',
      ].join('\n'),
    );
  });
  it('keeps everything but ignored nodes when interestingOnly is false, and limits depth', () => {
    const full = compactAxTree(nodes, { interestingOnly: false });
    expect(formatAxTree(full)).toContain('- generic');
    expect(formatAxTree(full)).toContain('- text "Save"');
    const shallow = compactAxTree(nodes, { interestingOnly: true, maxDepth: 1 });
    expect(shallow[0]?.children).toEqual([]);
  });
});

describe('images and base64', () => {
  const png = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 2, 0, 0, 0, 1,
    44,
  ]);
  it('reads PNG, JPEG and WebP sizes', () => {
    expect(imageSize(png)).toEqual({ width: 512, height: 300 });
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0, 200, 1, 64, 3]);
    expect(imageSize(jpeg)).toEqual({ width: 320, height: 200 });
    const vp8x = new Uint8Array(30);
    vp8x.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58]);
    vp8x.set([99, 0, 0, 49, 0, 0], 24);
    expect(imageSize(vp8x)).toEqual({ width: 100, height: 50 });
    expect(imageSize(new Uint8Array([1, 2, 3]))).toBeUndefined();
  });
  it('encodes and measures base64', () => {
    const b64 = bytesToBase64(png);
    expect(b64).toBe(Buffer.from(png).toString('base64'));
    expect(base64ByteLength(b64)).toBe(png.length);
    expect(base64ByteLength('')).toBe(0);
    expect(Array.from(base64Prefix(b64, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(base64ImageSize(b64)).toEqual({ width: 512, height: 300 });
    expect(base64ImageSize('AAAA')).toEqual({ width: 0, height: 0 });
  });
});

describe('small helpers', () => {
  it('scopes cookies to related hosts and builds removal URLs', () => {
    expect(relatedHosts('www.example.com', 'example.com')).toBe(true);
    expect(relatedHosts('example.com', 'api.example.com')).toBe(true);
    expect(relatedHosts('example.com', 'badexample.com')).toBe(false);
    expect(cookieUrl({ secure: true, domain: '.example.com', path: '/a' })).toBe('https://example.com/a');
    expect(cookieUrl({ secure: false, domain: 'x.test', path: '/' })).toBe('http://x.test/');
  });

  it('validates timezones', () => {
    expect(isValidTimezone('Asia/Tokyo')).toBe(true);
    expect(isValidTimezone('Mars/Base')).toBe(false);
  });

  it('explains why an element is not actionable', () => {
    const probe: ProbeResult = {
      ref: 'e1',
      targetRef: 'e1',
      count: 1,
      tag: 'button',
      visible: true,
      enabled: true,
      editable: false,
      draggable: false,
      rect: { x: 0, y: 0, width: 10, height: 10 },
      point: { x: 5, y: 5 },
      scroll: { x: 0, y: 0 },
    };
    const rect = probe.rect;
    expect(actionProblem(probe, { timeoutMs: 1, stable: true }, rect)).toBe('');
    expect(actionProblem(probe, { timeoutMs: 1, stable: true }, undefined)).toMatch(/not stable/);
    expect(actionProblem({ ...probe, visible: false }, { timeoutMs: 1 }, rect)).toBe('is not visible');
    expect(actionProblem({ ...probe, enabled: false }, { timeoutMs: 1 }, rect)).toBe('is disabled');
    expect(actionProblem({ ...probe, enabled: false }, { timeoutMs: 1, enabled: false }, rect)).toBe('');
    expect(actionProblem(probe, { timeoutMs: 1, editable: true }, rect)).toBe('is not editable');
    expect(actionProblem({ ...probe, covered: 'div#veil' }, { timeoutMs: 1, hitTest: true }, rect)).toBe(
      'is covered by div#veil',
    );
  });
});
