import { TabctlError } from '@tabctl/protocol';
import type { BrowserApi, WebRequestDetails } from '../browser/api.js';
import type { EventSink } from '../connection/connection.js';
import type { CdpSessions } from '../drivers/cdp-sessions.js';
import type { DriverKind } from '../drivers/driver.js';
import type { DriverSelector } from '../drivers/selector.js';
import type { GroupProvider } from '../groups/provider.js';
import type { CdpDomains } from './cdp-domains.js';
import { type NetworkEntry, NetworkLog, type ReadFilter, summarize } from './network-log.js';

export const NETWORK_CAPACITY = 2000;
/** Bodies above this size are not kept (HAR content then has no text). */
const MAX_BODY_BYTES = 5 * 1024 * 1024;
/** Total body memory per tab. */
const MAX_BODIES_BYTES = 50 * 1024 * 1024;

/** MIME types whose base64-encoded bodies are decoded to text for `network.body`. */
const TEXTUAL_MIME =
  /^text\/|[/+](json|xml|javascript|ecmascript|csv)\b|^application\/x-www-form-urlencoded/i;

function decodeBase64Text(data: string): string | undefined {
  try {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined; // not valid UTF-8: keep base64
  }
}

export interface BodyChunk {
  id: string;
  url: string;
  status: number | null;
  mimeType: string;
  /** True when `text` is base64 (binary content). */
  base64: boolean;
  text: string;
  length: number;
  offset: number;
  nextOffset?: number;
  truncated: boolean;
}

interface TabNetwork {
  driver: DriverKind;
  log: NetworkLog;
  captureBodies: boolean;
  bodyBytes: number;
  stop(): Promise<void>;
  /** CDP: drops the event subscriptions (they outlive a detach otherwise; see {@link CdpSessions.on}). */
  unsubscribe?: () => void;
}

/**
 * Network recording per tab (SPEC network.*): CDP `Network` domain when the debugger is available
 * (headers, timings, bodies → HAR), else `webRequest` events (url, method, status, type, timing).
 * Also implements CDP-based network-idle detection for `wait.idle`.
 */
export class NetworkService {
  readonly #tabs = new Map<number, TabNetwork>();

  constructor(
    private readonly api: BrowserApi,
    private readonly drivers: DriverSelector,
    private readonly sessions: CdpSessions | undefined,
    private readonly domains: CdpDomains | undefined,
    private readonly sink: EventSink,
    groups: GroupProvider,
  ) {
    groups.onEvent((event) => {
      if (event.type === 'tab.removed') void this.stop(event.tabId);
    });
    sessions?.onDetach(({ tabId }) => {
      const state = this.#tabs.get(tabId);
      if (state?.driver !== 'cdp') return;
      // The recording ends with the session; an orphaned log still subscribed would emit every request
      // twice and fetch bodies against the next recording's budget.
      this.#tabs.delete(tabId);
      state.unsubscribe?.();
    });
  }

