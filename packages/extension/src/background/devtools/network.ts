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
    const cdp = this.drivers.select('preferred').kind === 'cdp';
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
        state.stop = started.stop;
        state.unsubscribe = started.unsubscribe;
      } else state.stop = this.#startWebRequest(tabId, state);
    } catch (error) {
      this.#tabs.delete(tabId);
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
