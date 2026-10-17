import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COMMANDS, daemonProofInput, extensionProofInput } from '@tabctl/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isExtensionOrigin, TokenAuthenticator } from '../src/auth.js';
import { FileConfigStore } from '../src/config-store.js';
import { buildContainer } from '../src/container.js';
import { FanoutEventBus, matchesEvent } from '../src/events.js';
import { DefaultInstanceRegistry } from '../src/instances.js';
import { JsonLogger, MemoryLogSink } from '../src/logger.js';
import { parseDaemonArgs } from '../src/main.js';
import { isLoopback, resolveOptions } from '../src/options.js';
import { PidLock, probePid, readPidFile } from '../src/pid-lock.js';
import { FileScriptLibrary } from '../src/scripts.js';
import { closest } from '../src/suggest.js';
import { ensureTokenFile } from '../src/token-store.js';
import { HANDLER_TABLE } from '../src/tokens.js';
import { clientSession, extSession, fake, memoryConfig, memoryLogger } from './fakes.js';
import { hmacHex } from './helpers.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tabctld-unit-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('composition root', () => {
  it('implements every daemon-executed command of the registry, and nothing else', () => {
    const options = resolveOptions({ configDir: dir, env: {}, logLevel: 'silent' }, {});
    const table = buildContainer(options).resolve(HANDLER_TABLE);
    const daemonMethods = COMMANDS.filter((c) => c.executor === 'daemon').map((c) => c.method);
    expect([...table.keys()].sort()).toEqual(daemonMethods.sort());
  });
});

describe('options', () => {
  it('resolves option > env > config > default', () => {
    expect(resolveOptions({ env: {} }, {})).toMatchObject({
      host: '127.0.0.1',
      port: 47321,
      logLevel: 'info',
    });
    expect(resolveOptions({ env: {} }, { port: 1, logLevel: 'warn' })).toMatchObject({
      port: 1,
      logLevel: 'warn',
    });
    expect(
      resolveOptions({ env: { TABCTL_PORT: '2', TABCTL_LOG_LEVEL: 'debug' } }, { port: 1, logLevel: 'warn' }),
    ).toMatchObject({ port: 2, logLevel: 'debug' });
    expect(resolveOptions({ port: 3, env: { TABCTL_PORT: '2' } }, { port: 1 })).toMatchObject({ port: 3 });
    expect(resolveOptions({ configDir: '/x', env: {} }, {}).paths.token).toBe('/x/token');
    expect(resolveOptions({ env: { XDG_CONFIG_HOME: '/xdg' } }, {}).paths.dir).toBe('/xdg/tabctl');
  });

  it('requires extension pairing by default; only loopback daemons may opt out', () => {
    expect(resolveOptions({ env: {} }, {}).requireExtensionToken).toBe(true);
    expect(resolveOptions({ env: {} }, { requireExtensionToken: false }).requireExtensionToken).toBe(false);
    expect(
      resolveOptions({ host: '0.0.0.0', env: {} }, { requireExtensionToken: false }).requireExtensionToken,
    ).toBe(true);
    expect(resolveOptions({ env: {} }, { requireExtensionToken: true }).requireExtensionToken).toBe(true);
    expect(['127.0.0.1', '127.1.2.3', 'localhost', '::1'].every(isLoopback)).toBe(true);
    expect(isLoopback('10.0.0.1')).toBe(false);
  });

  it('allows an unencrypted remote bind only on request (option or config)', () => {
    expect(resolveOptions({ env: {} }, {}).insecureRemote).toBe(false);
    expect(resolveOptions({ env: {} }, { insecureRemote: true }).insecureRemote).toBe(true);
    expect(resolveOptions({ insecureRemote: false, env: {} }, { insecureRemote: true }).insecureRemote).toBe(
      false,
    );
    expect(parseDaemonArgs(['--host', '0.0.0.0', '--insecure-remote'])).toEqual({
      kind: 'run',
      options: { handleSignals: true, host: '0.0.0.0', insecureRemote: true },
    });
  });

  it('parses tabctld arguments', () => {
    expect(parseDaemonArgs(['--port', '0', '--host', '::1', '--foreground', '--log-level', 'debug'])).toEqual(
      {
        kind: 'run',
        options: { handleSignals: true, port: 0, host: '::1', logToStderr: true, logLevel: 'debug' },
      },
    );
    expect(parseDaemonArgs(['-h'])).toEqual({ kind: 'help' });
    expect(parseDaemonArgs(['--version'])).toEqual({ kind: 'version' });
    expect(() => parseDaemonArgs(['--port', 'x'])).toThrow(/Invalid --port/);
    expect(() => parseDaemonArgs(['--log-level', 'loud'])).toThrow(/log-level/);
    expect(() => parseDaemonArgs(['--nope'])).toThrow();
  });
});

