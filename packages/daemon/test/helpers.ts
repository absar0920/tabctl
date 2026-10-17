import { createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TabctlClient } from '@tabctl/client';
import {
  daemonProofInput,
  decodeFrame,
  type EventFrame,
  encodeFrame,
  extensionProofInput,
  type Frame,
  type HelloFrame,
  type InstanceInfo,
  type RequestFrame,
  TabctlError,
} from '@tabctl/protocol';
import { WebSocket } from 'ws';
import { createDaemon, type Daemon, type DaemonOptions } from '../src/index.js';

export interface TestDaemon {
  daemon: Daemon;
  dir: string;
  client(options?: { token?: string }): Promise<TabctlClient>;
  cleanup(): Promise<void>;
}

export async function startTestDaemon(options: DaemonOptions = {}): Promise<TestDaemon> {
  const dir = options.configDir ?? (await mkdtemp(join(tmpdir(), 'tabctld-test-')));
  const daemon = await createDaemon({
    port: 0,
    env: {},
    logLevel: 'debug',
    // Fresh test daemons answer E_NO_BROWSER at once; the reconnect grace has tests of its own.
    reconnectGraceMs: 0,
    ...options,
    configDir: dir,
  });
  const clients: TabctlClient[] = [];
  return {
    daemon,
    dir,
    async client(o = {}) {
      const client = await TabctlClient.connect({
        url: daemon.url,
        token: o.token ?? daemon.token,
        configDir: dir,
        env: {},
      });
      clients.push(client);
      return client;
    },
    async cleanup() {
      await Promise.all(clients.map((c) => c.close()));
      await daemon.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export const instanceInfo = (overrides: Partial<InstanceInfo> = {}): InstanceInfo => ({
  instanceId: 'inst-0001',
  label: 'work',
  browser: { name: 'chrome', version: '156.0', engine: 'chromium' },
  extensionVersion: '0.1.0',
  capabilities: ['tabGroups', 'scripting', 'debugger'],
  ...overrides,
});

export type ExtHandler = (req: RequestFrame) => unknown;

/** A browser extension stand-in: dials /ext with an extension Origin and answers requests. */
export class FakeExtension {
  readonly requests: RequestFrame[] = [];
  readonly frames: Frame[] = [];
  handler: ExtHandler = () => ({ ok: true });
  readonly socket: WebSocket;
  closeInfo: { code: number; reason: string } | undefined;
  readonly closed: Promise<{ code: number; reason: string }>;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    this.closed = new Promise((resolve) => {
      socket.on('close', (code, reason) => {
        this.closeInfo = { code, reason: reason.toString() };
        resolve(this.closeInfo);
      });
    });
    socket.on('message', (data) => this.#onMessage((data as Buffer).toString('utf8')));
  }

  /**
   * Dials /ext and runs the pairing handshake like the real extension: answers the daemon's challenge
   * with an HMAC proof of `token` (none without a token) and checks the daemon's proof in `welcome`.
   */
  static async connect(
    url: string,
    info: InstanceInfo = instanceInfo(),
    options: { origin?: string; token?: string; proof?: string } = {},
  ): Promise<FakeExtension> {
    const socket = new WebSocket(`${url}/ext`, {
      headers: { Origin: options.origin ?? 'chrome-extension://test' },
      perMessageDeflate: false,
    });
    const ext = new FakeExtension(socket);
    const challenge = ext.next((f) => f.t === 'challenge');
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });
    const daemonNonce = ((await challenge) as { nonce: string }).nonce;
    const nonce = randomBytes(32).toString('hex');
    const welcome = ext.next((f) => f.t === 'welcome' || f.t === 'res');
    const hello: HelloFrame = { t: 'hello', v: 1, role: 'extension', instance: info, nonce };
    if (options.proof !== undefined) hello.proof = options.proof;
    else if (options.token !== undefined)
      hello.proof = hmacHex(options.token, extensionProofInput(daemonNonce, nonce));
    socket.send(encodeFrame(hello));
    const first = await welcome;
    if (first.t === 'res' && !first.ok) throw TabctlError.fromWire(first.error);
    if (first.t === 'welcome' && options.token !== undefined) {
      const expected = hmacHex(options.token, daemonProofInput(nonce, daemonNonce));
      if (first.proof !== expected) throw new Error('the daemon did not prove it knows the token');
    }
    return ext;
  }

  #waiters: { test: (f: Frame) => boolean; resolve: (f: Frame) => void }[] = [];

  /** Resolves with the next frame matching `test`. */
  next(test: (f: Frame) => boolean): Promise<Frame> {
    return new Promise((resolve) => this.#waiters.push({ test, resolve }));
  }

  emit(event: string, data: unknown): void {
    const frame: EventFrame = { t: 'evt', event, data };
    this.socket.send(encodeFrame(frame));
  }

  sendRaw(text: string): void {
    this.socket.send(text);
  }

  close(): Promise<unknown> {
    this.socket.close();
    return this.closed;
  }

  async #onMessage(text: string): Promise<void> {
    const frame = decodeFrame(text);
    if (!frame) return;
    this.frames.push(frame);
    for (const w of [...this.#waiters]) {
      if (w.test(frame)) {
        this.#waiters.splice(this.#waiters.indexOf(w), 1);
        w.resolve(frame);
      }
    }
    if (frame.t !== 'req') return;
    this.requests.push(frame);
    try {
      const result = await this.handler(frame);
      if (result === NO_REPLY) return;
      this.socket.send(encodeFrame({ t: 'res', id: frame.id, ok: true, result }));
    } catch (error) {
      this.socket.send(
        encodeFrame({ t: 'res', id: frame.id, ok: false, error: TabctlError.from(error).toWire() }),
      );
    }
  }
}

/** Return from an ExtHandler to leave a request unanswered. */
export const NO_REPLY = Symbol('no-reply');

/** Raw client socket (no SDK) for protocol-level tests. */
export async function rawClient(
  url: string,
  options: { origin?: string; path?: string } = {},
): Promise<{ socket: WebSocket; frames: Frame[]; next(): Promise<Frame>; send(f: unknown): void }> {
  const socket = new WebSocket(`${url}${options.path ?? '/client'}`, {
    headers: options.origin ? { Origin: options.origin } : {},
  });
  const frames: Frame[] = [];
  const waiters: ((f: Frame) => void)[] = [];
  socket.on('message', (data) => {
    const frame = decodeFrame((data as Buffer).toString('utf8'));
    if (!frame) return;
    const w = waiters.shift();
    if (w) w(frame);
    else frames.push(frame);
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  return {
    socket,
    frames,
    next: () => {
      const f = frames.shift();
      return f ? Promise.resolve(f) : new Promise((resolve) => waiters.push(resolve));
    },
    send: (f) => socket.send(typeof f === 'string' ? f : JSON.stringify(f)),
  };
}

export const until = async (test: () => boolean, timeoutMs = 2_000): Promise<void> => {
  const end = Date.now() + timeoutMs;
  while (!test()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 5));
  }
};

/** HMAC-SHA256 hex, as the extension computes its pairing proofs. */
export const hmacHex = (key: string, input: string): string =>
  createHmac('sha256', key).update(input).digest('hex');
