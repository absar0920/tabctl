import { TabctlError } from '@tabctl/protocol';
import type {
  BrowserApi,
  Tab,
  TabChangeInfo,
  WebNavigationDetails,
  WebRequestDetails,
} from '../browser/api.js';
import type { PageScripts } from '../drivers/scripts.js';
import { backoffInterval, sleep, unlessNavigating } from '../util/time.js';
import { compileUrlPattern } from './url-pattern.js';

export type LoadState = 'domcontentloaded' | 'load' | 'networkidle';
/** `wait` param of navigation commands. */
export type WaitUntil = LoadState | 'none';

/** Quiet period that counts as "network idle" (SPEC: no requests for 500 ms). */
export const NETWORK_IDLE_MS = 500;

export interface PendingNavigation {
  /** Resolves when the new document reached the state; rejects with E_NAVIGATION / E_TIMEOUT. */
  readonly done: Promise<void>;
  /** Resolves once a navigation of the tab's top frame was seen starting (never rejects). */
  readonly started: Promise<void>;
  /**
   * HTTP status of the last top-frame document response seen while armed (`webRequest`), if any:
   * history and bfcache restores, `data:`/`about:` documents and same-document navigations have none.
   */
  httpStatus(): number | undefined;
  /**
   * How far the new document got: `domcontentloaded` once its DOM was parsed, `committed` once it
   * replaced the old one, undefined before. Tells a page that never fired `load` from a dead one.
   */
  reached(): Progress | undefined;
  cancel(): void;
}

/**
 * Waits for tab navigations and load states using `webNavigation` (precise, per frame) with
 * `tabs.onUpdated` as the portable fallback.
 */
export interface NavigationWaiter {
  /**
   * Arms a waiter *before* triggering a navigation, so fast loads are not missed. States reached by
   * the document that was loaded before arming are ignored.
   */
  expect(tabId: number, state: LoadState, timeoutMs: number): PendingNavigation;
  /** Waits until the tab's current document reached `state` (resolves at once when it already has). */
  waitForState(tabId: number, state: LoadState, timeoutMs: number): Promise<void>;
  /** Waits until the tab URL matches a pattern (substring, glob with *, or /regex/). Returns the URL. */
  waitForUrl(tabId: number, pattern: string, timeoutMs: number): Promise<string>;
  /** Waits until no resource finished loading for `idleMs`. Returns false on timeout. */
  networkIdle(tabId: number, idleMs: number, timeoutMs: number): Promise<boolean>;
}

/** How far a new document got while a waiter watched it. */
export type Progress = 'committed' | 'domcontentloaded' | 'load';

/**
 * E_TIMEOUT of a load wait. `data.reached` says how far the document got: navigation commands treat a
 * page whose DOM is ready (`domcontentloaded` or later) as loaded, with a warning (see
 * {@link domReadyTimeout}); heavy pages often never fire `load` or never go network-idle.
 */
const timeoutError = (what: string, ms: number, reached?: Progress) =>
  new TabctlError('E_TIMEOUT', `Timed out after ${ms} ms waiting for ${what}.`, {
    hint: 'Pass --wait domcontentloaded (or --wait none, then `tabctl wait` for an element), or increase --timeout.',
    ...(reached ? { data: { reached } } : {}),
  });

/**
 * For a load wait that timed out after the document's DOM was ready: the state it did reach and a
 * warning for the result. Undefined for any other error (which should be rethrown).
 */
export function domReadyTimeout(error: unknown): { reached: Progress; warning: string } | undefined {
  if (!(error instanceof TabctlError) || error.code !== 'E_TIMEOUT') return undefined;
  const reached = (error.data as { reached?: Progress } | undefined)?.reached;
  if (reached !== 'domcontentloaded' && reached !== 'load') return undefined;
  return {
    reached,
    warning: `${error.message} The page is there (reached "${reached}") but still loading; returned anyway. Check for the element you need with \`tabctl wait\`.`,
  };
}

const closedError = (tabId: number) => new TabctlError('E_TAB_NOT_FOUND', `Tab ${tabId} was closed.`);

/** Isolated-world global holding the per-document network activity tracker. */
const ACTIVITY_KEY = '__tabctlNetworkActivity';

