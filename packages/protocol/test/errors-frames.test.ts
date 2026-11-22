import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PORT,
  daemonProofInput,
  decodeFrame,
  ENV,
  ErrorCode,
  EXIT_CODES,
  encodeFrame,
  errorResponse,
  exitCodeFor,
  extensionProofInput,
  type Frame,
  isErrorCode,
  isGroupName,
  isPairingNonce,
  isPidFileOwnerRunning,
  isTabctlError,
  namedGroupTitle,
  normalizeUrl,
  okResponse,
  procStatStartTime,
  resolveConfigPaths,
  TABCTL_VERSION,
  TabctlError,
} from '../src/index.js';

describe('error codes', () => {
  it('maps every code to the exit code of SPEC §2', () => {
    expect(EXIT_CODES).toEqual({
      E_INTERNAL: 1,
      E_BAD_REQUEST: 2,
      E_UNKNOWN_METHOD: 2,
      E_INVALID_PARAMS: 2,
      E_UNAUTHORIZED: 3,
      E_NO_BROWSER: 4,
      E_AMBIGUOUS_BROWSER: 4,
      E_BROWSER_DISCONNECTED: 4,
      E_NO_GROUP: 5,
      E_TAB_NOT_CONTROLLED: 5,
      E_TAB_NOT_FOUND: 5,
      E_REF_NOT_FOUND: 6,
      E_ELEMENT_NOT_FOUND: 6,
      E_ELEMENT_NOT_INTERACTABLE: 6,
      E_TIMEOUT: 7,
      E_NAVIGATION: 8,
      E_SCRIPT_ERROR: 9,
      E_UNSUPPORTED: 10,
      E_PERMISSION: 11,
      E_DAEMON_UNAVAILABLE: 12,
      E_DIALOG_OPEN: 13,
    });
    for (const code of Object.values(ErrorCode)) expect(EXIT_CODES[code]).toBeGreaterThan(0);
    expect(exitCodeFor('E_TIMEOUT')).toBe(7);
    expect(exitCodeFor('E_WHATEVER')).toBe(1);
    expect(isErrorCode('E_TIMEOUT')).toBe(true);
    expect(isErrorCode('nope')).toBe(false);
  });
});

describe('TabctlError', () => {
  it('round-trips through the wire format', () => {
    const err = new TabctlError(ErrorCode.ElementNotFound, 'No element for e9', {
      hint: 'map again',
      data: { ref: 'e9' },
    });
    const wire = err.toWire();
    expect(wire).toEqual({
      code: 'E_ELEMENT_NOT_FOUND',
      message: 'No element for e9',
      hint: 'map again',
      data: { ref: 'e9' },
    });
    const back = TabctlError.fromWire(JSON.parse(JSON.stringify(wire)));
    expect(back).toBeInstanceOf(TabctlError);
    expect(back).toMatchObject({ code: err.code, message: err.message, hint: err.hint, data: err.data });
    expect(back.exitCode).toBe(6);
    expect(isTabctlError(back)).toBe(true);
  });

  it('omits empty fields on the wire and applies default hints', () => {
    expect(new TabctlError(ErrorCode.Timeout, 't').toWire()).toEqual({ code: 'E_TIMEOUT', message: 't' });
    expect(new TabctlError(ErrorCode.RefNotFound, 'gone').hint).toMatch(/tabctl map/);
    expect(new TabctlError(ErrorCode.RefNotFound, 'gone', { hint: 'custom' }).hint).toBe('custom');
  });

  it('maps unknown wire codes to E_INTERNAL', () => {
    const e = TabctlError.fromWire({ code: 'E_FUTURE' as never, message: 'new' });
    expect(e.code).toBe('E_INTERNAL');
    expect(e.message).toBe('new');
  });

  it('wraps arbitrary errors', () => {
    const cause = new Error('boom');
    const wrapped = TabctlError.from(cause);
    expect(wrapped).toMatchObject({ code: 'E_INTERNAL', message: 'boom', cause });
    expect(TabctlError.from('str', ErrorCode.ScriptError)).toMatchObject({
      code: 'E_SCRIPT_ERROR',
      message: 'str',
    });
    const original = new TabctlError(ErrorCode.Timeout, 'x');
    expect(TabctlError.from(original)).toBe(original);
  });
});

