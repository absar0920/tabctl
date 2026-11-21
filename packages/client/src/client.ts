import {
  decodeFrame,
  type EventFrame,
  encodeFrame,
  type HelloFrame,
  MAX_TIMEOUT_MS,
  PROTOCOL_VERSION,
  type RequestFrame,
  TABCTL_VERSION,
  TabctlError,
  type WireError,
} from '@tabctl/protocol';
import { type Channel, type ChannelFactory, openWebSocketChannel } from './channel.js';
import { type DaemonEndpoint, type DiscoveryOptions, discover } from './discovery.js';
import { EventStream } from './events.js';

export interface ClientOptions extends DiscoveryOptions {
  /** Identifies the client in daemon logs (default `@tabctl/client`). */
  clientName?: string;
  clientVersion?: string;
  /** Connect + handshake budget in ms (default 3000). */
  connectTimeoutMs?: number;
  /** Opens the transport (tests inject fakes). */
  channelFactory?: ChannelFactory;
}

export interface CallOptions {
  /** Browser instance selector (instance id, label or browser name). */
  target?: string;
  /** Named agent group: the request works only in that tab group (created by its first `tab.open`). */
  group?: string;
  /** Request timeout enforced by the daemon (default: daemon default, 30 s). */
  timeoutMs?: number;
  /** Abort waiting for the response (the daemon still finishes the command). */
  signal?: AbortSignal;
}

export interface BatchStep {
  method: string;
  params?: Record<string, unknown>;
}

export type BatchStepResult =
  | { method: string; ok: true; result: unknown }
  | { method: string; ok: false; error: WireError };

export interface BatchResult {
  results: BatchStepResult[];
  completed: number;
  failed: number;
}

export interface SubscribeOptions {
  /** Only events of this browser instance. */
  target?: string;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: TabctlError): void;
  timer: NodeJS.Timeout | undefined;
  cleanup: (() => void) | undefined;
}

/** Extra client-side wait beyond the daemon timeout before giving up on a silent daemon. */
const CLIENT_GRACE_MS = 2_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 3_000;
/** Close codes the daemon uses to reject a handshake. */
const CLOSE_UNAUTHORIZED = 4401;

const abortReason = (signal: AbortSignal): TabctlError => {
  const reason: unknown = signal.reason;
  if (reason instanceof TabctlError) return reason;
  if (reason instanceof Error && reason.name === 'TimeoutError') {
    return new TabctlError('E_TIMEOUT', 'Request aborted: timed out', { cause: reason });
  }
  return new TabctlError('E_INTERNAL', 'Request aborted', { cause: reason });
};

/** Promise-based SDK for the tabctl daemon. One instance = one WebSocket connection. */
export class TabctlClient {
  readonly endpoint: DaemonEndpoint | undefined;
  readonly daemonVersion: string;
  /** Resolves when the connection is closed (by either side). */
  readonly closed: Promise<void>;
  readonly #channel: Channel;
  readonly #pending = new Map<string, Pending>();
  readonly #streams = new Set<EventStream>();
  #seq = 0;
  #isClosed = false;
  #closeError: TabctlError | undefined;
  #resolveClosed!: () => void;

  private constructor(channel: Channel, daemonVersion: string, endpoint: DaemonEndpoint | undefined) {
    this.#channel = channel;
    this.daemonVersion = daemonVersion;
    this.endpoint = endpoint;
    this.closed = new Promise((resolve) => {
      this.#resolveClosed = resolve;
    });
  }

  /** Discovers the daemon (see {@link discover}), connects and performs the handshake. No autostart. */
  static async connect(options: ClientOptions = {}): Promise<TabctlClient> {
    const endpoint = discover(options);
    const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const channel = await (options.channelFactory ?? openWebSocketChannel)(endpoint.url, {
      connectTimeoutMs,
    });
    return TabctlClient.handshake(channel, { ...options, token: endpoint.token, connectTimeoutMs }, endpoint);
  }