/** What one in-page read of the tracker reports (page clock, epoch ms). */
export interface NetworkActivity {
  /** When the last resource finished loading, or when the tracker was installed if later. */
  last: number;
  now: number;
}

/**
 * In-page read of network activity. The first call in a document installs a tracker (a
 * `PerformanceObserver` for resource entries; its install time counts as activity, so quiet is measured
 * from the first probe on); every call also scans the resource-timing buffer, which sees entries the
 * observer has not delivered yet. Only reads and stores timestamps: the waiting (and its deadline) runs
 * in the service worker, because page timers are throttled in background tabs (agent tabs are).
 */
function pageNetworkActivity(key: string): NetworkActivity {
  const clock = () => performance.timeOrigin + performance.now();
  const store = window as unknown as Record<string, { last: number } | undefined>;
  let tracker = store[key];
  if (!tracker) {
    const created = { last: clock() };
    tracker = created;
    store[key] = created;
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const end = performance.timeOrigin + (entry as PerformanceResourceTiming).responseEnd;
          if (end > created.last) created.last = end;
        }
      }).observe({ type: 'resource', buffered: false });
    } catch {
      // No observer: the buffer scan below still sees entries (until the buffer is full).
    }
  }
  for (const entry of performance.getEntriesByType('resource')) {
    const end = performance.timeOrigin + (entry as PerformanceResourceTiming).responseEnd;
    if (end > tracker.last) tracker.last = end;
  }
  return { last: tracker.last, now: clock() };
}

/** Resolves undefined when `promise` has not settled within `ms` (its later outcome is ignored). */
function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * `webNavigation.onErrorOccurred` errors of a cancelled load: Chromium's `net::ERR_ABORTED`, Gecko's
 * NS_BINDING_ABORTED ("Error code 2152398850") and NS_ERROR_ABORT ("Error code 2147500036"). Firefox emits
 * these when it restarts a navigation in another content process (right before the same URL commits) and
 * when a site's script or redirect replaces the navigation with another one.
 */
export function isAbortedNavigation(error: string | undefined): boolean {
  return error === 'net::ERR_ABORTED' || /^Error code (2152398850|2147500036)\b/.test(error ?? '');
}

/** Gecko's numeric `nsresult` navigation errors ("Error code N") → their names. */
const GECKO_ERRORS: Readonly<Record<string, string>> = {
  '2147500036': 'NS_ERROR_ABORT (the navigation was cancelled, e.g. replaced by a redirect)',
  '2147500037': 'NS_ERROR_FAILURE',
  '2152398850': 'NS_BINDING_ABORTED (the load was cancelled)',
  '2152398858': 'NS_ERROR_MALFORMED_URI (invalid URL)',
  '2152398861': 'NS_ERROR_CONNECTION_REFUSED (connection refused)',
  '2152398862': 'NS_ERROR_NET_TIMEOUT (the connection timed out)',
  '2152398864': 'NS_ERROR_OFFLINE (the browser is offline)',
  '2152398866': 'NS_ERROR_UNKNOWN_PROTOCOL (unknown URL scheme)',
  '2152398867': 'NS_ERROR_PORT_ACCESS_NOT_ALLOWED (port blocked by the browser)',
  '2152398868': 'NS_ERROR_NET_RESET (the connection was reset)',
  '2152398877': 'NS_ERROR_CORRUPTED_CONTENT (corrupted response)',
  '2152398878': 'NS_ERROR_UNKNOWN_HOST (DNS lookup failed)',
  '2152398879': 'NS_ERROR_REDIRECT_LOOP (too many redirects)',
  '2152398890': 'NS_ERROR_UNKNOWN_PROXY_HOST (proxy not found)',
  '2152398919': 'NS_ERROR_NET_INTERRUPT (the connection was interrupted)',
  '2152398920': 'NS_ERROR_PROXY_CONNECTION_REFUSED (proxy refused the connection)',
  '2152857618': 'NS_ERROR_FILE_NOT_FOUND (file not found)',
};

/** A navigation error as people read it: Firefox's "Error code 2152398878" gets its name. */
export function describeNavigationError(error: string | undefined): string {
  if (!error) return 'unknown error';
  const code = /^Error code (\d+)\b/.exec(error)?.[1];
  const name = code === undefined ? undefined : GECKO_ERRORS[code];
  return name ? `${name}, ${error}` : error;
}

