import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openWebSocketChannel, TabctlClient } from '@tabctl/client';
import { type EventFrame, type InstanceInfo, TABCTL_VERSION, TabctlError } from '@tabctl/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createDaemon, readPidFile } from '../src/index.js';
import { ROUTER } from '../src/tokens.js';
import {
  FakeExtension,
  instanceInfo,
  NO_REPLY,
  rawClient,
  startTestDaemon,
  type TestDaemon,
  until,
} from './helpers.js';

const rejection = async (promise: Promise<unknown>): Promise<TabctlError> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(TabctlError);
    return error as TabctlError;
  }
  throw new Error('expected a rejection');
};

describe('tabctld (integration)', () => {
  let t: TestDaemon;
  const exts: FakeExtension[] = [];
  const ext = async (info?: InstanceInfo, options: Parameters<typeof FakeExtension.connect>[2] = {}) => {
    const e = await FakeExtension.connect(t.daemon.url, info, { token: t.daemon.token, ...options });
    exts.push(e);
    return e;
  };

  beforeEach(async () => {
    t = await startTestDaemon();
  });
  afterEach(async () => {
    for (const e of exts.splice(0)) e.socket.terminate();
    await t.cleanup();
  });

  describe('startup', () => {
    it('creates a 0600 token file, a pid file with the bound port, and answers daemon.status', async () => {
      const tokenPath = join(t.dir, 'token');
      expect(readFileSync(tokenPath, 'utf8').trim()).toBe(t.daemon.token);
      expect(t.daemon.token).toMatch(/^[0-9a-f]{64}$/);
      expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
      expect(readPidFile(join(t.dir, 'daemon.pid'))).toMatchObject({ pid: process.pid, port: t.daemon.port });
      const client = await t.client();
      const status = await client.call<Record<string, unknown>>('daemon.status');
      expect(status).toMatchObject({
        version: TABCTL_VERSION,
        protocol: 1,
        pid: process.pid,
        port: t.daemon.port,
        instances: [],
      });
      expect(client.daemonVersion).toBe(TABCTL_VERSION);
    });

    it('refuses a second daemon on the same config directory', async () => {
      const error = await rejection(createDaemon({ port: 0, env: {}, configDir: t.dir, logLevel: 'silent' }));
      expect(error.message).toMatch(/already running/);
    });

    it('refuses an unencrypted non-loopback bind unless asked, and warns when asked', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'tabctld-remote-'));
      try {
        const error = await rejection(
          createDaemon({ host: '0.0.0.0', port: 0, env: {}, configDir: dir, logLevel: 'warn' }),
        );
        expect(error.code).toBe('E_INVALID_PARAMS');
        expect(error.message).toMatch(/Refusing to listen on 0\.0\.0\.0.*clear text/);
        expect(error.hint).toMatch(/ssh -N -L 47321:127\.0\.0\.1:47321/);
        expect(existsSync(join(dir, 'daemon.pid'))).toBe(false);
        const daemon = await createDaemon({
          host: '0.0.0.0',
          port: 0,
          env: {},
          configDir: dir,
          logLevel: 'warn',
          insecureRemote: true,
        });
        expect(daemon.port).toBeGreaterThan(0);
        await daemon.stop();
        const log = readFileSync(join(dir, 'daemon.log'), 'utf8');
        expect(log).toMatch(/"level":"warn".*without encryption \(--insecure-remote\)/);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it('reports a taken port clearly', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'tabctld-port-'));
      try {
        const error = await rejection(
          createDaemon({ port: t.daemon.port, env: {}, configDir: dir, logLevel: 'silent' }),
        );
        expect(error.message).toMatch(/already in use/);
        expect(existsSync(join(dir, 'daemon.pid'))).toBe(false);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it('writes structured JSON log lines', async () => {
      await t.client();
      await until(() => readFileSync(join(t.dir, 'daemon.log'), 'utf8').includes('tabctld started'));
      const first = JSON.parse(readFileSync(join(t.dir, 'daemon.log'), 'utf8').split('\n')[0] as string);
      expect(first).toMatchObject({ level: 'info', msg: 'tabctld started', port: t.daemon.port });
    });
  });

  describe('auth', () => {
    it('rejects a wrong or missing token', async () => {
      expect((await rejection(t.client({ token: 'f'.repeat(64) }))).code).toBe('E_UNAUTHORIZED');
      const raw = await rawClient(t.daemon.url);
      raw.send({ t: 'hello', v: 1, role: 'client' });
      const res = await raw.next();
      expect(res).toMatchObject({ t: 'res', id: 'hello', ok: false, error: { code: 'E_UNAUTHORIZED' } });
      await new Promise((r) => raw.socket.once('close', (code) => r(expect(code).toBe(4401))));
    });

    it('rejects web origins before the upgrade', async () => {
      for (const origin of ['https://evil.example', 'http://localhost:3000', 'null']) {
        await expect(rawClient(t.daemon.url, { origin })).rejects.toThrow(/403/);
      }
      await expect(rawClient(t.daemon.url, { origin: 'chrome-extension://abc' })).resolves.toBeDefined();
      // Rejected upgrades carry a JSON error body that the SDK decodes.
      const viaSdk = await rejection(
        openWebSocketChannel(`${t.daemon.url}/nope`, { connectTimeoutMs: 1000 }),
      );
      expect(viaSdk.code).toBe('E_BAD_REQUEST');
    });

    it('accepts extensions only from extension origins', async () => {
      await expect(
        FakeExtension.connect(t.daemon.url, instanceInfo(), { origin: 'https://x.test' }),
      ).rejects.toThrow(/403/);
      const firefox = await ext(
        instanceInfo({ instanceId: 'ff-1', browser: { name: 'firefox', version: '140', engine: 'gecko' } }),
        {
          origin: 'moz-extension://abc-def',
        },
      );
      expect(firefox.closeInfo).toBeUndefined();
    });

    it('pairs extensions by default with a mutual HMAC proof; the token never travels', async () => {
      // Default: a proof is required. The fake checks the daemon's proof in welcome as well.
      expect((await rejection(FakeExtension.connect(t.daemon.url))).code).toBe('E_UNAUTHORIZED');
      const wrong = await rejection(
        FakeExtension.connect(t.daemon.url, instanceInfo(), { token: 'not-the-token' }),
      );
      expect(wrong).toMatchObject({ code: 'E_UNAUTHORIZED', message: 'Wrong pairing token' });
      expect(
        (await rejection(FakeExtension.connect(t.daemon.url, instanceInfo(), { proof: 'x'.repeat(64) })))
          .code,
      ).toBe('E_UNAUTHORIZED');
      const ok = await ext(instanceInfo({ instanceId: 'paired' }));
      expect(ok.frames[0]).toMatchObject({
        t: 'challenge',
        v: 1,
        nonce: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      expect(ok.frames[1]).toMatchObject({ t: 'welcome', proof: expect.stringMatching(/^[0-9a-f]{64}$/) });

      // An old-style hello carrying the raw token is not accepted as authentication.
      const raw = new WebSocket(`${t.daemon.url}/ext`, { headers: { Origin: 'chrome-extension://test' } });
      const frames: Record<string, unknown>[] = [];
      raw.on('message', (data) => frames.push(JSON.parse(String(data))));
      await new Promise((r) => raw.once('open', r));
      raw.send(
        JSON.stringify({
          t: 'hello',
          v: 1,
          role: 'extension',
          instance: instanceInfo(),
          token: t.daemon.token,
        }),
      );
      expect(await new Promise((r) => raw.once('close', r))).toBe(4401);
      expect(frames.at(-1)).toMatchObject({ t: 'res', ok: false, error: { code: 'E_UNAUTHORIZED' } });

      // Loopback daemons may opt out: then extensions without a token are accepted.
      const relaxed = await startTestDaemon({ requireExtensionToken: false });
      try {
        const e = await FakeExtension.connect(relaxed.daemon.url);
        expect(e.closeInfo).toBeUndefined();
        e.socket.terminate();
      } finally {
        await relaxed.cleanup();
      }
    });

    it('closes connections that never say hello, and rejects bad hellos', async () => {
      const quick = await startTestDaemon({ handshakeTimeoutMs: 50 });
      try {
        const raw = await rawClient(quick.daemon.url);
        const code = await new Promise((r) => raw.socket.once('close', r));
        expect(code).toBe(4408);
        const wrongVersion = await rawClient(quick.daemon.url);
        wrongVersion.send({ t: 'hello', v: 2, role: 'client', token: quick.daemon.token });
        expect(await wrongVersion.next()).toMatchObject({
          error: { code: 'E_BAD_REQUEST', message: expect.stringMatching(/version 2/) },
        });
        const wrongRole = await rawClient(quick.daemon.url);
        wrongRole.send({ t: 'hello', v: 1, role: 'extension', token: quick.daemon.token });
        expect(await wrongRole.next()).toMatchObject({ error: { code: 'E_BAD_REQUEST' } });
      } finally {
        await quick.cleanup();
      }
    });
  });

  describe('routing', () => {
    it('fails with E_NO_BROWSER when no instance is connected', async () => {
      const client = await t.client();
      const error = await rejection(client.call('tab.list'));
      expect(error.code).toBe('E_NO_BROWSER');
      expect(error.hint).toMatch(/tabctl launch/);
    });

    it('forwards validated params (with defaults) under a daemon-side id', async () => {
      const e = await ext();
      e.handler = (req) => ({ echo: req.params, id: req.id });
      const client = await t.client();
      const result = await client.call<{ echo: Record<string, unknown>; id: string }>('tab.open', {
        url: 'https://a.test',
      });
      expect(result.echo).toMatchObject({ url: 'https://a.test', active: false });
      expect(e.requests[0]).toMatchObject({ method: 'tab.open', timeoutMs: expect.any(Number) });
      expect(e.requests[0]).not.toHaveProperty('target');
    });

    it('keeps ids from different clients apart', async () => {
      const e = await ext();
      e.handler = async (req) => {
        await new Promise((r) => setTimeout(r, req.params?.tab === 1 ? 30 : 5));
        return { tab: req.params?.tab };
      };
      const a = await rawClient(t.daemon.url);
      const b = await rawClient(t.daemon.url);
      for (const c of [a, b]) {
        c.send({ t: 'hello', v: 1, role: 'client', token: t.daemon.token });
        expect((await c.next()).t).toBe('welcome');
      }
      a.send({ t: 'req', id: '1', method: 'tab.info', params: { tab: 1 } });
      b.send({ t: 'req', id: '1', method: 'tab.info', params: { tab: 2 } });
      const [ra, rb] = await Promise.all([a.next(), b.next()]);
      expect(ra).toMatchObject({ id: '1', ok: true, result: { tab: 1 } });
      expect(rb).toMatchObject({ id: '1', ok: true, result: { tab: 2 } });
      expect(new Set(e.requests.map((r) => r.id)).size).toBe(2);
      a.socket.close();
      b.socket.close();
    });

    it('validates params and methods before forwarding', async () => {
      const e = await ext();
      const client = await t.client();
      const invalid = await rejection(client.call('tab.open', { url: 5 }));
      expect(invalid.code).toBe('E_INVALID_PARAMS');
      expect(invalid.message).toMatch(/url/);
      const unknown = await rejection(client.call('tab.lst'));
      expect(unknown.code).toBe('E_UNKNOWN_METHOD');
      expect(unknown.hint).toMatch(/tab\.list/);
      const toolName = await rejection(client.call('tab_open'));
      expect(toolName.hint).toMatch(/tab\.open/);
      expect(e.requests).toHaveLength(0);
    });

    it('answers malformed request frames with E_BAD_REQUEST', async () => {
      const raw = await rawClient(t.daemon.url);
      raw.send({ t: 'hello', v: 1, role: 'client', token: t.daemon.token });
      await raw.next();
      raw.send({ t: 'req', id: 'x', method: 7 });
      expect(await raw.next()).toMatchObject({ id: 'x', ok: false, error: { code: 'E_BAD_REQUEST' } });
      raw.send({ t: 'ping', ts: 42 });
      expect(await raw.next()).toEqual({ t: 'pong', ts: 42 });
      raw.socket.close();
    });

    it('passes extension errors through unchanged', async () => {
      const e = await ext();
      e.handler = () => {
        throw new TabctlError('E_ELEMENT_NOT_FOUND', 'no such element', { hint: 'map again' });
      };
      const client = await t.client();
      const error = await rejection(client.call('el.click', { locator: 'e1' }));
      expect(error).toMatchObject({
        code: 'E_ELEMENT_NOT_FOUND',
        message: 'no such element',
        hint: 'map again',
      });
    });

    it('fails commands needing a capability the instance lacks with E_UNSUPPORTED', async () => {
      const e = await ext(instanceInfo({ capabilities: ['scripting'] }));
      const client = await t.client();
      const error = await rejection(client.call('network.har'));
      expect(error.code).toBe('E_UNSUPPORTED');
      expect(error.message).toMatch(/debugger/);
      expect(e.requests).toHaveLength(0);
    });

    it('forwards large responses verbatim with the client id', async () => {
      const e = await ext();
      const big = 'x'.repeat(200_000);
      e.handler = () => ({ data: big, nested: { ok: true } });
      const client = await t.client();
      const [r1, r2] = await Promise.all([
        client.call<{ data: string; nested: unknown }>('capture.screenshot'),
        client.call<{ data: string }>('capture.screenshot'),
      ]);
      expect(r1.data).toBe(big);
      expect(r1.nested).toEqual({ ok: true });
      expect(r2.data.length).toBe(200_000);
    });
  });

  describe('timeouts and disconnects', () => {
    it('times out requests and drops late answers', async () => {
      const e = await ext();
      e.handler = () => NO_REPLY;
      const client = await t.client();
      const started = Date.now();
      const error = await rejection(client.call('tab.info', {}, { timeoutMs: 80 }));
      expect(error.code).toBe('E_TIMEOUT');
      expect(Date.now() - started).toBeLessThan(1_500);
      const router = t.daemon.container.resolve(ROUTER);
      expect(router.pendingCount).toBe(0);
      // A late answer is ignored and the connection keeps working.
      e.sendRaw(JSON.stringify({ t: 'res', id: e.requests[0]?.id, ok: true, result: 1 }));
      e.handler = () => 'fine';
      expect(await client.call('tab.info')).toBe('fine');
    });

    it('stretches the default timeout for commands with their own timeoutMs', async () => {
      const short = await startTestDaemon({ defaultTimeoutMs: 50 });
      try {
        const e = await FakeExtension.connect(short.daemon.url, undefined, { token: short.daemon.token });
        e.handler = async () => {
          await new Promise((r) => setTimeout(r, 150));
          return 'waited';
        };
        const client = await short.client();
        expect(await client.call('wait.selector', { locator: '#x', timeoutMs: 200 })).toBe('waited');
        const error = await rejection(client.call('tab.info'));
        expect(error.code).toBe('E_TIMEOUT');
        e.socket.terminate();
      } finally {
        await short.cleanup();
      }
    });

    it('times out daemon-executed commands too', async () => {
      const client = await t.client();
      const error = await rejection(client.call('wait.time', { ms: 5_000 }, { timeoutMs: 50 }));
      expect(error.code).toBe('E_TIMEOUT');
      expect(await client.call('wait.time', { ms: 10 })).toEqual({ waitedMs: 10 });
    });

    it('fails pending requests with E_BROWSER_DISCONNECTED when the instance goes away', async () => {
      const e = await ext();
      e.handler = () => NO_REPLY;
      const client = await t.client();
      const events = await client.subscribe(['instance.']);
      const pending = rejection(client.call('tab.info'));
      await until(() => e.requests.length === 1);
      e.socket.terminate();
      const error = await pending;
      expect(error.code).toBe('E_BROWSER_DISCONNECTED');
      const evt = (await events.next()).value as EventFrame;
      expect(evt).toMatchObject({ event: 'instance.disconnected', instanceId: 'inst-0001' });
      expect(t.daemon.container.resolve(ROUTER).pendingCount).toBe(0);
    });

    it('abandons requests of a client that disconnects', async () => {
      const e = await ext();
      e.handler = () => NO_REPLY;
      const client = await t.client();
      const pending = client.call('tab.info').catch((err: TabctlError) => err);
      await until(() => e.requests.length === 1);
      await client.close();
      expect(((await pending) as TabctlError).code).toBe('E_DAEMON_UNAVAILABLE');
      await until(() => t.daemon.container.resolve(ROUTER).pendingCount === 0);
    });

    it('replaces an older connection of the same instance', async () => {
      const first = await ext();
      first.handler = () => NO_REPLY;
      const client = await t.client();
      const pending = rejection(client.call('tab.info'));
      await until(() => first.requests.length === 1);
      const second = await ext();
      second.handler = () => 'from second';
      expect((await pending).code).toBe('E_BROWSER_DISCONNECTED');
      expect((await first.closed).code).toBe(4409);
      expect(await client.call('tab.info')).toBe('from second');
      const list = await client.call<{ instances: unknown[] }>('browser.list');
      expect(list.instances).toHaveLength(1);
    });

    it('reaps connections that stop answering pings', async () => {
      const fast = await startTestDaemon({ pingIntervalMs: 40 });
      try {
        const e = await FakeExtension.connect(fast.daemon.url, undefined, { token: fast.daemon.token });
        const client = await fast.client();
        // Stop reading from the socket: pongs are never sent.
        (e.socket as unknown as { _socket: { pause(): void } })._socket.pause();
        const deadline = Date.now() + 2_000;
        let count = 1;
        while (count > 0 && Date.now() < deadline) {
          count = (await client.call<{ instances: unknown[] }>('browser.list')).instances.length;
          await new Promise((r) => setTimeout(r, 20));
        }
        expect(count).toBe(0);
        e.socket.terminate();
      } finally {
        await fast.cleanup();
      }
    });
  });

  describe('instances', () => {
    it('selects by id, label, browser name or id prefix and reports ambiguity', async () => {
      const chrome = await ext(instanceInfo({ instanceId: 'chrome-aaaa', label: 'work' }));
      const firefox = await ext(
        instanceInfo({
          instanceId: 'firefox-bbbb',
          label: 'personal',
          browser: { name: 'firefox', version: '140', engine: 'gecko' },
        }),
      );
      chrome.handler = () => 'chrome';
      firefox.handler = () => 'firefox';
      const client = await t.client();
      const ambiguous = await rejection(client.call('tab.list'));
      expect(ambiguous.code).toBe('E_AMBIGUOUS_BROWSER');
      expect(ambiguous.data).toMatchObject({
        candidates: [{ instanceId: 'chrome-aaaa' }, { instanceId: 'firefox-bbbb' }],
      });
      expect(await client.call('tab.list', {}, { target: 'chrome-aaaa' })).toBe('chrome');
      expect(await client.call('tab.list', {}, { target: 'PERSONAL' })).toBe('firefox');
      expect(await client.call('tab.list', {}, { target: 'firefox' })).toBe('firefox');
      expect(await client.call('tab.list', {}, { target: 'chrome-a' })).toBe('chrome');
      expect((await rejection(client.call('tab.list', {}, { target: 'safari' }))).code).toBe('E_NO_BROWSER');
    });

    it('pins a default with browser.use (persisted) and clears it with auto', async () => {
      const chrome = await ext(instanceInfo({ instanceId: 'chrome-aaaa', label: 'work' }));
      await ext(instanceInfo({ instanceId: 'other-cccc', label: 'other' }));
      chrome.handler = () => 'chrome';
      const client = await t.client();
      const used = await client.call<Record<string, unknown>>('browser.use', { selector: 'work' });
      expect(used).toMatchObject({ default: 'work', instance: { instanceId: 'chrome-aaaa' } });
      expect(JSON.parse(readFileSync(join(t.dir, 'config.json'), 'utf8'))).toMatchObject({
        defaultInstance: 'work',
      });
      expect(await client.call('tab.list')).toBe('chrome');
      const list = await client.call<{ instances: { instanceId: string; default: boolean }[] }>(
        'browser.list',
      );
      expect(list.instances.map((i) => [i.instanceId, i.default])).toEqual([
        ['chrome-aaaa', true],
        ['other-cccc', false],
      ]);
      expect(await client.call('daemon.status')).toMatchObject({ defaultInstance: 'work' });
      expect((await rejection(client.call('browser.use', { selector: 'nope' }))).code).toBe('E_NO_BROWSER');
      expect(await client.call('browser.use', { selector: 'auto' })).toEqual({ default: null });
      expect(JSON.parse(readFileSync(join(t.dir, 'config.json'), 'utf8'))).not.toHaveProperty(
        'defaultInstance',
      );
      expect((await rejection(client.call('tab.list'))).code).toBe('E_AMBIGUOUS_BROWSER');
    });

    it('reports a pinned default that is not connected', async () => {
      const client = await t.client();
      await ext(instanceInfo({ instanceId: 'chrome-aaaa', label: 'work' }));
      await client.call('browser.use', { selector: 'work' });
      exts[0]?.socket.terminate();
      await until(() => exts[0]?.closeInfo !== undefined);
      await ext(instanceInfo({ instanceId: 'ff-1111', label: 'ff' }));
      const error = await rejection(client.call('tab.list'));
      expect(error.code).toBe('E_NO_BROWSER');
      expect(error.message).toMatch(/Pinned default browser "work"/);
      expect(error.hint).toMatch(/browser use auto/);
    });

    it('rejects extensions with invalid instance info', async () => {
      const error = await rejection(
        FakeExtension.connect(t.daemon.url, { instanceId: '' } as never, { token: t.daemon.token }),
      );
      expect(error.code).toBe('E_BAD_REQUEST');
    });
  });

  describe('events', () => {
    it('fans out extension events to matching subscribers with the instance id', async () => {
      const client = await t.client();
      const other = await t.client();
      const tabs = await client.subscribe(['tab.']);
      const all = await other.subscribe();
      const e = await ext();
      expect(((await all.next()).value as EventFrame).event).toBe('instance.connected');
      e.emit('console.message', { text: 'hi' });
      e.emit('tab.created', { tabId: 7 });
      const got = (await tabs.next()).value as EventFrame;
      expect(got).toEqual({ t: 'evt', event: 'tab.created', instanceId: 'inst-0001', data: { tabId: 7 } });
      expect(((await all.next()).value as EventFrame).event).toBe('console.message');
      expect(((await all.next()).value as EventFrame).event).toBe('tab.created');
      tabs.close();
      all.close();
    });

    it('filters by instance when subscribing with a target', async () => {
      const a = await ext(instanceInfo({ instanceId: 'aaaa-1', label: 'a' }));
      const b = await ext(instanceInfo({ instanceId: 'bbbb-2', label: 'b' }));
      const client = await t.client();
      const stream = await client.subscribe(['tab.'], { target: 'b' });
      a.emit('tab.created', { tabId: 1 });
      b.emit('tab.created', { tabId: 2 });
      expect(((await stream.next()).value as EventFrame).data).toEqual({ tabId: 2 });
    });
  });

  describe('batch', () => {
    it('runs daemon and extension steps in order and stops on the first error', async () => {
      const e = await ext();
      e.handler = (req) => {
        if (req.method === 'el.click') throw new TabctlError('E_ELEMENT_NOT_FOUND', 'nope');
        return { method: req.method };
      };
      const client = await t.client();
      const result = await client.batch([
        { method: 'tab.navigate', params: { url: 'https://a.test' } },
        { method: 'wait.time', params: { ms: 1 } },
        { method: 'el.click', params: { locator: '#x' } },
        { method: 'page.map' },
      ]);
      expect(result.completed).toBe(3);
      expect(result.failed).toBe(1);
      expect(result.results.map((r) => r.ok)).toEqual([true, true, false]);
      expect(result.results[2]).toMatchObject({ ok: false, error: { code: 'E_ELEMENT_NOT_FOUND' } });
      expect(e.requests.map((r) => r.method)).toEqual(['tab.navigate', 'el.click']);
    });

    it('continues with stopOnError=false and reports invalid steps', async () => {
      const e = await ext();
      e.handler = (req) => req.method;
      const client = await t.client();
      const result = await client.batch(
        [
          { method: 'tab.bogus' },
          { method: 'batch', params: { steps: [{ method: 'tab.list' }] } },
          { method: 'tab.open', params: { url: 1 } },
          { method: 'tab.list' },
        ],
        { stopOnError: false },
      );
      expect(result.results.map((r) => (r.ok ? r.result : r.error.code))).toEqual([
        'E_UNKNOWN_METHOD',
        'E_BAD_REQUEST',
        'E_INVALID_PARAMS',
        'tab.list',
      ]);
      expect(result).toMatchObject({ completed: 4, failed: 3 });
    });

    it('accepts tool names as step methods (MCP and tool-export users only see those)', async () => {
      const e = await ext();
      e.handler = (req) => req.method;
      const client = await t.client();
      const result = await client.batch([
        { method: 'tab_navigate', params: { url: 'https://a.test' } },
        { method: 'page_map' },
        { method: 'wait_time', params: { ms: 1 } },
      ]);
      expect(result).toMatchObject({ completed: 3, failed: 0 });
      expect(result.results.map((r) => r.method)).toEqual(['tab.navigate', 'page.map', 'wait.time']);
      expect(e.requests.map((r) => r.method)).toEqual(['tab.navigate', 'page.map']);
      // Tool names of commands that cannot be steps are refused like their methods.
      const nested = await client.batch([{ method: 'events_subscribe' }]);
      expect(nested.results[0]).toMatchObject({
        method: 'events.subscribe',
        error: { code: 'E_BAD_REQUEST' },
      });
    });

    it('accepts step params as a JSON-encoded object (the Gemini tool export sends those)', async () => {
      const e = await ext();
      e.handler = (req) => req.method;
      const client = await t.client();
      const result = await client.call<{ results: { ok: boolean; error?: { code: string } }[] }>('batch', {
        steps: [
          { method: 'tab_navigate', params: '{"url":"https://a.test"}' },
          { method: 'tab.list', params: '[1]' },
          { method: 'tab.list', params: '{oops' },
        ],
        stopOnError: false,
      });
      expect(result.results.map((r) => (r.ok ? 'ok' : r.error?.code))).toEqual([
        'ok',
        'E_INVALID_PARAMS',
        'E_INVALID_PARAMS',
      ]);
      expect(e.requests[0]).toMatchObject({ method: 'tab.navigate', params: { url: 'https://a.test' } });
    });

    it('routes all steps to the batch target', async () => {
      const a = await ext(instanceInfo({ instanceId: 'aaaa-1', label: 'a' }));
      const b = await ext(instanceInfo({ instanceId: 'bbbb-2', label: 'b' }));
      a.handler = () => 'a';
      b.handler = () => 'b';
      const client = await t.client();
      const result = await client.batch([{ method: 'tab.list' }, { method: 'tab.info' }], { target: 'b' });
      expect(result.results.map((r) => (r.ok ? r.result : null))).toEqual(['b', 'b']);
    });

    it('applies the batch timeout across steps and reports the step that ran out of time', async () => {
      const e = await ext();
      e.handler = () => NO_REPLY;
      const client = await t.client();
      const result = await client.batch([{ method: 'tab.list' }, { method: 'tab.list' }], {
        timeoutMs: 60,
      });
      expect(result).toMatchObject({ completed: 1, failed: 1 });
      expect(result.results[0]).toMatchObject({
        method: 'tab.list',
        ok: false,
        error: { code: 'E_TIMEOUT' },
      });
      expect(e.requests).toHaveLength(1); // the second step never ran
      await until(() => t.daemon.container.resolve(ROUTER).pendingCount === 0);
    });

    it('keeps the results of the steps that ran when the batch times out', async () => {
      const client = await t.client();
      for (const stopOnError of [true, false]) {
        const result = await client.batch(
          [
            { method: 'wait.time', params: { ms: 100 } },
            { method: 'wait.time', params: { ms: 100 } },
            { method: 'wait.time', params: { ms: 100 } },
          ],
          { timeoutMs: 150, stopOnError },
        );
        expect(result).toMatchObject({ completed: 2, failed: 1 });
        expect(result.results[0]).toEqual({ method: 'wait.time', ok: true, result: { waitedMs: 100 } });
        expect(result.results[1]).toMatchObject({
          method: 'wait.time',
          ok: false,
          error: { code: 'E_TIMEOUT', message: 'batch timed out after 150 ms' },
        });
      }
    });

    it('sizes the default batch budget to the steps own waits', async () => {
      const short = await startTestDaemon({ defaultTimeoutMs: 100 });
      try {
        const e = await FakeExtension.connect(short.daemon.url, undefined, { token: short.daemon.token });
        e.handler = async () => {
          await new Promise((r) => setTimeout(r, 150));
          return 'waited';
        };
        const client = await short.client();
        // Alone, each step gets its own budget + 1 s; in a batch the budget is their sum.
        const result = await client.batch([
          { method: 'wait.time', params: { ms: 250 } },
          { method: 'wait.selector', params: { locator: '#x', timeoutMs: 200 } },
        ]);
        expect(result).toMatchObject({ completed: 2, failed: 0 });
        // Steps without a budget of their own still share the default.
        const quick = await client.batch([{ method: 'tab.info' }]);
        expect(quick.results[0]).toMatchObject({ ok: false, error: { code: 'E_TIMEOUT' } });
        e.socket.terminate();
      } finally {
        await short.cleanup();
      }
    });
  });

  describe('script library', () => {
    it('saves, lists, gets, executes and deletes scripts', async () => {
      const e = await ext();
      e.handler = (req) => ({ ran: req.method, params: req.params });
      const client = await t.client();
      const saved = await client.call<{ path: string; bytes: number }>('script.save', {
        name: 'title',
        code: 'return document.title;',
        description: 'Page title',
      });
      expect(saved).toMatchObject({ name: 'title', bytes: 22 });
      expect(saved.path).toBe(join(t.dir, 'scripts', 'title.js'));
      await client.call('script.save', { name: 'count', code: 'return args.length;' });
      const list = await client.call<{ scripts: { name: string; description?: string }[] }>('script.list');
      expect(list.scripts.map((s) => [s.name, s.description])).toEqual([
        ['count', undefined],
        ['title', 'Page title'],
      ]);
      expect(await client.call('script.get', { name: 'title' })).toMatchObject({
        code: 'return document.title;',
        description: 'Page title',
      });
      const ran = await client.call('script.exec', { name: 'count', args: [1, 2], tab: 5 });
      expect(ran).toEqual({
        ran: 'js.run',
        params: { code: 'return args.length;', args: [1, 2], world: 'main', tab: 5 },
      });
      expect(await client.call('script.delete', { name: 'count' })).toEqual({ deleted: true });
      const missing = await rejection(client.call('script.get', { name: 'count' }));
      expect(missing.code).toBe('E_INVALID_PARAMS');
      expect((await rejection(client.call('script.exec', { name: 'count' }))).code).toBe('E_INVALID_PARAMS');
      expect((await rejection(client.call('script.save', { name: '../evil', code: 'x' }))).code).toBe(
        'E_INVALID_PARAMS',
      );
    });
  });

  describe('meta', () => {
    it('serves schema and tools', async () => {
      const client = await t.client();
      const all = await client.call<{ commands: { method: string }[] }>('schema');
      expect(all.commands.length).toBeGreaterThan(90);
      expect(await client.call('schema', { method: 'el.click' })).toMatchObject({ method: 'el.click' });
      expect((await rejection(client.call('schema', { method: 'el.clik' }))).hint).toMatch(/el\.click/);
      const tools = await client.call<{ name: string }[]>('tools', {
        format: 'anthropic',
        methods: ['tab.'],
      });
      expect(tools.length).toBeGreaterThan(5);
      expect(tools.every((tool) => tool.name.startsWith('tab_'))).toBe(true);
    });
  });

  describe('shutdown', () => {
    it('daemon.stop answers, fails pending requests and removes the pid file', async () => {
      const e = await ext();
      e.handler = () => NO_REPLY;
      const client = await t.client();
      const pending = rejection(client.call('tab.info'));
      await until(() => e.requests.length === 1);
      expect(await client.call('daemon.stop')).toEqual({ stopping: true, pid: process.pid });
      expect((await pending).code).toBe('E_BROWSER_DISCONNECTED');
      await t.daemon.closed;
      expect(existsSync(join(t.dir, 'daemon.pid'))).toBe(false);
      expect((await e.closed).code).toBe(1001);
      await client.closed;
      expect(client.isClosed).toBe(true);
    });
  });
});

describe('TabctlClient against a real daemon', () => {
  it('reports E_DAEMON_UNAVAILABLE when nothing listens', async () => {
    const t = await startTestDaemon();
    const url = t.daemon.url;
    await t.cleanup();
    const error = await rejection(TabctlClient.connect({ url, token: 'x', env: {} }));
    expect(error.code).toBe('E_DAEMON_UNAVAILABLE');
  });
});

describe('tabctld (reconnect grace after start)', () => {
  let t: TestDaemon | undefined;
  const exts: FakeExtension[] = [];
  const ext = async (daemon: TestDaemon, info?: InstanceInfo) => {
    const e = await FakeExtension.connect(daemon.daemon.url, info, { token: daemon.daemon.token });
    exts.push(e);
    return e;
  };
  afterEach(async () => {
    for (const e of exts.splice(0)) e.socket.terminate();
    await t?.cleanup();
    t = undefined;
  });

  it('holds a request until a browser connects to the freshly started daemon', async () => {
    t = await startTestDaemon({ reconnectGraceMs: 5_000 });
    const client = await t.client();
    const started = Date.now();
    const pending = client.call('tab.list');
    await new Promise((r) => setTimeout(r, 150));
    const e = await ext(t, instanceInfo({ instanceId: 'late-1111' }));
    expect(await pending).toEqual({ ok: true });
    expect(e.requests.map((r) => r.method)).toEqual(['tab.list']);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('keeps waiting for the selected instance while others connect, then routes to it', async () => {
    t = await startTestDaemon({ reconnectGraceMs: 5_000 });
    const client = await t.client();
    const pending = client.call('tab.list', {}, { target: 'second' });
    const first = await ext(t, instanceInfo({ instanceId: 'first-1111', label: 'first' }));
    await new Promise((r) => setTimeout(r, 100));
    const second = await ext(t, instanceInfo({ instanceId: 'second-2222', label: 'second' }));
    expect(await pending).toEqual({ ok: true });
    expect(second.requests.map((r) => r.method)).toEqual(['tab.list']);
    expect(first.requests).toHaveLength(0);
  });

  it('answers E_NO_BROWSER when the grace ends without a browser, and at once afterwards', async () => {
    t = await startTestDaemon({ reconnectGraceMs: 400 });
    const client = await t.client();
    const started = Date.now();
    const error = await rejection(client.call('tab.list'));
    expect(error.code).toBe('E_NO_BROWSER');
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    const again = Date.now();
    expect((await rejection(client.call('tab.list'))).code).toBe('E_NO_BROWSER');
    expect(Date.now() - again).toBeLessThan(200);
  });

  it('a request budget shorter than the grace ends the wait with E_NO_BROWSER', async () => {
    t = await startTestDaemon({ reconnectGraceMs: 10_000 });
    const client = await t.client();
    const started = Date.now();
    const error = await rejection(client.call('tab.list', {}, { timeoutMs: 300 }));
    expect(error.code).toBe('E_NO_BROWSER');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('batch steps wait for the browser too', async () => {
    t = await startTestDaemon({ reconnectGraceMs: 5_000 });
    const client = await t.client();
    const pending = client.call<{ completed: number; results: { ok: boolean; result?: unknown }[] }>(
      'batch',
      {
        steps: [{ method: 'tab.list' }],
      },
    );
    await new Promise((r) => setTimeout(r, 150));
    const e = await ext(t);
    const result = await pending;
    expect(result.completed).toBe(1);
    expect(result.results[0]).toMatchObject({ ok: true, result: { ok: true } });
    expect(e.requests.map((r) => r.method)).toEqual(['tab.list']);
  });

  it('a daemon stop fails a waiting request instead of leaving it hanging', async () => {
    t = await startTestDaemon({ reconnectGraceMs: 10_000 });
    const client = await t.client();
    const pending = rejection(client.call('tab.list'));
    await new Promise((r) => setTimeout(r, 100));
    await t.daemon.stop();
    expect(['E_BROWSER_DISCONNECTED', 'E_DAEMON_UNAVAILABLE']).toContain((await pending).code);
  });
});