  /** Performs the hello/welcome handshake on an open channel. */
  static handshake(
    channel: Channel,
    options: Pick<ClientOptions, 'token' | 'clientName' | 'clientVersion' | 'connectTimeoutMs'> = {},
    endpoint?: DaemonEndpoint,
  ): Promise<TabctlClient> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let client: TabctlClient | undefined;
      const finish = (error: TabctlError | undefined) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          channel.close(1000, 'handshake failed');
          reject(error);
        } else resolve(client as TabctlClient);
      };
      const timer = setTimeout(
        () => finish(new TabctlError('E_DAEMON_UNAVAILABLE', 'The daemon did not answer the handshake')),
        options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
      );
      channel.listen({
        message: (text) => {
          if (client) return client.#onMessage(text);
          const frame = decodeFrame(text);
          if (frame?.t === 'welcome') {
            client = new TabctlClient(channel, frame.daemonVersion, endpoint);
            finish(undefined);
          } else if (frame?.t === 'res' && !frame.ok) {
            finish(TabctlError.fromWire(frame.error));
          } else {
            finish(new TabctlError('E_BAD_REQUEST', 'Unexpected frame during handshake'));
          }
        },
        close: (code, reason) => {
          if (client) return client.#onClose(code, reason);
          finish(
            code === CLOSE_UNAUTHORIZED
              ? new TabctlError('E_UNAUTHORIZED', 'The daemon rejected the token')
              : new TabctlError(
                  'E_DAEMON_UNAVAILABLE',
                  `Connection closed during handshake (${code} ${reason})`,
                ),
          );
        },
      });
      const hello: HelloFrame = {
        t: 'hello',
        v: PROTOCOL_VERSION,
        role: 'client',
        client: {
          name: options.clientName ?? '@tabctl/client',
          version: options.clientVersion ?? TABCTL_VERSION,
        },
      };
      if (options.token !== undefined) hello.token = options.token;
      channel.send(encodeFrame(hello));
    });
  }

  get isClosed(): boolean {
    return this.#isClosed;
  }

  /** Sends one command and resolves with its result; rejects with a {@link TabctlError}. */
  call<T = unknown>(method: string, params?: Record<string, unknown>, options: CallOptions = {}): Promise<T> {
    if (this.#isClosed) {
      return Promise.reject(
        this.#closeError ?? new TabctlError('E_DAEMON_UNAVAILABLE', 'The client is closed'),
      );
    }
    const { signal } = options;
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    const id = (++this.#seq).toString(36);
    const frame: RequestFrame = { t: 'req', id, method };
    if (params !== undefined) frame.params = params;
    if (options.target !== undefined) frame.target = options.target;
    if (options.group !== undefined) frame.group = options.group;
    if (options.timeoutMs !== undefined) frame.timeoutMs = options.timeoutMs;
    return new Promise<T>((resolve, reject) => {
      const pending: Pending = {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer: undefined,
        cleanup: undefined,
      };
      if (options.timeoutMs !== undefined) {
        // The daemon answers with E_TIMEOUT; this only guards against a daemon that went silent.
        // Clamped: a longer delay would make setTimeout fire at once (the daemon clamps too).
        pending.timer = setTimeout(
          () => {
            this.#take(id);
            reject(new TabctlError('E_TIMEOUT', `${method}: no answer from the daemon`));
          },
          Math.min(options.timeoutMs + CLIENT_GRACE_MS, MAX_TIMEOUT_MS),
        );
      }
      if (signal) {
        const onAbort = () => {
          if (this.#take(id)) reject(abortReason(signal));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        pending.cleanup = () => signal.removeEventListener('abort', onAbort);
      }
      this.#pending.set(id, pending);
      this.#channel.send(encodeFrame(frame));
    });
  }

  /** Runs steps sequentially in one round trip (see the `batch` command). */
  batch(
    steps: readonly BatchStep[],
    options: CallOptions & { stopOnError?: boolean } = {},
  ): Promise<BatchResult> {
    const { stopOnError, ...callOptions } = options;
    const params: Record<string, unknown> = { steps };
    if (stopOnError !== undefined) params.stopOnError = stopOnError;
    return this.call<BatchResult>('batch', params, callOptions);
  }

  /**
   * Subscribes to daemon/browser events (names or `prefix.`; empty = all) and returns an async
   * iterator. Several streams may share one connection; each only sees its own patterns.
   */
  async subscribe(events: readonly string[] = [], options: SubscribeOptions = {}): Promise<EventStream> {
    const params = events.length > 0 ? { events: [...events] } : {};
    // Registered before the request: the daemon may send the first events right behind its answer, and
    // frames of one socket read are dispatched synchronously, before the answer's continuation runs.
    const stream = new EventStream([...events], undefined, (s) => this.#streams.delete(s));
    if (!this.#isClosed) this.#streams.add(stream);
    let result: { instanceId?: string };
    try {
      result = await this.call<{ instanceId?: string }>(
        'events.subscribe',
        params,
        options.target === undefined ? {} : { target: options.target },
      );
    } catch (error) {
      stream.close();
      throw error;
    }
    stream.bind(result.instanceId);
    if (this.#isClosed) stream.end();
    return stream;
  }

  /** Closes the connection; pending calls fail with E_DAEMON_UNAVAILABLE. */
  close(): Promise<void> {
    if (!this.#isClosed) this.#channel.close(1000, 'client closed');
    this.#shutdown(new TabctlError('E_DAEMON_UNAVAILABLE', 'The client was closed'));
    return this.closed;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }

  #take(id: string): Pending | undefined {
    const pending = this.#pending.get(id);
    if (!pending) return undefined;
    this.#pending.delete(id);
    clearTimeout(pending.timer);
    pending.cleanup?.();
    return pending;
  }

  #onMessage(text: string): void {
    const frame = decodeFrame(text);
    if (!frame) return;
    if (frame.t === 'res') {
      const pending = this.#take(frame.id);
      if (!pending) return;
      if (frame.ok) pending.resolve(frame.result);
      else pending.reject(TabctlError.fromWire(frame.error));
    } else if (frame.t === 'evt') {
      for (const stream of this.#streams) stream.push(frame as EventFrame);
    } else if (frame.t === 'ping') {
      this.#channel.send(encodeFrame({ t: 'pong', ts: frame.ts }));
    }
  }

  #onClose(code: number, reason: string): void {
    this.#shutdown(
      new TabctlError(
        'E_DAEMON_UNAVAILABLE',
        `Connection to the daemon closed${reason ? `: ${reason}` : ''} (code ${code})`,
      ),
    );
  }

  #shutdown(error: TabctlError): void {
    if (this.#isClosed) return;
    this.#isClosed = true;
    this.#closeError = error;
    for (const id of [...this.#pending.keys()]) this.#take(id)?.reject(error);
    for (const stream of [...this.#streams]) stream.end();
    this.#resolveClosed();
  }
}
