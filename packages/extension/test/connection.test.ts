import { createHmac } from 'node:crypto';
import {
  daemonProofInput,
  extensionProofInput,
  type InstanceInfo,
  type RequestFrame,
} from '@tabctl/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backoff } from '../src/background/connection/backoff.js';
import {
  DaemonConnection,
  LOOPBACK_RETRY_MAX_MS,
  type SocketLike,
} from '../src/background/connection/connection.js';
import { ConnectionWatchdog, WATCHDOG_ALARM } from '../src/background/connection/watchdog.js';
import type { SettingsStore } from '../src/shared/settings-store.js';
import { FakeBrowser } from './fakes/fake-browser.js';
import { settingsFor, silentLogger } from './fakes/helpers.js';

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  closed: { code?: number; reason?: string } | undefined;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  /** Like a browser on a dead peer: close() starts the closing handshake, onclose does not follow. */
  deadPeer = false;
  constructor(readonly url: string) {}
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
    if (this.deadPeer) {
      this.readyState = 2;
      return;
    }
    this.readyState = 3;
    this.onclose?.({ code: code ?? 1000, reason: reason ?? '' });
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  drop(code = 1006, reason = ''): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  last(t: string) {
    return [...this.sent].reverse().find((f) => f.t === t);
  }
}

const INSTANCE: InstanceInfo = {
  instanceId: 'iid-1',
  label: 'test',
  browser: { name: 'Chrome', version: '156', engine: 'chromium' },
  extensionVersion: '0.1.0',
  capabilities: ['tabGroups'],
};

const DAEMON_NONCE = 'd'.repeat(64);
const hmac = (key: string, input: string) => createHmac('sha256', key).update(input).digest('hex');

