import { daemonProofInput, encodeFrame, extensionProofInput, TABCTL_VERSION } from '@tabctl/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TokenAuthenticator } from '../src/auth.js';
import { CloseCode } from '../src/connection.js';
import { FanoutEventBus } from '../src/events.js';
import { buildHandlerTable, DaemonHandlers } from '../src/handlers/index.js';
import { DefaultConnectionHub, parseInstanceInfo } from '../src/hub.js';
import { DefaultInstanceRegistry } from '../src/instances.js';
import { DefaultRouter } from '../src/router.js';
import { DeferredShutdown } from '../src/runtime.js';
import { FakeConnection, info, memoryConfig, memoryLogger } from './fakes.js';
import { hmacHex } from './helpers.js';

const TOKEN = 'a'.repeat(64);

const setup = (requireExtensionToken = false) => {
  const { log } = memoryLogger();
  const instances = new DefaultInstanceRegistry(memoryConfig());
  const events = new FanoutEventBus(log);
  const handlers = buildHandlerTable([
    new DaemonHandlers(
      { pid: 1, startedAt: 0, host: '127.0.0.1', port: 1 },
      instances,
      events,
      new DeferredShutdown(),
    ),
  ]);
  const router = new DefaultRouter(instances, handlers, log, { defaultTimeoutMs: 1_000 });
  const hub = new DefaultConnectionHub(
    new TokenAuthenticator(TOKEN, requireExtensionToken),
    instances,
    router,
    events,
    log,
    { handshakeTimeoutMs: 100 },
  );
  /** Answers the daemon's challenge; with `token`, proves it knows it (HMAC) like the extension. */
  const connectExt = (id: string, token?: string) => {
    const conn = new FakeConnection();
    hub.open(conn, 'extension');
    const challenge = conn.frames()[0] as { t: string; nonce: string };
    expect(challenge.t).toBe('challenge');
    const nonce = 'e'.repeat(64);
    const proof = token ? { proof: hmacHex(token, extensionProofInput(challenge.nonce, nonce)) } : {};
    hub.message(
      conn,
      encodeFrame({ t: 'hello', v: 1, role: 'extension', instance: info(id), nonce, ...proof }),
    );
    return conn;
  };
  const connectClient = () => {
    const conn = new FakeConnection();
    hub.open(conn, 'client');
    hub.message(conn, encodeFrame({ t: 'hello', v: 1, role: 'client', token: TOKEN }));
    return conn;
  };
  return { hub, instances, events, router, connectExt, connectClient };
};

describe('DefaultConnectionHub', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('welcomes clients and extensions', () => {
    const { connectClient, connectExt, instances } = setup();
    expect(connectClient().last()).toEqual({ t: 'welcome', v: 1, daemonVersion: TABCTL_VERSION });
    const ext = connectExt('i-1');
    const challenge = ext.frames()[0] as { nonce: string };
    expect(ext.last()).toEqual({
      t: 'welcome',
      v: 1,
      daemonVersion: TABCTL_VERSION,
      instanceId: 'i-1',
      proof: hmacHex(TOKEN, daemonProofInput('e'.repeat(64), challenge.nonce)),
    });
    expect(instances.size).toBe(1);
  });

  it('times out silent connections', () => {
    const { hub } = setup();
    const conn = new FakeConnection();
    hub.open(conn, 'client');
    vi.advanceTimersByTime(100);
    expect(conn.closed?.code).toBe(CloseCode.HandshakeTimeout);
    expect(hub.connectionCount).toBe(0);
  });

  it('rejects requests sent before hello', () => {
    const { hub } = setup();
    const conn = new FakeConnection();
    hub.open(conn, 'client');
    hub.message(conn, encodeFrame({ t: 'req', id: '1', method: 'daemon.status' }));
    expect(conn.last()).toMatchObject({ t: 'res', id: 'hello', ok: false, error: { code: 'E_BAD_REQUEST' } });
    expect(conn.closed?.code).toBe(CloseCode.BadRequest);
  });

  it('requires a pairing proof from extensions when configured, and never accepts a wrong one', () => {
    expect(setup(false).connectExt('i-1').closed).toBeUndefined();
    expect(setup(false).connectExt('i-1', 'wrong').closed?.code).toBe(CloseCode.Unauthorized);
    const strict = setup(true);
    const denied = strict.connectExt('i-1');
    expect(denied.closed?.code).toBe(CloseCode.Unauthorized);
    expect(strict.instances.size).toBe(0);
    expect(strict.connectExt('i-2', 'wrong').closed?.code).toBe(CloseCode.Unauthorized);
    expect(strict.connectExt('i-3', TOKEN).closed).toBeUndefined();
  });

  it('replaces a stale connection of the same instance and keeps the new one on close of the old', () => {
    const { hub, connectExt, instances } = setup();
    const first = connectExt('i-1');
    const second = connectExt('i-1');
    expect(first.closed?.code).toBe(CloseCode.Replaced);
    hub.closed(first); // the late close event of the old socket
    expect(instances.list().map((s) => s.conn)).toEqual([second]);
  });

  it('publishes instance events to subscribers and answers pings', async () => {
    const { hub, connectClient, connectExt } = setup();
    const client = connectClient();
    hub.message(
      client,
      encodeFrame({ t: 'req', id: 's', method: 'events.subscribe', params: { events: ['instance.'] } }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(client.last()).toEqual({ t: 'res', id: 's', ok: true, result: { subscribed: ['instance.'] } });
    const ext = connectExt('i-9');
    expect(client.last()).toMatchObject({ t: 'evt', event: 'instance.connected', instanceId: 'i-9' });
    hub.message(ext, encodeFrame({ t: 'evt', event: 'tab.created', data: {} }));
    hub.message(ext, encodeFrame({ t: 'ping', ts: 5 }));
    expect(ext.last()).toEqual({ t: 'pong', ts: 5 });
    hub.closed(ext);
    expect(client.last()).toEqual({
      t: 'evt',
      event: 'instance.disconnected',
      instanceId: 'i-9',
      data: { instanceId: 'i-9' },
    });
    expect(hub.connectionCount).toBe(1);
  });

  it('closeAll closes every connection', () => {
    const { hub, connectClient, connectExt } = setup();
    const a = connectClient();
    const b = connectExt('i-1');
    hub.closeAll(CloseCode.GoingAway, 'bye');
    expect([a.closed?.code, b.closed?.code]).toEqual([1001, 1001]);
    expect(hub.connectionCount).toBe(0);
  });
});

describe('parseInstanceInfo', () => {
  it('applies defaults and falls back to the browser name as label', () => {
    expect(parseInstanceInfo({ instanceId: 'x', browser: { name: 'vivaldi', engine: 'chromium' } })).toEqual({
      instanceId: 'x',
      label: 'vivaldi',
      browser: { name: 'vivaldi', version: '', engine: 'chromium' },
      extensionVersion: '',
      capabilities: [],
    });
  });

  it('rejects incomplete info', () => {
    expect(() => parseInstanceInfo(undefined)).toThrow(/instanceId/);
    expect(() => parseInstanceInfo({ instanceId: 'x', browser: { name: 'a', engine: 'webkit' } })).toThrow(
      /engine/,
    );
  });
});