describe('auth', () => {
  const auth = new TokenAuthenticator('secret-token-123456', false);

  it('classifies origins', () => {
    expect(isExtensionOrigin('chrome-extension://abcdef')).toBe(true);
    expect(isExtensionOrigin('moz-extension://1234-5678/')).toBe(true);
    expect(isExtensionOrigin('https://chrome-extension.com')).toBe(false);
    expect(auth.checkOrigin('client', undefined)).toBeUndefined();
    expect(auth.checkOrigin('client', 'https://a.test')?.code).toBe('E_UNAUTHORIZED');
    expect(auth.checkOrigin('client', 'null')?.code).toBe('E_UNAUTHORIZED');
    expect(auth.checkOrigin('extension', undefined)?.code).toBe('E_UNAUTHORIZED');
    expect(auth.checkOrigin('extension', 'chrome-extension://x')).toBeUndefined();
  });

  it('checks tokens in constant time per length', () => {
    expect(auth.checkToken('client', 'secret-token-123456')).toBeUndefined();
    expect(auth.checkToken('client', 'secret-token-12345')?.code).toBe('E_UNAUTHORIZED');
    expect(auth.checkToken('client', undefined)?.message).toBe('Missing token');
    // Extensions never authenticate with the raw token.
    expect(auth.checkToken('extension', 'secret-token-123456')?.code).toBe('E_UNAUTHORIZED');
  });

  it('verifies extension proofs and signs its own (mutual HMAC pairing)', () => {
    const token = 'secret-token-123456';
    const strict = new TokenAuthenticator(token, true);
    const challenge = strict.challenge();
    expect(challenge).toMatch(/^[0-9a-f]{64}$/);
    expect(strict.challenge()).not.toBe(challenge);
    const nonce = 'b'.repeat(64);
    const proof = hmacHex(token, extensionProofInput(challenge, nonce));
    expect(strict.checkExtension(challenge, { nonce, proof })).toBeUndefined();
    expect(strict.checkExtension(strict.challenge(), { nonce, proof })?.code).toBe('E_UNAUTHORIZED'); // replay
    expect(strict.checkExtension(challenge, { nonce: 'c'.repeat(64), proof })?.code).toBe('E_UNAUTHORIZED');
    expect(strict.checkExtension(challenge, { nonce: 'short', proof })?.code).toBe('E_UNAUTHORIZED');
    expect(strict.checkExtension(challenge, {})?.hint).toMatch(/Pairing token/);
    // Optional pairing accepts no proof, never a wrong one.
    expect(auth.checkExtension(challenge, { nonce })).toBeUndefined();
    expect(auth.checkExtension(challenge, { nonce, proof: 'x' })?.code).toBe('E_UNAUTHORIZED');
    expect(strict.daemonProof(nonce, challenge)).toBe(hmacHex(token, daemonProofInput(nonce, challenge)));
    expect(strict.daemonProof(nonce, challenge)).not.toBe(proof);
  });
});

