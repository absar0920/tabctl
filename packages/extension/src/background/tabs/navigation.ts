import { TabctlError } from '@tabctl/protocol';
import type {
  BrowserApi,
  Tab,
  TabChangeInfo,
  WebNavigationDetails,
  WebRequestDetails,
} from '../browser/api.js';
import type { PageScripts } from '../drivers/scripts.js';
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

const timeoutError = (what: string, ms: number) =>
  new TabctlError('E_TIMEOUT', `Timed out after ${ms} ms waiting for ${what}.`, {
    hint: 'Increase --timeout, or pass --wait none and poll with `tabctl tab wait`.',
  });

const closedError = (tabId: number) => new TabctlError('E_TAB_NOT_FOUND', `Tab ${tabId} was closed.`);

/** In-page probe: resolves true once no resource entry was added for `idleMs` (false on timeout). */
function pageNetworkIdle(idleMs: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const start = performance.now();
    let last = start;
    let observer: PerformanceObserver | undefined;
    try {
      observer = new PerformanceObserver(() => {
        last = performance.now();
      });
      observer.observe({ type: 'resource', buffered: false });
    } catch {
      observer = undefined;
    }
    const tick = () => {
      const now = performance.now();
      if (now - last >= idleMs || now - start >= timeoutMs) {
        observer?.disconnect();
        resolve(now - last >= idleMs);
      } else {
        setTimeout(tick, Math.min(50, idleMs));
      }
    };
    tick();
  });
}

/**
 * `webNavigation.onErrorOccurred` errors of a cancelled load: Chromium's `net::ERR_ABORTED`, Gecko's
 * NS_BINDING_ABORTED (reported as "Error code 2152398850"). Firefox also emits the latter when it restarts
 * a navigation in another content process, right before the same URL commits.
 */
export function isAbortedNavigation(error: string | undefined): boolean {
  return error === 'net::ERR_ABORTED' || /^Error code 2152398850\b/.test(error ?? '');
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
      timer = setTimeout(() => finish(timeoutError(`"${state}"`, timeoutMs)), timeoutMs);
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
        if (state !== 'networkidle') return finish();
        cleanup();
        const left = Math.max(0, timeoutMs - (Date.now() - started));
        this.networkIdle(tabId, NETWORK_IDLE_MS, left).then(
          (idle) => finish(idle ? undefined : timeoutError('network idle', timeoutMs)),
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
      const onSameDocument = (d: WebNavigationDetails) => {
        if (!top(d)) return;
        markStarted();
        reached();
      };
      const onDcl = (d: WebNavigationDetails) => {
        if (top(d) && navigating && state === 'domcontentloaded') confirm(false);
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
          new TabctlError('E_NAVIGATION', `Navigation to ${d.url} failed: ${d.error ?? 'unknown error'}.`),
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
        nav.onCommitted.addListener(onStart);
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
          nav.onCommitted.removeListener(onStart);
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
      throw timeoutError('network idle', timeoutMs);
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

  networkIdle(tabId: number, idleMs: number, timeoutMs: number): Promise<boolean> {
    return this.scripts.run(tabId, pageNetworkIdle, [idleMs, timeoutMs]);
  }
}
