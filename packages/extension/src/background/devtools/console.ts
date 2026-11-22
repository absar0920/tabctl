import type { BrowserApi, WebNavigationDetails } from '../browser/api.js';
import type { EventSink } from '../connection/connection.js';
import type { CdpSessions } from '../drivers/cdp-sessions.js';
import type { DriverKind } from '../drivers/driver.js';
import type { PageScripts } from '../drivers/scripts.js';
import type { DriverSelector } from '../drivers/selector.js';
import type { GroupProvider } from '../groups/provider.js';
import type { CdpDomains } from './cdp-domains.js';
import {
  atLeast,
  type ConsoleLevel,
  type ConsoleMessage,
  fromConsoleApi,
  fromException,
  fromLogEntry,
} from './console-format.js';
import type {
  DocumentScriptOwner,
  DocumentScriptRecord,
  DocumentScriptStore,
} from './document-script-store.js';
import type { DocumentScripts } from './document-scripts.js';
import { RingBuffer } from './ring.js';

export const CONSOLE_CAPACITY = 1000;
const HOOK_KEY = '__tabctlConsole';
const SCRIPT_KEY = 'console';

/** Main-world console hook for browsers without the debugger. Self-contained (serialized). */
function installConsoleHook(key: string, capacity: number): void {
  const scope = window as unknown as Record<string, unknown>;
  if (scope[key]) return;
  const buffer: { level: string; text: string; url?: string; line?: number; ts: number }[] = [];
  Object.defineProperty(scope, key, { value: buffer, configurable: true, enumerable: false });
  const fmt = (a: unknown): string => {
    if (typeof a === 'string') return a;
    if (a instanceof Error) return `${a.name}: ${a.message}`;
    try {
      return JSON.stringify(a) ?? String(a);
    } catch {
      return String(a);
    }
  };
  const push = (level: string, text: string, url?: string, line?: number) => {
    buffer.push({ level, text, ts: Date.now(), ...(url ? { url, line } : {}) });
    if (buffer.length > capacity) buffer.shift();
  };
  const target = console as unknown as Record<string, (...args: unknown[]) => void>;
  for (const level of ['debug', 'log', 'info', 'warn', 'error']) {
    const original = target[level];
    if (typeof original !== 'function') continue;
    target[level] = function (this: unknown, ...args: unknown[]) {
      push(level, args.map(fmt).join(' '));
      return original.apply(this, args);
    };
  }
  addEventListener('error', (e) => push('error', `Uncaught ${e.message}`, e.filename, e.lineno));
  addEventListener('unhandledrejection', (e) => push('error', `Uncaught (in promise) ${fmt(e.reason)}`));
}

/** Takes (and empties) the main-world buffer. */
function drainConsoleHook(key: string): unknown[] {
  const buffer = (window as unknown as Record<string, unknown[] | undefined>)[key];
  return buffer ? buffer.splice(0) : [];
}

interface TabConsole {
  driver: DriverKind;
  buffer: RingBuffer<ConsoleMessage>;
  stop(): Promise<void>;
  /** CDP: drops the event subscriptions (they outlive a detach otherwise; see {@link CdpSessions.on}). */
  unsubscribe?: () => void;
}

export interface ConsoleReadOptions {
  level?: ConsoleLevel;
  clear: boolean;
  limit: number;
}

/**
 * Console capture per tab (SPEC console.*): CDP Runtime/Log events when the debugger is available,
 * else a main-world hook re-installed on every navigation. Messages are kept in a ring buffer
 * ({@link CONSOLE_CAPACITY}) and forwarded as `console.message` events. The hook is persisted
 * ({@link DocumentScriptStore}): after a background restart it keeps coming back on navigation (messages
 * buffered by the background before the restart are gone; those still in the page are not).
 */
export class ConsoleService implements DocumentScriptOwner {
  readonly scriptKind = 'console' as const;
  readonly #tabs = new Map<number, TabConsole>();

