import { DEBUGGER_IDLE_DETACH_MS, TabctlError } from '@tabctl/protocol';
import { Emitter } from '../../shared/emitter.js';
import type { Logger } from '../../shared/logger.js';
import {
  type Debuggee,
  type DebuggerApi,
  type DebuggerSession,
  errorMessage,
  type Tab,
  type TabChangeInfo,
  type TabsApi,
} from '../browser/api.js';
import { dialogOpenError, HANDLE_DIALOG, type PendingDialogs } from '../devtools/pending-dialogs.js';
import { isExtensionFrameBlock, toTabctlError } from '../dispatch/errors.js';
import type { GroupProvider } from '../groups/provider.js';
import type { TabAccess } from '../tabs/access.js';
import { extensionPageError, isExtensionUrl } from '../tabs/url-policy.js';

export const CDP_VERSION = '1.3';
/**
 * Enabled on every attach and kept enabled for the session's lifetime: `Page.javascriptDialogOpening`
 * must be seen for every dialog, including one opened by the agent's own click (CdpDomains never sends
 * enable/disable for it).
 */
export const BASELINE_DOMAINS: ReadonlySet<string> = new Set(['Page']);

export type CdpEventListener = (params: unknown, method: string, sessionId?: string) => void;

/** How long the ownership probe of an existing attachment may take before it counts as ours. */
const ADOPT_PROBE_MS = 1_000;

/**
 * How long a tab whose page refused the debugger (a frame of another extension in it) is left to page
 * scripts before the debugger is tried again. Also cleared when the tab loads a new document.
 */
export const DEBUGGER_BLOCKED_MS = 60_000;

interface TabSession {
  attached: Promise<void>;
  holds: number;
  /** Commands awaiting their response: a session is never idle while one runs. */
  inflight: number;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
}

/**
 * Manages `chrome.debugger` attachments: attaches lazily per tab on first use, detaches after
 * {@link DEBUGGER_IDLE_DETACH_MS} without commands (unless held by a long-running capture), when the tab
 * leaves its agent group, or when the user cancels the debugging infobar. One browser `onEvent`
 * listener fans CDP events out to per-tab, per-method subscribers. Never attaches to (and detaches
 * from) a tab showing an extension page: CDP there would evaluate code with the extension's privileges.
 */
export interface CdpSessions {
  /**
   * Sends a command, attaching first when needed. Refused (E_TAB_NOT_CONTROLLED / E_PERMISSION) when the
   * tab is not under agent control right now (see {@link TabAccess}), so multi-step commands stop at
   * their next step when the tab leaves its group or the user pauses.
   */
  send<T = unknown>(tabId: number, method: string, params?: object, sessionId?: string): Promise<T>;
  /**
   * Cleanup path: sends only over an existing attachment and never attaches (resolves undefined when
   * the debugger is not attached). Not subject to {@link TabAccess}: it undoes the agent's own effects.
   */
  sendIfAttached<T = unknown>(tabId: number, method: string, params?: object): Promise<T | undefined>;
  /** Keeps the debugger attached (e.g. console/network capture) until the returned release is called. */
  hold(tabId: number): Promise<() => void>;
  /** Subscribes to a CDP event of a tab (`*` for all). Does not attach by itself. */
  on(tabId: number, method: string, listener: CdpEventListener): () => void;
  /** Fires after the debugger detached from a tab (any reason). */
  onDetach(listener: (event: { tabId: number; reason: string }) => void): () => void;
  /** Fires once the debugger attached to a tab (before any command of the caller is sent). */
  onAttach(listener: (event: { tabId: number }) => void): () => void;
  isAttached(tabId: number): boolean;
  /**
   * True for a while after the browser refused the debugger on this tab because its page contains a
   * frame of another extension ({@link DEBUGGER_BLOCKED_MS}, or until the tab loads a new document).
   * Drivers use page scripts for such a tab.
   */
  isBlocked(tabId: number): boolean;
  detach(tabId: number): Promise<void>;
  /** Detaches from every tab (pause): drops all CDP state (init scripts, overrides, captures). */
  detachAll(): Promise<void>;
}

export class DebuggerSessions implements CdpSessions {
  readonly #sessions = new Map<number, TabSession>();
  /** tabId → method → listeners. Independent of attachment so subscriptions survive re-attaching. */
  readonly #listeners = new Map<number, Map<string, Set<CdpEventListener>>>();
  readonly #detached = new Emitter<{ tabId: number; reason: string }>();
  readonly #attached = new Emitter<{ tabId: number }>();
  /** tabId → rejecters of commands in flight (failed at once when a dialog blocks the page). */
  readonly #inflight = new Map<number, Set<(error: unknown) => void>>();
  /** tabId → detach in progress: a new attach waits for it (else Chrome reports "already attached"). */
  readonly #detaching = new Map<number, Promise<void>>();
  /** tabId → until when the debugger is not tried on it (its page refused it). */
  readonly #blocked = new Map<number, number>();
  readonly #unsubscribeGroups: () => void;
  readonly #unsubscribeDialogs: () => void;

