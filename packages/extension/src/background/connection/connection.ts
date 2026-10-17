import {
  daemonProofInput,
  decodeFrame,
  type EventFrame,
  encodeFrame,
  extensionProofInput,
  type Frame,
  type HelloFrame,
  isLoopbackHost,
  isPairingNonce,
  PING_INTERVAL_MS,
  type RequestFrame,
  type ResponseFrame,
  type WelcomeFrame,
} from '@tabctl/protocol';
import { Emitter } from '../../shared/emitter.js';
import type { Logger } from '../../shared/logger.js';
import type { Settings } from '../../shared/settings.js';
import type { SettingsStore } from '../../shared/settings-store.js';
import type { InstanceInfoProvider } from '../env/instance.js';
import { Backoff } from './backoff.js';
import { hmacHex, pairingNonce, sameProof } from './pairing.js';

/** The subset of the WHATWG WebSocket the connection uses (the global WebSocket satisfies it). */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export type SocketFactory = (url: string) => SocketLike;

/** Handles daemon → extension requests (implemented by the dispatcher). */
export interface RequestHandler {
  handle(request: RequestFrame): Promise<ResponseFrame>;
}

export type ConnectionState = 'idle' | 'connecting' | 'connected' | 'waiting' | 'stopped';

export interface ConnectionStatus {
  state: ConnectionState;
  url: string;
  /** ms epoch of the last state change. */
  since: number;
  attempt: number;
  lastError?: string;
  daemonVersion?: string;
  instanceId?: string;
  /**
   * The daemon proved it knows the pairing token. False when the extension has no token to check it
   * with (the daemon then does not require pairing).
   */
  daemonVerified?: boolean;
  /** ms epoch of the next reconnect attempt while `waiting`. */
  nextRetryAt?: number;
}

/** Sends events to the daemon. Events raised while disconnected are dropped (they are best-effort). */
export interface EventSink {
  emit(event: string, data: unknown): void;
}

export interface Connection extends EventSink {
  start(): void;
  stop(): void;
  /** Connects now unless already connected/connecting (used by the alarm watchdog). */
  ensure(): void;
  /** Drops the current socket and dials again immediately. */
  reconnect(): void;
  status(): ConnectionStatus;
  onStatus(listener: (status: ConnectionStatus) => void): () => void;
}

export interface ConnectionOptions {
  pingIntervalMs?: number;
  handshakeTimeoutMs?: number;
  /**
   * Called while waiting to re-dial a daemon on this machine: a cheap extension API call that resets
   * the MV3 service worker's idle timer. Without it the worker is terminated ~30 s into an outage
   * (timers die with it) and only the 30 s watchdog alarm dials again.
   */
  keepAlive?: () => void;
}

const OPEN = 1;
/** Settings whose change requires a fresh handshake. */
const RECONNECT_ON: readonly (keyof Settings)[] = ['daemonUrl', 'token', 'label'];

/**
 * Longest wait between dials of a daemon on this machine. A refused loopback connect costs nothing,
 * and a daemon that was just (auto)started should see its browsers within moments, not after the
 * 30 s back-off a long outage builds up. Remote daemons keep the full back-off.
 */
export const LOOPBACK_RETRY_MAX_MS = 2_000;

const isLoopbackUrl = (url: string): boolean => {
  try {
    return isLoopbackHost(new URL(url).hostname);
  } catch {
    return false;
  }
};

/** The handshake of the current socket (SPEC §3 mutual authentication). */
interface Handshake {
  readonly socket: SocketLike;
  readonly settings: Settings;
  readonly generation: number;
  /** Our nonce, once `hello` was sent (in answer to the daemon's challenge). */
  nonce?: string;
  daemonNonce?: string;
  /** Settles once `welcome` was checked: true = the daemon proved it knows the token (or none is set). */
  verified?: Promise<boolean>;
}

/**
 * WebSocket client to the daemon's `/ext` endpoint. Lifecycle: dial → daemon `challenge` → `hello`
 * (InstanceInfo, nonce, HMAC proof of the pairing token) → `welcome` (the daemon's proof, checked before
 * anything else) → serve requests. The token itself is never sent, and no request is served by a peer
 * that could not prove it knows the token. Reconnects with back-off and jitter; an app-level ping every
 * 20 s detects dead peers and keeps the MV3 service worker alive.
 */
export class DaemonConnection implements Connection {
  #socket: SocketLike | undefined;
  #status: ConnectionStatus;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #pingTimer: ReturnType<typeof setInterval> | undefined;
  #handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  #lastReceived = 0;
  #generation = 0;
  #handshake: Handshake | undefined;
  readonly #statusEvents = new Emitter<ConnectionStatus>();
  readonly #pingIntervalMs: number;
  readonly #handshakeTimeoutMs: number;
  readonly #keepAlive: (() => void) | undefined;
  #unsubscribeSettings: (() => void) | undefined;