describe('frames', () => {
  const valid: Frame[] = [
    { t: 'req', id: '1', method: 'tab.list' },
    { t: 'req', id: '2', method: 'tab.open', params: { url: 'x' }, target: 'chrome', timeoutMs: 1000 },
    { t: 'res', id: '1', ok: true, result: { tabs: [] } },
    { t: 'res', id: '1', ok: false, error: { code: 'E_TIMEOUT', message: 'slow' } },
    { t: 'evt', event: 'tab.created', instanceId: 'i1', data: {} },
    { t: 'hello', v: 1, role: 'client', token: 'abc', client: { name: 'cli', version: '1' } },
    {
      t: 'hello',
      v: 1,
      role: 'extension',
      instance: {
        instanceId: 'i',
        label: 'work',
        browser: { name: 'chrome', version: '156', engine: 'chromium' },
        extensionVersion: '0.1.0',
        capabilities: ['debugger'],
      },
    },
    { t: 'welcome', v: 1, daemonVersion: '0.1.0', instanceId: 'i' },
    { t: 'welcome', v: 1, daemonVersion: '0.1.0', instanceId: 'i', proof: 'ab' },
    { t: 'challenge', v: 1, nonce: 'a'.repeat(64) },
    { t: 'ping', ts: 1 },
    { t: 'pong', ts: 2 },
    { t: 'req', id: '1', method: 'tab.info', group: 'shop' },
    {
      t: 'req',
      id: '1',
      method: 'el.upload',
      files: [{ name: 'a.txt', type: 'text/plain', lastModified: 1, data: 'YQ==' }],
    },
  ];

  it.each(valid)('decodes %j', (frame) => {
    expect(decodeFrame(encodeFrame(frame))).toEqual(frame);
  });

  it.each([
    'not json',
    '[]',
    'null',
    '{"t":"nope"}',
    '{"t":"req","id":1,"method":"x"}',
    '{"t":"req","id":"1"}',
    '{"t":"req","id":"1","method":"x","params":[]}',
    '{"t":"req","id":"1","method":"x","timeoutMs":0}',
    '{"t":"req","id":"1","method":"x","group":""}',
    '{"t":"req","id":"1","method":"x","files":[{"name":"a"}]}',
    '{"t":"req","id":"1","method":"x","files":"a"}',
    '{"t":"req","id":"1","method":"x","group":" padded "}',
    `{"t":"req","id":"1","method":"x","group":"${'g'.repeat(41)}"}`,
    '{"t":"res","id":"1","ok":false}',
    '{"t":"res","id":"1","ok":"yes"}',
    '{"t":"hello","v":2,"role":"client"}',
    '{"t":"hello","v":1,"role":"admin"}',
    '{"t":"welcome","v":1}',
    '{"t":"challenge","v":1}',
    '{"t":"challenge","v":2,"nonce":"x"}',
    '{"t":"evt"}',
    '{"t":"ping"}',
  ])('rejects %s', (text) => {
    expect(decodeFrame(text)).toBeUndefined();
  });

  it('names agent groups', () => {
    expect(isGroupName('shop')).toBe(true);
    expect(isGroupName('a\nb')).toBe(false);
    expect(isGroupName(3)).toBe(false);
    expect(namedGroupTitle('🤖 Agent', 'shop')).toBe('🤖 Agent · shop');
  });

  it('builds responses', () => {
    expect(okResponse('a', 1)).toEqual({ t: 'res', id: 'a', ok: true, result: 1 });
    expect(errorResponse('a', { code: 'E_TIMEOUT', message: 'm' })).toEqual({
      t: 'res',
      id: 'a',
      ok: false,
      error: { code: 'E_TIMEOUT', message: 'm' },
    });
  });
});

describe('constants', () => {
  it('resolves config paths from env and home', () => {
    expect(resolveConfigPaths({}, '/home/u').token).toBe('/home/u/.config/tabctl/token');
    expect(resolveConfigPaths({ XDG_CONFIG_HOME: '/x' }, '/home/u').dir).toBe('/x/tabctl');
    const custom = resolveConfigPaths({ [ENV.configDir]: '/c', XDG_CONFIG_HOME: '/x' }, '/home/u');
    expect(custom).toEqual({
      dir: '/c',
      token: '/c/token',
      config: '/c/config.json',
      scripts: '/c/scripts',
      pid: '/c/daemon.pid',
      log: '/c/daemon.log',
      profiles: '/c/profiles',
    });
    expect(DEFAULT_PORT).toBe(47321);
  });

  it('keeps TABCTL_VERSION in sync with package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    expect(TABCTL_VERSION).toBe(pkg.version);
  });
});

describe('normalizeUrl', () => {
  it.each([
    ['https://example.com', 'https://example.com'],
    ['  http://x.test/a ', 'http://x.test/a'],
    ['about:blank', 'about:blank'],
    ['data:text/html,<p>x</p>', 'data:text/html,<p>x</p>'],
    ['file:///tmp/a.html', 'file:///tmp/a.html'],
    ['chrome://version', 'chrome://version'],
    ['example.com', 'https://example.com'],
    ['example.com:8443/path', 'https://example.com:8443/path'],
    ['localhost:3000/app', 'http://localhost:3000/app'],
    ['localhost', 'http://localhost'],
    ['127.0.0.1:8080', 'http://127.0.0.1:8080'],
  ])('%s -> %s', (input, expected) => {
    expect(normalizeUrl(input)).toBe(expected);
  });
});

describe('pid file owner identity', () => {
  const stat =
    '4242 (tabctld (node) x) S 1 4242 4242 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 1 0 1945853057 1000';
  it('reads the start time even when the command name has spaces and parentheses', () => {
    expect(procStatStartTime(stat)).toBe('1945853057');
    expect(procStatStartTime('garbage')).toBeUndefined();
  });

  it('prefers the start time, then the command line, then liveness', () => {
    expect(isPidFileOwnerRunning({}, { alive: false })).toBe(false);
    expect(isPidFileOwnerRunning({ startTime: '5' }, { alive: true, startTime: '5', cmdline: 'x' })).toBe(
      true,
    );
    expect(
      isPidFileOwnerRunning({ startTime: '5' }, { alive: true, startTime: '6', cmdline: 'tabctld' }),
    ).toBe(false);
    expect(isPidFileOwnerRunning({}, { alive: true, startTime: '6', cmdline: '/sbin/init' })).toBe(false);
    expect(isPidFileOwnerRunning({}, { alive: true, cmdline: 'node /x/dist/tabctld.js --foreground' })).toBe(
      true,
    );
    expect(isPidFileOwnerRunning({}, { alive: true })).toBe(true);
  });
});

describe('pairing proofs', () => {
  it('sign different, ordered inputs for the two directions', () => {
    expect(extensionProofInput('s', 'c')).toBe('tabctl-extension|s|c');
    expect(daemonProofInput('c', 's')).toBe('tabctl-daemon|c|s');
    expect(isPairingNonce('a'.repeat(64))).toBe(true);
    expect(isPairingNonce('A'.repeat(64))).toBe(false);
    expect(isPairingNonce('a'.repeat(63))).toBe(false);
    expect(isPairingNonce(undefined)).toBe(false);
  });
});