  constructor(
    private readonly debuggerApi: DebuggerApi,
    private readonly tabs: Pick<TabsApi, 'get' | 'onUpdated'>,
    groups: GroupProvider,
    private readonly access: TabAccess,
    private readonly dialogs: PendingDialogs,
    private readonly logger: Logger,
    private readonly idleMs = DEBUGGER_IDLE_DETACH_MS,
    private readonly blockedMs = DEBUGGER_BLOCKED_MS,
  ) {
    this.#unsubscribeDialogs = dialogs.onOpen(({ tabId, dialog }) => {
      // A blocked page never answers: fail what is in flight instead of letting it time out.
      for (const reject of this.#inflight.get(tabId) ?? []) reject(dialogOpenError(tabId, dialog));
    });
    debuggerApi.onEvent.addListener(this.#onEvent);
    debuggerApi.onDetach.addListener(this.#onDetach);
    tabs.onUpdated.addListener(this.#onTabUpdated);
    this.#unsubscribeGroups = groups.onEvent((event) => {
      if (event.type !== 'tab.removed') return;
      this.#listeners.delete(event.tabId);
      this.#blocked.delete(event.tabId);
      void this.detach(event.tabId);
    });
  }

  async send<T = unknown>(tabId: number, method: string, params?: object, sessionId?: string): Promise<T> {
    try {
      return await this.#send<T>(tabId, method, params, sessionId);
    } catch (error) {
      if (isExtensionFrameBlock(error)) {
        this.#blocked.set(tabId, Date.now() + this.blockedMs);
        this.logger.debug(`tab ${tabId} refused the debugger (a frame of another extension)`);
      }
      throw error;
    }
  }

  async #send<T>(tabId: number, method: string, params?: object, sessionId?: string): Promise<T> {
    const session = await this.#ready(tabId, method);
    const target: DebuggerSession = sessionId ? { tabId, sessionId } : { tabId };
    try {
      return (await this.#run(tabId, session, target, method, params)) as T;
    } catch (error) {
      if (!/not attached/i.test(errorMessage(error))) throw cdpError(method, error);
      // Detached behind our back without an onDetach event (e.g. renderer swap). Everything tied to the
      // old attachment is gone (enabled domains, overrides, holds): tell dependants like a real detach,
      // so they re-enable what they need on the new one. Then re-attach once (if still allowed) and retry.
      if (this.#sessions.get(tabId) === session) {
        this.#forget(tabId);
        this.#detached.emit({ tabId, reason: 'not_attached' });
      }
      const next = await this.#ready(tabId, method);
      try {
        return (await this.#run(tabId, next, target, method, params)) as T;
      } catch (retryError) {
        throw cdpError(method, retryError);
      }
    }
  }

  /** One command over `session`, counted in flight (never idle-detached meanwhile). */
  async #run(
    tabId: number,
    session: TabSession,
    target: DebuggerSession,
    method: string,
    params: object | undefined,
  ): Promise<unknown> {
    session.inflight++;
    this.#clearIdle(session);
    try {
      return await this.#command(tabId, target, method, params);
    } finally {
      session.inflight--;
      if (this.#sessions.get(tabId) === session) this.#touch(tabId, session);
    }
  }

  async sendIfAttached<T = unknown>(tabId: number, method: string, params?: object): Promise<T | undefined> {
    const session = this.#sessions.get(tabId);
    if (!session) return undefined;
    try {
      await session.attached;
    } catch {
      return undefined;
    }
    if (this.#sessions.get(tabId) !== session) return undefined;
    try {
      return (await this.debuggerApi.sendCommand({ tabId }, method, params)) as T;
    } catch (error) {
      if (/not attached/i.test(errorMessage(error))) return undefined;
      throw cdpError(method, error);
    }
  }

  async hold(tabId: number): Promise<() => void> {
    const session = await this.#ready(tabId, undefined);
    session.holds++;
    this.#clearIdle(session);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = this.#sessions.get(tabId);
      if (current !== session) return;
      session.holds = Math.max(0, session.holds - 1);
      this.#touch(tabId, session);
    };
  }

  /**
   * The attached session of a tab the agent may act on now. Checked before attaching and again once
   * attached: a tab that left agent control while the attach was in flight is detached at once. While
   * a dialog blocks the page only the command closing it may be sent (`method` undefined: a hold).
   */
  async #ready(tabId: number, method: string | undefined): Promise<TabSession> {
    this.access.assertControlled(tabId);
    if (method !== undefined && method !== HANDLE_DIALOG) this.dialogs.assertNone(tabId);
    const session = this.#session(tabId);
    await session.attached;
    try {
      this.access.assertControlled(tabId);
    } catch (error) {
      void this.detach(tabId);
      throw error;
    }
    return session;
  }