describe('DaemonConnection', () => {
  let sockets: FakeSocket[];
  let settings: SettingsStore;
  let handled: RequestFrame[];
  let conn: DaemonConnection;
  const flush = () => vi.advanceTimersByTimeAsync(0);
  const socket = () => sockets[sockets.length - 1] as FakeSocket;
  /** WebCrypto settles outside the faked timers: let real event-loop turns pass until `check` holds. */
  const until = async (check: () => boolean) => {
    const deadline = performance.now() + 5_000; // real time (Date is faked)
    while (!check() && performance.now() < deadline) {
      await flush();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    expect(check()).toBe(true);
  };
  /** Plays the daemon's side of the pairing handshake on `s`. */
  const handshake = async (
    s: FakeSocket,
    options: { token?: string; proof?: string; target?: DaemonConnection } = {},
  ) => {
    const target = options.target ?? conn;
    s.receive({ t: 'challenge', v: 1, nonce: DAEMON_NONCE });
    await until(() => s.last('hello') !== undefined);
    const hello = s.last('hello') as { nonce: string };
    const proof =
      options.proof ??
      (options.token ? hmac(options.token, daemonProofInput(hello.nonce, DAEMON_NONCE)) : undefined);
    s.receive({
      t: 'welcome',
      v: 1,
      daemonVersion: '9.9.9',
      instanceId: 'iid-1',
      ...(proof ? { proof } : {}),
    });
    await until(() => target.status().state === 'connected' || s.closed !== undefined);
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    sockets = [];
    handled = [];
    settings = await settingsFor(new FakeBrowser());
    conn = new DaemonConnection(
      settings,
      { get: async () => INSTANCE },
      {
        handle: async (req) => {
          handled.push(req);
          return { t: 'res', id: req.id, ok: true, result: { echo: req.method } };
        },
      },
      (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s;
      },
      silentLogger,
      new Backoff({ baseMs: 100, maxMs: 1000 }, () => 1),
      { pingIntervalMs: 1000, handshakeTimeoutMs: 500 },
    );
  });
  afterEach(() => {
    conn.dispose();
    vi.useRealTimers();
  });

  async function connect() {
    conn.start();
    await flush();
    socket().open();
    await flush();
    const token = settings.get().token;
    await handshake(socket(), token ? { token } : {});
  }

  it('answers the challenge with a proof (never the token) and connects once the daemon proved itself', async () => {
    await settings.update({ token: 'secret' });
    conn.start();
    await flush();
    socket().open();
    await flush();
    expect(socket().sent).toEqual([]); // the daemon speaks first
    await handshake(socket(), { token: 'secret' });
    expect(socket().url).toBe('ws://127.0.0.1:47321/ext');
    const hello = socket().sent[0] as { nonce: string };
    expect(hello).toEqual({
      t: 'hello',
      v: 1,
      role: 'extension',
      instance: INSTANCE,
      nonce: expect.stringMatching(/^[0-9a-f]{64}$/),
      proof: hmac('secret', extensionProofInput(DAEMON_NONCE, hello.nonce)),
    });
    expect(JSON.stringify(socket().sent)).not.toContain('secret');
    expect(conn.status()).toMatchObject({
      state: 'connected',
      daemonVersion: '9.9.9',
      instanceId: 'iid-1',
      daemonVerified: true,
    });
  });

  it('refuses a daemon that cannot prove it knows the token, and serves it nothing', async () => {
    await settings.update({ token: 'secret' });
    conn.start();
    await flush();
    socket().open();
    await flush();
    const s = socket();
    s.receive({ t: 'challenge', v: 1, nonce: DAEMON_NONCE });
    await until(() => s.last('hello') !== undefined);
    s.receive({ t: 'welcome', v: 1, daemonVersion: '6.6.6', proof: 'f'.repeat(64) });
    s.receive({ t: 'req', id: 'steal', method: 'cookies.get', params: {} });
    await until(() => s.closed !== undefined);
    expect(s.closed?.code).toBe(4401);
    expect(handled).toEqual([]);
    expect(s.sent.filter((f) => f.t === 'res')).toEqual([]);
    expect(conn.status()).toMatchObject({
      state: 'waiting',
      lastError: expect.stringMatching(/could not prove/),
    });
  });

  it('refuses a daemon that skips the challenge', async () => {
    await settings.update({ token: 'secret' });
    conn.start();
    await flush();
    socket().open();
    const s = socket();
    s.receive({ t: 'welcome', v: 1, daemonVersion: '6.6.6' });
    s.receive({ t: 'req', id: 'x', method: 'tab.list', params: {} });
    await until(() => s.closed !== undefined);
    expect(handled).toEqual([]);
    expect(s.sent.some((f) => f.t === 'hello')).toBe(false);
  });

  it('serves a request that arrives right behind the welcome once the proof checked out', async () => {
    await settings.update({ token: 'secret' });
    conn.start();
    await flush();
    socket().open();
    const s = socket();
    s.receive({ t: 'challenge', v: 1, nonce: DAEMON_NONCE });
    await until(() => s.last('hello') !== undefined);
    const hello = s.last('hello') as { nonce: string };
    s.receive({
      t: 'welcome',
      v: 1,
      daemonVersion: '9.9.9',
      proof: hmac('secret', daemonProofInput(hello.nonce, DAEMON_NONCE)),
    });
    s.receive({ t: 'req', id: 'early', method: 'tab.list', params: {} });
    await until(() => s.last('res') !== undefined);
    expect(handled.map((r) => r.id)).toEqual(['early']);
  });

  it('without a token it pairs unverified (the daemon must not require pairing)', async () => {
    await connect();
    expect(socket().sent[0]).not.toHaveProperty('proof');
    expect(conn.status()).toMatchObject({ state: 'connected', daemonVerified: false });
  });

  it('serves requests and answers daemon pings', async () => {
    await connect();
    socket().receive({ t: 'req', id: 'a', method: 'tab.list', params: {} });
    await flush();
    expect(handled.map((r) => r.id)).toEqual(['a']);
    expect(socket().last('res')).toEqual({ t: 'res', id: 'a', ok: true, result: { echo: 'tab.list' } });
    socket().receive({ t: 'ping', ts: 5 });
    expect(socket().last('pong')).toEqual({ t: 'pong', ts: 5 });
  });

  it('emits events only while connected, tagged with the instance id', async () => {
    conn.emit('tab.updated', { a: 1 });
    await connect();
    conn.emit('tab.updated', { a: 2 });
    expect(socket().sent.filter((f) => f.t === 'evt')).toEqual([
      { t: 'evt', event: 'tab.updated', instanceId: 'iid-1', data: { a: 2 } },
    ]);
  });

  it('pings every interval and reconnects when the daemon goes silent', async () => {
    await connect();
    await vi.advanceTimersByTimeAsync(1000);
    expect(socket().last('ping')).toBeDefined();
    const first = socket();
    await vi.advanceTimersByTimeAsync(6000);
    expect(first.closed).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000); // t = 8 s: silent for > 2 intervals + 5 s
    expect(first.closed?.code).toBe(4001);
    expect(conn.status()).toMatchObject({ state: 'waiting', lastError: 'ping timeout' });
    await vi.advanceTimersByTimeAsync(100);
    expect(sockets.length).toBe(2);
  });

  it('does not wait for onclose of a dead peer before reconnecting', async () => {
    await connect();
    const first = socket();
    first.deadPeer = true;
    await vi.advanceTimersByTimeAsync(8000);
    expect(first.closed?.code).toBe(4001);
    expect(first.readyState).toBe(2); // still CLOSING: the browser has not fired onclose
    expect(conn.status()).toMatchObject({ state: 'waiting', lastError: 'ping timeout' });
    await vi.advanceTimersByTimeAsync(100);
    expect(sockets.length).toBe(2);
    // The late close event of the abandoned socket changes nothing.
    first.drop(1006);
    expect(conn.status().state).toBe('connecting');
    expect(sockets.length).toBe(2);
  });

  it('abandons a dead peer that never completes the handshake without waiting for onclose', async () => {
    conn.start();
    await flush();
    socket().deadPeer = true;
    socket().open();
    await vi.advanceTimersByTimeAsync(500);
    expect(sockets[0]?.closed?.code).toBe(4000);
    expect(conn.status()).toMatchObject({ state: 'waiting', lastError: 'handshake timed out' });
    await vi.advanceTimersByTimeAsync(100);
    expect(sockets.length).toBe(2);
  });

  it('retries with growing back-off and resets it after a welcome', async () => {
    conn.start();
    await flush();
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      socket().drop(1006);
      const status = conn.status();
      expect(status.state).toBe('waiting');
      delays.push((status.nextRetryAt ?? 0) - Date.now());
      await vi.advanceTimersByTimeAsync(status.nextRetryAt ? status.nextRetryAt - Date.now() : 0);
    }
    expect(delays).toEqual([100, 200, 400, 800, 1000, 1000]);
    socket().open();
    await flush();
    await handshake(socket());
    socket().drop(1001, 'going away');
    expect(conn.status()).toMatchObject({ state: 'waiting', lastError: 'closed (1001): going away' });
    expect((conn.status().nextRetryAt ?? 0) - Date.now()).toBe(100);
  });

  it('caps the back-off for a daemon on this machine, not for a remote one', async () => {
    let keepAlives = 0;
    const delaysFor = async (daemonUrl: string): Promise<number[]> => {
      const store = await settingsFor(new FakeBrowser());
      await store.update({ daemonUrl });
      const made: FakeSocket[] = [];
      const c = new DaemonConnection(
        store,
        { get: async () => INSTANCE },
        { handle: async (req) => ({ t: 'res', id: req.id, ok: true, result: null }) },
        (url) => {
          const s = new FakeSocket(url);
          made.push(s);
          return s;
        },
        silentLogger,
        new Backoff({ baseMs: 500, maxMs: 30_000 }, () => 1),
        { keepAlive: () => keepAlives++ },
      );
      c.start();
      await flush();
      const delays: number[] = [];
      for (let i = 0; i < 8; i++) {
        made.at(-1)?.drop(1006);
        const status = c.status();
        delays.push((status.nextRetryAt ?? 0) - Date.now());
        await vi.advanceTimersByTimeAsync(Math.max(0, (status.nextRetryAt ?? 0) - Date.now()));
      }
      c.dispose();
      return delays;
    };
    expect(LOOPBACK_RETRY_MAX_MS).toBe(2000);
    for (const url of ['ws://127.0.0.1:47321/ext', 'ws://localhost:47321/ext', 'ws://[::1]:47321/ext']) {
      expect(await delaysFor(url), url).toEqual([500, 1000, 2000, 2000, 2000, 2000, 2000, 2000]);
    }
    // Every wait for a local daemon keeps the service worker alive (one API call per retry).
    expect(keepAlives).toBe(24);
    expect(await delaysFor('wss://tabctl.example.com/ext')).toEqual([
      500, 1000, 2000, 4000, 8000, 16000, 30000, 30000,
    ]);
    expect(keepAlives).toBe(24);
  });

  it('closes a socket that never completes the handshake', async () => {
    conn.start();
    await flush();
    socket().open();
    await vi.advanceTimersByTimeAsync(500);
    expect(sockets[0]?.closed?.code).toBe(4000);
    expect(conn.status()).toMatchObject({ state: 'waiting', lastError: 'handshake timed out' });
  });

  it('records handshake rejections reported by the daemon', async () => {
    conn.start();
    await flush();
    socket().open();
    await flush();
    socket().receive({
      t: 'res',
      id: 'hello',
      ok: false,
      error: { code: 'E_UNAUTHORIZED', message: 'bad token' },
    });
    socket().drop(4401, '');
    expect(conn.status().lastError).toBe('E_UNAUTHORIZED: bad token');
  });

  it('reconnects to the new URL when settings change', async () => {
    await connect();
    await settings.update({ daemonUrl: 'ws://127.0.0.1:5000/ext' });
    await flush();
    expect(sockets[0]?.closed).toBeDefined();
    expect(socket().url).toBe('ws://127.0.0.1:5000/ext');
    await settings.update({ groupTitle: 'x' }); // irrelevant setting: no reconnect
    await flush();
    expect(sockets.length).toBe(2);
  });

  it('ensure() dials immediately while waiting; stop() is final', async () => {
    conn.start();
    await flush();
    socket().drop();
    expect(conn.status().state).toBe('waiting');
    conn.ensure();
    await flush();
    expect(sockets.length).toBe(2);
    conn.stop();
    expect(conn.status().state).toBe('stopped');
    conn.ensure();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sockets.length).toBe(2);
  });

  it('reports status changes', async () => {
    const states: string[] = [];
    conn.onStatus((s) => states.push(s.state));
    await connect();
    expect(states).toEqual(['idle', 'connecting', 'connected']);
  });

  it('drops responses for requests whose socket was replaced', async () => {
    let release: () => void = () => {};
    const slow = new DaemonConnection(
      settings,
      { get: async () => INSTANCE },
      {
        handle: (req) =>
          new Promise((resolve) => {
            release = () => resolve({ t: 'res', id: req.id, ok: true, result: null });
          }),
      },
      (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s;
      },
      silentLogger,
    );
    slow.start();
    await flush();
    socket().open();
    await flush();
    await handshake(socket(), { target: slow });
    const first = socket();
    first.receive({ t: 'req', id: 'q', method: 'tab.list' });
    slow.reconnect();
    release();
    await flush();
    expect(first.sent.some((f) => f.t === 'res')).toBe(false);
    slow.dispose();
  });
});

describe('Backoff', () => {
  it('grows exponentially with equal jitter and caps', () => {
    const b = new Backoff({ baseMs: 500, maxMs: 30_000 }, () => 0);
    expect(Array.from({ length: 9 }, () => b.next())).toEqual([
      250, 500, 1000, 2000, 4000, 8000, 15000, 15000, 15000,
    ]);
    b.reset();
    expect(b.attempt).toBe(0);
    const high = new Backoff({ baseMs: 500 }, () => 0.999);
    expect(high.next()).toBe(500);
  });
});

describe('ConnectionWatchdog', () => {
  it('creates the alarm once and nudges the connection on it', async () => {
    const browser = new FakeBrowser();
    const ensure = vi.fn();
    const dog = new ConnectionWatchdog(browser.api.alarms, { ensure } as never);
    await dog.start();
    await dog.start();
    expect(browser.alarmsCreated.get(WATCHDOG_ALARM)).toEqual({ periodInMinutes: 0.5 });
    dog.handleAlarm({ name: 'other', scheduledTime: 0 });
    dog.handleAlarm({ name: WATCHDOG_ALARM, scheduledTime: 0 });
    expect(ensure).toHaveBeenCalledTimes(1);
  });
});