  constructor(
    private readonly settings: SettingsStore,
    private readonly instance: InstanceInfoProvider,
    private readonly handler: RequestHandler,
    private readonly createSocket: SocketFactory,
    private readonly logger: Logger,
    private readonly backoff: Backoff = new Backoff(),
    options: ConnectionOptions = {},
  ) {
    this.#pingIntervalMs = options.pingIntervalMs ?? PING_INTERVAL_MS;
    this.#handshakeTimeoutMs = options.handshakeTimeoutMs ?? 10_000;
    this.#keepAlive = options.keepAlive;
    this.#status = { state: 'idle', url: settings.get().daemonUrl, since: Date.now(), attempt: 0 };
  }

  start(): void {
    if (this.#status.state !== 'idle' && this.#status.state !== 'stopped') return;
    this.#unsubscribeSettings ??= this.settings.onChange(({ next, previous }) => {
      if (RECONNECT_ON.some((key) => next[key] !== previous[key])) this.reconnect();
    });
    this.#setStatus({ state: 'idle' });
    void this.#dial();
  }

  stop(): void {
    this.#unsubscribeSettings?.();
    this.#unsubscribeSettings = undefined;
    this.#teardown(1000, 'extension stopped');
    this.#setStatus({ state: 'stopped' });
  }

  ensure(): void {
    const { state } = this.#status;
    if (state === 'idle' || state === 'waiting') {
      this.#clearRetry();
      void this.#dial();
    }
  }

  reconnect(): void {
    if (this.#status.state === 'stopped') return;
    this.#teardown(1000, 'reconnecting');
    this.backoff.reset();
    void this.#dial();
  }

  status(): ConnectionStatus {
    return { ...this.#status };
  }

  onStatus(listener: (status: ConnectionStatus) => void): () => void {
    return this.#statusEvents.on(listener);
  }

  emit(event: string, data: unknown): void {
    if (this.#status.state !== 'connected') return;
    const frame: EventFrame = { t: 'evt', event, data };
    if (this.#status.instanceId) frame.instanceId = this.#status.instanceId;
    this.#send(frame);
  }

  dispose(): void {
    this.stop();
    this.#statusEvents.clear();
  }

  async #dial(): Promise<void> {
    const generation = ++this.#generation;
    const settings = await this.settings.load();
    if (generation !== this.#generation) return;
    const url = settings.daemonUrl;
    this.#setStatus({ state: 'connecting', url, attempt: this.backoff.attempt + 1 });
    let socket: SocketLike;
    try {
      socket = this.createSocket(url);
    } catch (error) {
      this.#scheduleRetry(`cannot open ${url}: ${(error as Error).message}`);
      return;
    }
    this.#socket = socket;
    this.#handshake = { socket, settings, generation };
    const current = () => this.#socket === socket;
    socket.onopen = () => {
      // The daemon speaks first (challenge).
      if (current()) this.#lastReceived = Date.now();
    };
    socket.onmessage = (ev) => {
      if (current()) this.#onMessage(ev.data);
    };
    socket.onerror = () => {
      // Browsers hide details; onclose follows with a code.
    };
    socket.onclose = (ev) => {
      if (!current()) return;
      this.#socket = undefined;
      this.#stopTimers();
      this.#scheduleRetry(ev.reason ? `closed (${ev.code}): ${ev.reason}` : `closed (${ev.code})`);
    };
    this.#handshakeTimer = setTimeout(() => {
      if (current() && this.#status.state !== 'connected') {
        this.logger.warn('handshake timed out');
        this.#status.lastError = 'handshake timed out';
        this.#abandon(4000, 'handshake timeout');
      }
    }, this.#handshakeTimeoutMs);
  }

  async #hello(handshake: Handshake, daemonNonce: string): Promise<void> {
    const { socket, settings, generation } = handshake;
    if (handshake.nonce !== undefined) return; // one hello per connection
    const nonce = pairingNonce();
    handshake.nonce = nonce;
    handshake.daemonNonce = daemonNonce;
    const instance = await this.instance.get();
    const hello: HelloFrame = { t: 'hello', v: 1, role: 'extension', instance, nonce };
    if (settings.token) hello.proof = await hmacHex(settings.token, extensionProofInput(daemonNonce, nonce));
    if (generation !== this.#generation || socket.readyState !== OPEN || this.#socket !== socket) return;
    this.#lastReceived = Date.now();
    this.#send(hello);
  }

  /** Checks the daemon's proof; refuses (closes) a peer that cannot prove it knows the token. */
  async #verifyWelcome(handshake: Handshake, frame: WelcomeFrame): Promise<boolean> {
    const token = handshake.settings.token;
    if (handshake.nonce === undefined || handshake.daemonNonce === undefined) {
      this.#refuseDaemon(handshake, 'the daemon skipped the authentication challenge');
      return false;
    }
    if (!token) {
      this.logger.warn('no pairing token set: cannot verify the daemon');
      return true;
    }
    const expected = await hmacHex(token, daemonProofInput(handshake.nonce, handshake.daemonNonce));
    if (typeof frame.proof === 'string' && sameProof(frame.proof, expected)) return true;
    this.#refuseDaemon(handshake, 'the daemon could not prove it knows the pairing token');
    return false;
  }

  #refuseDaemon(handshake: Handshake, reason: string): void {
    this.logger.warn(`refusing daemon at ${this.#status.url}: ${reason}`);
    this.#status.lastError = reason;
    if (this.#socket === handshake.socket) handshake.socket.close(4401, 'daemon not authenticated');
  }

  #connected(handshake: Handshake, frame: WelcomeFrame): void {
    if (this.#socket !== handshake.socket) return;
    clearTimeout(this.#handshakeTimer);
    this.backoff.reset();
    this.#startPing();
    this.#setStatus({
      state: 'connected',
      daemonVersion: frame.daemonVersion,
      ...(frame.instanceId ? { instanceId: frame.instanceId } : {}),
      daemonVerified: Boolean(handshake.settings.token),
      lastError: undefined,
      attempt: 0,
    });
    this.logger.info(`connected to ${this.#status.url} (daemon ${frame.daemonVersion})`);
  }

  #onMessage(data: unknown): void {
    this.#lastReceived = Date.now();
    const frame = typeof data === 'string' ? decodeFrame(data) : undefined;
    if (!frame) {
      this.logger.warn('dropping malformed frame');
      return;
    }
    const handshake = this.#handshake;
    switch (frame.t) {
      case 'challenge':
        if (handshake && isPairingNonce(frame.nonce)) void this.#hello(handshake, frame.nonce);
        return;
      case 'welcome': {
        if (!handshake || handshake.verified) return;
        handshake.verified = this.#verifyWelcome(handshake, frame).then((ok) => {
          if (ok) this.#connected(handshake, frame);
          return ok;
        });
        return;
      }
      case 'req':
        // Only an authenticated daemon gets answers; requests right behind the welcome wait for the check.
        if (this.#status.state === 'connected') void this.#serve(frame);
        else void handshake?.verified?.then((ok) => (ok ? this.#serve(frame) : undefined));
        return;
      case 'ping':
        this.#send({ t: 'pong', ts: frame.ts });
        return;
      case 'res':
        // The daemon reports handshake failures as an error response before closing.
        if (!frame.ok) this.#status.lastError = `${frame.error.code}: ${frame.error.message}`;
        return;
      default:
        return;
    }
  }

  async #serve(request: RequestFrame): Promise<void> {
    const socket = this.#socket;
    const response = await this.handler.handle(request);
    if (socket && socket === this.#socket) this.#send(response);
  }

  #send(frame: Frame): void {
    const socket = this.#socket;
    if (!socket || socket.readyState !== OPEN) return;
    try {
      socket.send(encodeFrame(frame));
    } catch (error) {
      this.logger.warn('send failed', error);
    }
  }

  #startPing(): void {
    clearInterval(this.#pingTimer);
    this.#pingTimer = setInterval(() => {
      const socket = this.#socket;
      if (!socket) return;
      if (Date.now() - this.#lastReceived > this.#pingIntervalMs * 2 + 5_000) {
        this.logger.warn('daemon stopped answering; reconnecting');
        this.#abandon(4001, 'ping timeout');
        return;
      }
      this.#send({ t: 'ping', ts: Date.now() });
    }, this.#pingIntervalMs);
  }

  #scheduleRetry(reason: string): void {
    if (this.#status.state === 'stopped') return;
    const local = isLoopbackUrl(this.#status.url);
    const delay = this.backoff.next(local ? LOOPBACK_RETRY_MAX_MS : undefined);
    if (local) this.#keepAlive?.();
    this.#clearRetry();
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = undefined;
      void this.#dial();
    }, delay);
    const lastError = this.#status.state === 'connected' ? reason : (this.#status.lastError ?? reason);
    this.#setStatus({
      state: 'waiting',
      lastError,
      nextRetryAt: Date.now() + delay,
      daemonVersion: undefined,
    });
  }

  /**
   * Gives up on the current socket and schedules the next dial now. A dead peer (half-open TCP, a
   * suspended host) never completes the closing handshake, and browsers wait up to a minute before
   * `onclose`; the status must not stay `connected` (and the watchdog idle) meanwhile.
   */
  #abandon(code: number, reason: string): void {
    this.#teardown(code, reason);
    this.#scheduleRetry(reason);
  }

  #teardown(code: number, reason: string): void {
    this.#generation++;
    this.#handshake = undefined;
    this.#clearRetry();
    this.#stopTimers();
    const socket = this.#socket;
    this.#socket = undefined;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      try {
        socket.close(code, reason);
      } catch {
        // already closed
      }
    }
  }

  #stopTimers(): void {
    clearInterval(this.#pingTimer);
    clearTimeout(this.#handshakeTimer);
    this.#pingTimer = this.#handshakeTimer = undefined;
  }

  #clearRetry(): void {
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
  }

  #setStatus(patch: Partial<ConnectionStatus>): void {
    const next: ConnectionStatus = { ...this.#status, ...patch };
    if (patch.state && patch.state !== this.#status.state) next.since = Date.now();
    if (next.state !== 'waiting') delete next.nextRetryAt;
    for (const key of Object.keys(next) as (keyof ConnectionStatus)[]) {
      if (next[key] === undefined) delete next[key];
    }
    this.#status = next;
    this.#statusEvents.emit(this.status());
  }
}