  /** Sends a command that fails with E_DIALOG_OPEN as soon as a dialog blocks the page. */
  #command(tabId: number, target: DebuggerSession, method: string, params?: object): Promise<unknown> {
    const response = this.debuggerApi.sendCommand(target, method, params);
    if (method === HANDLE_DIALOG) return response;
    return new Promise((resolve, reject) => {
      let set = this.#inflight.get(tabId);
      if (!set) {
        set = new Set();
        this.#inflight.set(tabId, set);
      }
      const current = set;
      current.add(reject);
      response.then(resolve, reject).finally(() => {
        current.delete(reject);
        if (current.size === 0 && this.#inflight.get(tabId) === current) this.#inflight.delete(tabId);
      });
    });
  }

  on(tabId: number, method: string, listener: CdpEventListener): () => void {
    let byMethod = this.#listeners.get(tabId);
    if (!byMethod) {
      byMethod = new Map();
      this.#listeners.set(tabId, byMethod);
    }
    let set = byMethod.get(method);
    if (!set) {
      set = new Set();
      byMethod.set(method, set);
    }
    set.add(listener);
    return () => {
      const methods = this.#listeners.get(tabId);
      const current = methods?.get(method);
      if (!methods || !current) return;
      current.delete(listener);
      if (current.size === 0) methods.delete(method);
      if (methods.size === 0) this.#listeners.delete(tabId);
    };
  }

  onDetach(listener: (event: { tabId: number; reason: string }) => void): () => void {
    return this.#detached.on(listener);
  }

  onAttach(listener: (event: { tabId: number }) => void): () => void {
    return this.#attached.on(listener);
  }

  isAttached(tabId: number): boolean {
    return this.#sessions.has(tabId);
  }

  isBlocked(tabId: number): boolean {
    const until = this.#blocked.get(tabId);
    if (until === undefined) return false;
    if (Date.now() < until) return true;
    this.#blocked.delete(tabId);
    return false;
  }