  constructor(
    api: BrowserApi,
    private readonly drivers: DriverSelector,
    private readonly sessions: CdpSessions | undefined,
    private readonly domains: CdpDomains | undefined,
    private readonly scripts: PageScripts,
    private readonly documents: DocumentScripts,
    private readonly sink: EventSink,
    groups: GroupProvider,
    private readonly store: DocumentScriptStore,
  ) {
    groups.onEvent((event) => {
      if (event.type === 'tab.removed') void this.stop(event.tabId);
    });
    sessions?.onDetach(({ tabId }) => {
      const state = this.#tabs.get(tabId);
      if (state?.driver !== 'cdp') return;
      // The capture ends with the session (domain leases die with it). Its listeners must go too, or a
      // later capture would see every message twice (once through this orphaned state).
      this.#tabs.delete(tabId);
      state.unsubscribe?.();
    });
    api.webNavigation?.onBeforeNavigate.addListener(this.#onBeforeNavigate);
  }

  async start(tabId: number): Promise<{ capturing: true; driver: DriverKind }> {
    const existing = this.#tabs.get(tabId);
    if (existing) return { capturing: true, driver: existing.driver };
    const driver = this.drivers.select('preferred', tabId).kind;
    const buffer = new RingBuffer<ConsoleMessage>(CONSOLE_CAPACITY);
    const state: TabConsole = { driver, buffer, stop: async () => undefined };
    this.#tabs.set(tabId, state);
    try {
      if (driver === 'cdp') {
        const cdp = await this.#startCdp(tabId, buffer);
        await this.#settle(tabId, state, cdp.stop, cdp.unsubscribe);
      } else await this.#settle(tabId, state, await this.#startHook(tabId));
    } catch (error) {
      if (this.#tabs.get(tabId) === state) this.#tabs.delete(tabId);
      throw error;
    }
    return { capturing: true, driver };
  }

  /**
   * Hands the started capture to its state, unless a `stop` (or a detach) dropped that state while
   * the capture was starting: then nothing would ever stop it (domain leases, debugger hold and
   * listeners would leak), so it is stopped now.
   */
  async #settle(
    tabId: number,
    state: TabConsole,
    stop: () => Promise<void>,
    unsubscribe?: () => void,
  ): Promise<void> {
    if (this.#tabs.get(tabId) !== state) {
      await stop().catch(() => undefined);
      return;
    }
    state.stop = stop;
    if (unsubscribe) state.unsubscribe = unsubscribe;
  }

  async read(tabId: number, options: ConsoleReadOptions) {
    if (!this.#tabs.has(tabId)) await this.start(tabId);
    const state = this.#tabs.get(tabId) as TabConsole;
    if (state.driver === 'scripting') await this.#drain(tabId, state);
    const all = state.buffer.toArray().filter((m) => atLeast(m.level, options.level));
    const messages = all.slice(Math.max(0, all.length - options.limit));
    const dropped = state.buffer.dropped;
    if (options.clear) state.buffer.clear();
    return { messages, dropped, driver: state.driver };
  }

  /** Stops every capture (pause). */
  async releaseAll(): Promise<void> {
    await Promise.all([...this.#tabs.keys()].map((tabId) => this.stop(tabId).catch(() => undefined)));
  }

  async stop(tabId: number): Promise<{ capturing: false }> {
    const state = this.#tabs.get(tabId);
    this.#tabs.delete(tabId);
    await state?.stop();
    return { capturing: false };
  }

  #record(tabId: number, buffer: RingBuffer<ConsoleMessage>, message: ConsoleMessage): void {
    buffer.push(message);
    this.sink.emit('console.message', { tabId, ...message });
  }

  async #startCdp(
    tabId: number,
    buffer: RingBuffer<ConsoleMessage>,
  ): Promise<{ stop: () => Promise<void>; unsubscribe: () => void }> {
    const sessions = this.sessions;
    const domains = this.domains;
    if (!sessions || !domains) throw new Error('CDP console capture without a debugger.');
    // Enabling Runtime/Log replays messages the page logged earlier (even ones already read and
    // cleared before a stop): capture starts now, like the main-world hook.
    const since = Date.now();
    const live = (message: ConsoleMessage) => {
      if (message.ts >= since) this.#record(tabId, buffer, message);
    };
    const offs = [
      sessions.on(tabId, 'Runtime.consoleAPICalled', (p) =>
        live(fromConsoleApi(p as Parameters<typeof fromConsoleApi>[0])),
      ),
      sessions.on(tabId, 'Runtime.exceptionThrown', (p) =>
        live(fromException(p as Parameters<typeof fromException>[0])),
      ),
      sessions.on(tabId, 'Log.entryAdded', (p) =>
        live(fromLogEntry(p as Parameters<typeof fromLogEntry>[0])),
      ),
    ];
    const unsubscribe = () => {
      for (const off of offs.splice(0)) off();
    };
    const releases: (() => Promise<void>)[] = [];
    try {
      releases.push(await domains.enable(tabId, 'Runtime'));
      releases.push(await domains.enable(tabId, 'Log'));
    } catch (error) {
      unsubscribe();
      await Promise.all(releases.map((r) => r()));
      throw error;
    }
    return {
      unsubscribe,
      stop: async () => {
        unsubscribe();
        await Promise.all(releases.map((r) => r()));
      },
    };
  }

  /** Re-registers a persisted main-world hook after a background restart. */
  async restore(record: DocumentScriptRecord): Promise<void> {
    if (this.#tabs.has(record.tabId)) return;
    const state: TabConsole = {
      driver: 'scripting',
      buffer: new RingBuffer<ConsoleMessage>(CONSOLE_CAPACITY),
      stop: async () => undefined,
    };
    this.#tabs.set(record.tabId, state);
    await this.#settle(record.tabId, state, await this.#startHook(record.tabId, false));
  }

  async #startHook(tabId: number, now = true): Promise<() => Promise<void>> {
    await this.documents.set(
      tabId,
      SCRIPT_KEY,
      () =>
        this.scripts.run(tabId, installConsoleHook, [HOOK_KEY, CONSOLE_CAPACITY], {
          world: 'MAIN',
          injectImmediately: true,
        }),
      now,
    );
    await this.store.put({ tabId, key: SCRIPT_KEY, kind: 'console', params: {} });
    return async () => {
      this.documents.delete(tabId, SCRIPT_KEY);
      await this.store.remove(tabId, SCRIPT_KEY);
    };
  }

  async #drain(tabId: number, state: TabConsole): Promise<void> {
    const raw = (await this.scripts
      .run(tabId, drainConsoleHook, [HOOK_KEY], { world: 'MAIN' })
      .catch(() => [])) as ConsoleMessage[];
    for (const message of raw) this.#record(tabId, state.buffer, message);
  }

  /** The hook's buffer dies with the document: collect it before the tab navigates away. */
  readonly #onBeforeNavigate = (details: WebNavigationDetails): void => {
    if (details.frameId !== 0) return;
    const state = this.#tabs.get(details.tabId);
    if (state?.driver === 'scripting') void this.#drain(details.tabId, state);
  };
}