describe('token file', () => {
  it('creates a 64-hex-char token with mode 0600 once', () => {
    const path = join(dir, 'nested', 'token');
    const token = ensureTokenFile(path);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, 'nested')).mode & 0o777).toBe(0o700);
    expect(ensureTokenFile(path)).toBe(token);
  });

  it('regenerates an unusable token', () => {
    const path = join(dir, 'token');
    writeFileSync(path, 'short\n');
    expect(ensureTokenFile(path)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('pid lock', () => {
  it('is exclusive while the owner lives and taken over when stale', () => {
    const path = join(dir, 'daemon.pid');
    const lock = new PidLock(path);
    lock.acquire();
    lock.update({ port: 1234, host: '127.0.0.1' });
    expect(readPidFile(path)).toMatchObject({ pid: process.pid, port: 1234 });
    expect(() => new PidLock(path).acquire()).toThrow(/already running \(pid \d+, port 1234\)/);
    lock.release();
    expect(existsSync(path)).toBe(false);
    writeFileSync(path, JSON.stringify({ pid: 2 ** 22 + 12345 })); // no such process
    const next = new PidLock(path);
    next.acquire();
    expect(readPidFile(path)?.pid).toBe(process.pid);
    next.release();
  });

  it('takes over a pid file whose pid now belongs to another process (or to this one)', async () => {
    const path = join(dir, 'daemon.pid');
    // A previous incarnation of this very process (same pid after a container restart).
    writeFileSync(path, JSON.stringify({ pid: process.pid, port: 1 }));
    const own = new PidLock(path);
    own.acquire();
    own.release();
    // pid 1 / a live unrelated process: alive, but not the daemon that wrote the file.
    const sleeper = spawn('sleep', ['30'], { stdio: 'ignore' });
    try {
      for (const pid of [1, sleeper.pid as number]) {
        writeFileSync(path, JSON.stringify({ pid, port: 38163 }));
        const lock = new PidLock(path);
        lock.acquire();
        expect(readPidFile(path)?.pid).toBe(process.pid);
        lock.release();
      }
      // The recorded start time decides when the command line is not enough.
      const probe = probePid(sleeper.pid as number);
      expect(probe.alive).toBe(true);
      if (probe.startTime !== undefined) {
        writeFileSync(path, JSON.stringify({ pid: sleeper.pid, startTime: probe.startTime }));
        expect(() => new PidLock(path).acquire()).toThrow(/already running/);
        writeFileSync(path, JSON.stringify({ pid: sleeper.pid, startTime: '1' }));
        const lock = new PidLock(path);
        lock.acquire();
        lock.release();
      }
    } finally {
      sleeper.kill();
    }
  });

  it('records its start time and names the pid file in the refusal hint', () => {
    const path = join(dir, 'daemon.pid');
    const lock = new PidLock(path);
    lock.acquire();
    if (process.platform === 'linux') expect(readPidFile(path)?.startTime).toMatch(/^\d+$/);
    try {
      new PidLock(path).acquire();
      expect.unreachable();
    } catch (error) {
      expect((error as { hint?: string }).hint).toContain(path);
    } finally {
      lock.release();
    }
  });
});

describe('config store', () => {
  it('persists patches atomically and keeps external edits', async () => {
    const path = join(dir, 'config.json');
    const store = new FileConfigStore(path);
    await store.update({ defaultInstance: 'work' });
    writeFileSync(path, JSON.stringify({ defaultInstance: 'work', port: 4000 }));
    await store.update({ logLevel: 'debug' });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      defaultInstance: 'work',
      port: 4000,
      logLevel: 'debug',
    });
    await store.update({ defaultInstance: undefined });
    expect(store.get()).toEqual({ port: 4000, logLevel: 'debug' });
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('tolerates a malformed file', () => {
    const path = join(dir, 'config.json');
    writeFileSync(path, '{nope');
    expect(new FileConfigStore(path).get()).toEqual({});
  });
});

describe('script library', () => {
  it('round-trips code and descriptions', async () => {
    const lib = new FileScriptLibrary(join(dir, 'scripts'));
    expect(await lib.list()).toEqual([]);
    await lib.save('a.b-c_1', 'return 1;', '  multi\nline  ');
    expect(await lib.get('a.b-c_1')).toMatchObject({ code: 'return 1;', description: 'multi line' });
    await lib.save('a.b-c_1', 'return 2;');
    expect(await lib.get('a.b-c_1')).toEqual({
      name: 'a.b-c_1',
      code: 'return 2;',
      path: join(dir, 'scripts', 'a.b-c_1.js'),
    });
    writeFileSync(join(dir, 'scripts', 'notes.txt'), 'ignored');
    expect((await lib.list()).map((s) => s.name)).toEqual(['a.b-c_1']);
    await expect(lib.get('../x')).rejects.toThrow(/Invalid script name/);
    await lib.delete('a.b-c_1');
    await expect(lib.delete('a.b-c_1')).rejects.toThrow(/No saved script/);
  });
});

describe('instance registry', () => {
  it('selects the only instance by default and errors on none/many', async () => {
    const config = memoryConfig();
    const registry = new DefaultInstanceRegistry(config);
    expect(() => registry.select()).toThrow(/No browser instance/);
    const a = extSession('aaaa-1111', { label: 'Work' });
    registry.add(a);
    expect(registry.select()).toBe(a);
    const b = extSession('bbbb-2222', {
      label: 'b',
      browser: { name: 'firefox', version: '1', engine: 'gecko' },
    });
    registry.add(b);
    expect(() => registry.select()).toThrow(/2 browser instances/);
    expect(registry.defaultInstance()).toBeUndefined();
    expect(registry.select('work')).toBe(a);
    expect(registry.select('Firefox')).toBe(b);
    expect(registry.select('bbbb')).toBe(b);
    expect(() => registry.select('bbb')).toThrow(/No connected browser instance matches/);
    // The hint names what is connected instead of claiming that nothing is.
    expect(() => registry.select('bbb')).toThrow(
      expect.objectContaining({ hint: expect.stringContaining('Connected: "Work" (chrome, aaaa-1111)') }),
    );
    await registry.pin('firefox');
    expect(registry.select()).toBe(b);
    expect(registry.select('auto')).toBe(b);
    expect(registry.remove(extSession('bbbb-2222'))).toBe(false);
    expect(registry.remove(b)).toBe(true);
  });

  it('reports ambiguous labels', () => {
    const registry = new DefaultInstanceRegistry(memoryConfig());
    registry.add(extSession('x-1', { label: 'same' }));
    registry.add(extSession('x-2', { label: 'same' }));
    expect(() => registry.select('same')).toThrow(/matches 2 browser instances/);
  });
});

describe('event bus', () => {
  it('matches names, prefixes and instances', () => {
    expect(matchesEvent({ patterns: [], instanceId: undefined }, 'tab.created', 'i')).toBe(true);
    expect(matchesEvent({ patterns: ['tab.'], instanceId: undefined }, 'tab.created', 'i')).toBe(true);
    expect(matchesEvent({ patterns: ['tab.'], instanceId: undefined }, 'tabs.x', 'i')).toBe(false);
    expect(matchesEvent({ patterns: ['tab.created'], instanceId: 'j' }, 'tab.created', 'i')).toBe(false);
  });

  it('serializes once and skips slow subscribers', () => {
    const { log, sink } = memoryLogger();
    const bus = new FanoutEventBus(log);
    const fast = clientSession();
    const slow = clientSession();
    bus.subscribe(fast, { patterns: [], instanceId: undefined });
    bus.subscribe(slow, { patterns: [], instanceId: undefined });
    fake(slow.conn).bufferedAmount = 64 * 1024 * 1024;
    bus.publish('tab.created', 'i', { tabId: 1 });
    expect(fake(fast.conn).sent).toEqual([
      '{"t":"evt","event":"tab.created","instanceId":"i","data":{"tabId":1}}',
    ]);
    expect(fake(slow.conn).sent).toEqual([]);
    expect(sink.entries()[0]).toMatchObject({ level: 'warn', msg: 'dropping event for slow subscriber' });
    bus.unsubscribeAll(fast);
    expect(bus.subscriberCount).toBe(1);
  });
});

describe('logger', () => {
  it('filters by level and serializes errors', () => {
    const sink = new MemoryLogSink();
    const log = new JsonLogger('info', [sink]);
    log.debug('hidden');
    log.error('failed', { error: new Error('boom'), n: 1 });
    expect(log.enabled('debug')).toBe(false);
    const [entry] = sink.entries();
    expect(entry).toMatchObject({
      level: 'error',
      msg: 'failed',
      n: 1,
      error: { name: 'Error', message: 'boom' },
    });
    expect(sink.lines).toHaveLength(1);
    expect(new JsonLogger('debug', []).enabled('error')).toBe(false);
  });
});

describe('suggestions', () => {
  it('finds close method names only', () => {
    const names = COMMANDS.map((c) => c.method);
    expect(closest('tab.opne', names)).toBe('tab.open');
    expect(closest('el.clck', names)).toBe('el.click');
    expect(closest('totally.different', names)).toBeUndefined();
  });
});