  async detach(tabId: number): Promise<void> {
    const session = this.#sessions.get(tabId);
    if (!session) return;
    this.#forget(tabId);
    const done = (async () => {
      try {
        await session.attached;
        await this.debuggerApi.detach({ tabId });
      } catch {
        // Already detached or the tab is gone.
      }
    })();
    this.#detaching.set(tabId, done);
    try {
      await done;
    } finally {
      if (this.#detaching.get(tabId) === done) this.#detaching.delete(tabId);
    }
    this.#detached.emit({ tabId, reason: 'detached' });
  }

  async detachAll(): Promise<void> {
    await Promise.all([...this.#sessions.keys()].map((tabId) => this.detach(tabId)));
  }

  async dispose(): Promise<void> {
    this.debuggerApi.onEvent.removeListener(this.#onEvent);
    this.debuggerApi.onDetach.removeListener(this.#onDetach);
    this.tabs.onUpdated.removeListener(this.#onTabUpdated);
    this.#unsubscribeGroups();
    this.#unsubscribeDialogs();
    await Promise.all([...this.#sessions.keys()].map((tabId) => this.detach(tabId)));
    this.#detached.clear();
  }

  #session(tabId: number): TabSession {
    let session = this.#sessions.get(tabId);
    if (session) return session;
    const attached = this.#attach(tabId).catch((error: unknown) => {
      if (this.#sessions.get(tabId) === session) this.#sessions.delete(tabId);
      throw error;
    });
    session = { attached, holds: 0, inflight: 0, idleTimer: undefined };
    this.#sessions.set(tabId, session);
    return session;
  }

  async #attach(tabId: number): Promise<void> {
    // A detach of the previous session still in flight would make this attach fail: wait for it. Read
    // synchronously: a detach of *this* session started later must not be awaited (it awaits us).
    const previousDetach = this.#detaching.get(tabId);
    let tab: Tab | undefined;
    try {
      tab = await this.tabs.get(tabId);
    } catch {
      tab = undefined; // attach reports the missing tab
    }
    if (tab && (isExtensionUrl(tab.url) || isExtensionUrl(tab.pendingUrl))) throw extensionPageError(tabId);
    await previousDetach;
    try {
      await this.debuggerApi.attach({ tabId }, CDP_VERSION);
    } catch (error) {
      // Chromium reports every double attach as "Another debugger is already attached", including one
      // by this extension (e.g. made by an earlier service worker, attachments outlive it): adopt ours.
      if (!/already attached/i.test(errorMessage(error)) || !(await this.#ownsAttachment(tabId)))
        throw cdpError('attach', error);
      this.logger.debug(`adopted the existing debugger attachment of tab ${tabId}`);
    }
    this.#attached.emit({ tabId });
    // Not awaited: with a dialog already open Page.enable would hang (the dialog is not seen then).
    for (const domain of BASELINE_DOMAINS) {
      this.debuggerApi
        .sendCommand({ tabId }, `${domain}.enable`)
        .catch((error: unknown) => this.logger.debug(`${domain}.enable failed for tab ${tabId}`, error));
    }
    await this.#emulateFocus(tabId);
  }

  /**
   * Whether the attachment Chrome reports is this extension's: commands only reach a tab this extension
   * is attached to, a foreign client (DevTools, another extension) makes them fail at once with "not
   * attached". Any other outcome (an answer, a protocol error, or no answer in time because a dialog
   * blocks the page) means the command reached our session.
   */
  async #ownsAttachment(tabId: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const probe = this.debuggerApi.sendCommand({ tabId }, 'Page.getFrameTree').then(
      () => true,
      (error: unknown) => !/not attached/i.test(errorMessage(error)),
    );
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), ADOPT_PROBE_MS);
    });
    try {
      return await Promise.race([probe, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Agent tabs are usually background tabs, which are hidden: they produce no animation frames, so
   * rAF-aligned input (`mouseMoved`) is never dispatched and `Input.dispatchMouseEvent` hangs. Focus
   * emulation makes the page visible and focused while the debugger is attached (cleared on detach).
   */
  async #emulateFocus(tabId: number): Promise<void> {
    try {
      await this.debuggerApi.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: true });
    } catch (error) {
      this.logger.debug(`focus emulation unavailable for tab ${tabId}: ${errorMessage(error)}`);
    }
  }

  #touch(tabId: number, session: TabSession): void {
    this.#clearIdle(session);
    // A pending dialog can only be closed over this session: never detach for idleness meanwhile.
    if (session.holds > 0 || session.inflight > 0 || this.dialogs.get(tabId)) return;
    session.idleTimer = setTimeout(() => {
      if (this.#sessions.get(tabId) === session && session.holds === 0 && session.inflight === 0) {
        this.logger.debug(`detaching idle debugger from tab ${tabId}`);
        void this.detach(tabId);
      }
    }, this.idleMs);
  }

  #clearIdle(session: TabSession): void {
    clearTimeout(session.idleTimer);
    session.idleTimer = undefined;
  }

  #forget(tabId: number): void {
    const session = this.#sessions.get(tabId);
    if (!session) return;
    this.#clearIdle(session);
    this.#sessions.delete(tabId);
  }

  readonly #onEvent = (source: DebuggerSession, method: string, params?: unknown): void => {
    // Late events of a session we already detached from are not ours to act on.
    if (source.tabId === undefined || !this.#sessions.has(source.tabId)) return;
    const listeners = this.#listeners.get(source.tabId);
    if (!listeners) return;
    for (const key of [method, '*']) {
      const set = listeners.get(key);
      if (!set) continue;
      for (const listener of set) {
        try {
          listener(params, method, source.sessionId);
        } catch (error) {
          this.logger.error(`CDP listener for ${method} failed`, error);
        }
      }
    }
  };

  /** A tab that starts showing an extension page (typed by the user, history) loses the debugger. */
  readonly #onTabUpdated = (tabId: number, change: TabChangeInfo, tab: Tab): void => {
    // A new document may not have the other extension's frame: try the debugger again.
    if (change.status === 'loading') this.#blocked.delete(tabId);
    if (!this.#sessions.has(tabId)) return;
    if (isExtensionUrl(change.url) || isExtensionUrl(tab.pendingUrl)) {
      this.logger.debug(`tab ${tabId} shows an extension page: detaching the debugger`);
      void this.detach(tabId);
    }
  };

  readonly #onDetach = (source: Debuggee, reason: string): void => {
    if (source.tabId === undefined || !this.#sessions.has(source.tabId)) return;
    this.#forget(source.tabId);
    this.#detached.emit({ tabId: source.tabId, reason });
  };
}

/** Maps CDP failures: protocol errors keep their message; access errors get E_PERMISSION etc. */
function cdpError(method: string, error: unknown): TabctlError {
  const mapped = toTabctlError(error);
  if (mapped.code !== 'E_INTERNAL') return mapped;
  return new TabctlError('E_INTERNAL', `CDP ${method} failed: ${mapped.message}`, { cause: error });
}