  async start(tabId: number, captureBodies: boolean): Promise<{ recording: true; driver: DriverKind }> {
    const existing = this.#tabs.get(tabId);
    if (existing) {
      existing.captureBodies ||= captureBodies;
      return { recording: true, driver: existing.driver };
    }
    const cdp = this.drivers.select('preferred', tabId).kind === 'cdp';
    if (!cdp && !this.api.webRequest) {
      throw new TabctlError('E_UNSUPPORTED', 'Network recording needs the debugger or the webRequest API.');
    }
    const state: TabNetwork = {
      driver: cdp ? 'cdp' : 'scripting',
      log: new NetworkLog(NETWORK_CAPACITY, (entry) => this.#finished(tabId, entry)),
      captureBodies,
      bodyBytes: 0,
      stop: async () => undefined,
    };
    this.#tabs.set(tabId, state);
    try {
      if (cdp) {
        const started = await this.#startCdp(tabId, state);
        if (this.#tabs.get(tabId) !== state) {
          // Stopped (or detached) while starting: nothing else would release this recording.
          await started.stop().catch(() => undefined);
        } else {
          state.stop = started.stop;
          state.unsubscribe = started.unsubscribe;
        }
      } else state.stop = this.#startWebRequest(tabId, state);
    } catch (error) {
      if (this.#tabs.get(tabId) === state) this.#tabs.delete(tabId);
      throw error;
    }
    return { recording: true, driver: state.driver };
  }

  async read(tabId: number, filter: ReadFilter & { clear: boolean }) {
    if (!this.#tabs.has(tabId)) await this.start(tabId, false);
    const state = this.#tabs.get(tabId) as TabNetwork;
    const requests = state.log.read(filter);
    const dropped = state.log.dropped;
    if (filter.clear) state.log.clear();
    return { requests, dropped, driver: state.driver };
  }

  /** Recorded entries with full details (HAR); requires CDP recording. */
  entries(tabId: number): NetworkEntry[] {
    const state = this.#tabs.get(tabId);
    if (state?.driver !== 'cdp') {
      throw new TabctlError('E_BAD_REQUEST', 'No debugger network recording for this tab.', {
        hint: 'Run `tabctl network start --capture-bodies` first, then reproduce the traffic.',
      });
    }
    return state.log.entries();
  }

  /**
   * `network.body`: the response body of one recorded request, from the recording (captureBodies) or
   * fetched on demand with `Network.getResponseBody` (works while the browser still has it). Textual
   * base64 bodies are decoded; the text is chunked like page.text (`offset`, `nextOffset`).
   */
  async body(tabId: number, id: string, maxChars: number, offset: number): Promise<BodyChunk> {
    const state = this.#tabs.get(tabId);
    const sessions = this.sessions;
    if (state?.driver !== 'cdp' || !sessions) {
      throw new TabctlError('E_BAD_REQUEST', 'No debugger network recording for this tab.', {
        hint: 'Run `tabctl network start` (debugger) first, reproduce the traffic, then take ids from `tabctl network read`.',
      });
    }
    const entry = state.log.get(id);
    if (!entry) {
      throw new TabctlError('E_BAD_REQUEST', `No recorded request with id "${id}".`, {
        hint: `Take ids from \`tabctl network read\` (the log keeps the last ${NETWORK_CAPACITY} requests).`,
      });
    }
    if (entry.failed)
      throw new TabctlError(
        'E_BAD_REQUEST',
        `Request ${id} failed (${entry.error ?? 'error'}); it has no body.`,
      );
    if (!entry.finished)
      throw new TabctlError('E_BAD_REQUEST', `Request ${id} is still loading.`, {
        hint: 'Wait for it (`tabctl wait idle`), then read the body. A response the page never reads stays in flight.',
      });
    let body = entry.body;
    if (!body) {
      try {
        const got = await sessions.send<{ body: string; base64Encoded: boolean }>(
          tabId,
          'Network.getResponseBody',
          { requestId: id },
        );
        body = { text: got.body, base64: got.base64Encoded };
      } catch (error) {
        throw new TabctlError('E_BAD_REQUEST', `The browser no longer has the body of request ${id}.`, {
          hint: 'Redirects and some cached responses have none. Record with `tabctl network start --capture-bodies` to keep bodies.',
          cause: error,
        });
      }
    }
    let { text, base64 } = body;
    if (base64 && TEXTUAL_MIME.test(entry.mimeType)) {
      const decoded = decodeBase64Text(text);
      if (decoded !== undefined) {
        text = decoded;
        base64 = false;
      }
    }
    const start = Math.min(offset, text.length);
    const end = Math.min(text.length, start + maxChars);
    return {
      id,
      url: entry.url,
      status: entry.status,
      mimeType: entry.mimeType,
      base64,
      text: text.slice(start, end),
      length: text.length,
      offset: start,
      ...(end < text.length ? { nextOffset: end } : {}),
      truncated: end < text.length,
    };
  }

  /** Stops every recording (pause). */
  async releaseAll(): Promise<void> {
    await Promise.all([...this.#tabs.keys()].map((tabId) => this.stop(tabId).catch(() => undefined)));
  }

  async stop(tabId: number): Promise<{ recording: false }> {
    const state = this.#tabs.get(tabId);
    this.#tabs.delete(tabId);
    await state?.stop();
    return { recording: false };
  }

  /**
   * Resolves once no request has been in flight for `idleMs` (CDP: in-flight tracking). Returns false
   * on timeout.
   */
  async waitIdle(tabId: number, idleMs: number, timeoutMs: number): Promise<boolean> {
    const sessions = this.sessions;
    const domains = this.domains;
    if (!sessions || !domains) throw new TabctlError('E_UNSUPPORTED', 'CDP network idle needs the debugger.');
    const inflight = new Set<string>();
    let lastActivity = Date.now();
    const started = (p: unknown) => {
      inflight.add((p as { requestId: string }).requestId);
      lastActivity = Date.now();
    };
    const ended = (p: unknown) => {
      inflight.delete((p as { requestId: string }).requestId);
      lastActivity = Date.now();
    };
    const offs = [
      sessions.on(tabId, 'Network.requestWillBeSent', started),
      sessions.on(tabId, 'Network.loadingFinished', ended),
      sessions.on(tabId, 'Network.loadingFailed', ended),
    ];
    const release = await domains.enable(tabId, 'Network');
    try {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const now = Date.now();
        if (inflight.size === 0 && now - lastActivity >= idleMs) return true;
        if (now >= deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, Math.min(50, Math.max(5, deadline - now))));
      }
    } finally {
      for (const off of offs) off();
      await release();
    }
  }

  #finished(tabId: number, entry: NetworkEntry): void {
    this.sink.emit('network.request', { tabId, ...summarize(entry) });
    const state = this.#tabs.get(tabId);
    if (state?.driver === 'cdp' && state.captureBodies && !entry.failed && entry.size <= MAX_BODY_BYTES) {
      void this.#fetchBody(tabId, state, entry);
    }
  }

  async #fetchBody(tabId: number, state: TabNetwork, entry: NetworkEntry): Promise<void> {
    if (state.bodyBytes >= MAX_BODIES_BYTES || !this.sessions) return;
    try {
      const { body, base64Encoded } = await this.sessions.send<{ body: string; base64Encoded: boolean }>(
        tabId,
        'Network.getResponseBody',
        { requestId: entry.id },
      );
      if (body.length > MAX_BODY_BYTES) return;
      state.bodyBytes += body.length;
      entry.body = { text: body, base64: base64Encoded };
    } catch {
      // No body (redirects, 204, evicted from the browser cache): HAR content stays empty.
    }
  }

  async #startCdp(
    tabId: number,
    state: TabNetwork,
  ): Promise<{ stop: () => Promise<void>; unsubscribe: () => void }> {
    const sessions = this.sessions;
    const domains = this.domains;
    if (!sessions || !domains) throw new Error('CDP network recording without a debugger.');
    const log = state.log;
    const offs = [
      sessions.on(tabId, 'Network.requestWillBeSent', (p) =>
        log.requestWillBeSent(p as Parameters<NetworkLog['requestWillBeSent']>[0]),
      ),
      sessions.on(tabId, 'Network.responseReceived', (p) =>
        log.responseReceived(p as Parameters<NetworkLog['responseReceived']>[0]),
      ),
      sessions.on(tabId, 'Network.loadingFinished', (p) =>
        log.loadingFinished(p as Parameters<NetworkLog['loadingFinished']>[0]),
      ),
      sessions.on(tabId, 'Network.loadingFailed', (p) =>
        log.loadingFailed(p as Parameters<NetworkLog['loadingFailed']>[0]),
      ),
    ];
    const unsubscribe = () => {
      for (const off of offs.splice(0)) off();
    };
    let release: () => Promise<void>;
    try {
      release = await domains.enable(tabId, 'Network', { maxPostDataSize: 65536 });
    } catch (error) {
      unsubscribe();
      throw error;
    }
    return {
      unsubscribe,
      stop: async () => {
        unsubscribe();
        await release();
      },
    };
  }

  #startWebRequest(tabId: number, state: TabNetwork): () => Promise<void> {
    const webRequest = this.api.webRequest;
    if (!webRequest) throw new Error('webRequest is unavailable.');
    const filter = { urls: ['<all_urls>'], tabId };
    const log = state.log;
    const onStart = (d: WebRequestDetails) => log.webRequestStarted(d);
    const onDone = (d: WebRequestDetails) => log.webRequestCompleted(d);
    const onError = (d: WebRequestDetails) => log.webRequestFailed(d);
    webRequest.onBeforeRequest.addListener(onStart, filter);
    webRequest.onCompleted.addListener(onDone, filter, ['responseHeaders']);
    webRequest.onErrorOccurred.addListener(onError, filter);
    return async () => {
      webRequest.onBeforeRequest.removeListener(onStart);
      webRequest.onCompleted.removeListener(onDone);
      webRequest.onErrorOccurred.removeListener(onError);
    };
  }
}