const settledLoad = (tab: Tab): boolean => tab.status === 'complete' && !tab.pendingUrl;

export class BrowserNavigationWaiter implements NavigationWaiter {
  constructor(
    private readonly api: BrowserApi,
    private readonly scripts: PageScripts,
  ) {}

  expect(tabId: number, state: LoadState, timeoutMs: number, alreadyStarted = false): PendingNavigation {
    const { tabs, webNavigation: nav } = this.api;
    const started = Date.now();
    let navigating = alreadyStarted;
    let markStarted: () => void = () => {};
    const startSeen = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    if (alreadyStarted) markStarted();
    let cleanup = (): void => {};
    let httpStatus: number | undefined;
    let progress: Progress | undefined;
    // Response headers of the tab's top-frame documents (the last one wins: redirects come first).
    const web = this.api.webRequest;
    const onHeaders = (d: WebRequestDetails) => {
      if (d.tabId === tabId && d.type === 'main_frame' && typeof d.statusCode === 'number')
        httpStatus = d.statusCode;
    };
    try {
      web?.onHeadersReceived?.addListener(onHeaders, { urls: ['<all_urls>'], tabId, types: ['main_frame'] });
    } catch {
      // No host permission for some URLs (or no webRequest): the status stays unknown.
    }
    const stopHeaders = () => web?.onHeadersReceived?.removeListener(onHeaders);
    let finish: (error?: Error) => void = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => finish(timeoutError(`"${state}"`, timeoutMs, progress)), timeoutMs);
      finish = (error) => {
        cleanup();
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      let reachedLoad = false;
      const reached = () => {
        if (reachedLoad) return;
        reachedLoad = true;
        progress = 'load';
        if (state !== 'networkidle') return finish();
        cleanup();
        const left = Math.max(0, timeoutMs - (Date.now() - started));
        this.networkIdle(tabId, NETWORK_IDLE_MS, left).then(
          (idle) => finish(idle ? undefined : timeoutError('network idle', timeoutMs, 'load')),
          (error: Error) => finish(error),
        );
      };
      // Events are delivered asynchronously: a late "complete" of the initial about:blank of a new tab
      // (or of the previous document) must not count, so confirm against the tab's current state.
      const confirm = (needComplete: boolean) => {
        tabs.get(tabId).then(
          (tab) => {
            if (!tab.pendingUrl && (!needComplete || tab.status === 'complete')) reached();
          },
          () => finish(closedError(tabId)),
        );
      };
      const loaded = () => confirm(true);
      const top = (d: WebNavigationDetails) => d.tabId === tabId && d.frameId === 0;
      const onStart = (d: WebNavigationDetails) => {
        if (!top(d)) return;
        navigating = true;
        markStarted();
      };
      const onCommitted = (d: WebNavigationDetails) => {
        onStart(d);
        if (top(d)) progress = 'committed';
      };
      const onSameDocument = (d: WebNavigationDetails) => {
        if (!top(d)) return;
        markStarted();
        reached();
      };
      const onDcl = (d: WebNavigationDetails) => {
        if (!top(d) || !navigating) return;
        progress = 'domcontentloaded';
        if (state === 'domcontentloaded') confirm(false);
      };
      const onCompleted = (d: WebNavigationDetails) => {
        if (top(d) && navigating) loaded();
      };
      const onError = (d: WebNavigationDetails) => {
        if (!top(d)) return;
        if (isAbortedNavigation(d.error)) {
          // Superseded by another navigation or turned into a download: done if nothing else loads.
          loaded();
          return;
        }
        finish(
          new TabctlError(
            'E_NAVIGATION',
            `Navigation to ${d.url} failed: ${describeNavigationError(d.error)}.`,
          ),
        );
      };
      const onUpdated = (id: number, change: TabChangeInfo) => {
        if (id !== tabId) return;
        if (change.status === 'loading') {
          navigating = true;
          markStarted();
        }
        // Either source may report first (bfcache restores can skip webNavigation.onCompleted).
        else if (change.status === 'complete' && navigating) confirm(state !== 'domcontentloaded');
      };
      const onRemoved = (id: number) => {
        if (id === tabId) finish(closedError(tabId));
      };
      tabs.onUpdated.addListener(onUpdated);
      tabs.onRemoved.addListener(onRemoved);
      if (nav) {
        nav.onBeforeNavigate.addListener(onStart);
        nav.onCommitted.addListener(onCommitted);
        nav.onHistoryStateUpdated.addListener(onSameDocument);
        nav.onReferenceFragmentUpdated.addListener(onSameDocument);
        nav.onDOMContentLoaded.addListener(onDcl);
        nav.onCompleted.addListener(onCompleted);
        nav.onErrorOccurred.addListener(onError);
      }
      cleanup = () => {
        cleanup = () => {};
        tabs.onUpdated.removeListener(onUpdated);
        tabs.onRemoved.removeListener(onRemoved);
        if (nav) {
          nav.onBeforeNavigate.removeListener(onStart);
          nav.onCommitted.removeListener(onCommitted);
          nav.onHistoryStateUpdated.removeListener(onSameDocument);
          nav.onReferenceFragmentUpdated.removeListener(onSameDocument);
          nav.onDOMContentLoaded.removeListener(onDcl);
          nav.onCompleted.removeListener(onCompleted);
          nav.onErrorOccurred.removeListener(onError);
        }
      };
    });
    // The headers listener outlives `cleanup` (which runs before a networkidle wait), until settled.
    done.then(stopHeaders, stopHeaders);
    return {
      done,
      started: startSeen,
      httpStatus: () => httpStatus,
      reached: () => progress,
      cancel: () => {
        cleanup();
        stopHeaders();
        clearTimeout(timer);
        finish = () => {};
      },
    };
  }

  async waitForState(tabId: number, state: LoadState, timeoutMs: number): Promise<void> {
    const pending = this.expect(tabId, state, timeoutMs, true);
    let tab: Tab;
    try {
      tab = await this.api.tabs.get(tabId);
    } catch {
      pending.cancel();
      throw closedError(tabId);
    }
    if (!settledLoad(tab)) return pending.done;
    pending.cancel();
    if (state !== 'networkidle') return;
    if (!(await this.networkIdle(tabId, NETWORK_IDLE_MS, timeoutMs)))
      throw timeoutError('network idle', timeoutMs, 'load');
  }

  waitForUrl(tabId: number, pattern: string, timeoutMs: number): Promise<string> {
    const matches = compileUrlPattern(pattern);
    const { tabs } = this.api;
    return new Promise<string>((resolve, reject) => {
      const done = (error: Error | undefined, url = '') => {
        clearTimeout(timer);
        tabs.onUpdated.removeListener(onUpdated);
        tabs.onRemoved.removeListener(onRemoved);
        if (error) reject(error);
        else resolve(url);
      };
      const timer = setTimeout(() => done(timeoutError(`a URL matching ${pattern}`, timeoutMs)), timeoutMs);
      const onUpdated = (id: number, change: TabChangeInfo) => {
        if (id === tabId && change.url && matches(change.url)) done(undefined, change.url);
      };
      const onRemoved = (id: number) => {
        if (id === tabId) done(closedError(tabId));
      };
      tabs.onUpdated.addListener(onUpdated);
      tabs.onRemoved.addListener(onRemoved);
      tabs.get(tabId).then(
        (tab) => {
          const url = tab.pendingUrl || tab.url || '';
          if (matches(url)) done(undefined, url);
        },
        () => done(closedError(tabId)),
      );
    });
  }

  /**
   * Polls the page's activity tracker ({@link pageNetworkActivity}) from the service worker until no
   * resource finished loading for `idleMs`; false once `timeoutMs` ran out (a hung page call, e.g. under
   * a dialog, counts as not idle). A probe that hits a navigation is retried.
   */
  async networkIdle(tabId: number, idleMs: number, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (let attempt = 0; ; attempt++) {
      const left = deadline - Date.now();
      const probe = this.scripts.run(tabId, pageNetworkActivity, [ACTIVITY_KEY], { injectImmediately: true });
      probe.catch(() => undefined); // may settle after the deadline
      const activity = await within(
        unlessNavigating(() => probe),
        Math.max(0, left),
      );
      const quietFor = activity ? activity.now - activity.last : 0;
      if (activity && quietFor >= idleMs) return true;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      const interval = activity ? Math.max(10, Math.min(100, idleMs - quietFor)) : backoffInterval(attempt);
      await sleep(Math.min(interval, remaining));
    }
  }
}
