import type {
  Alarm,
  BrowserApi,
  BrowserEvent,
  BrowserWindow,
  Debuggee,
  DebuggerSession,
  InjectionResult,
  MessageSender,
  StorageArea,
  StorageChange,
  Tab,
  TabChangeInfo,
  TabCreateProperties,
  TabGroup,
  TabQueryInfo,
  TabUpdateProperties,
  WebNavigationDetails,
} from '../../src/background/browser/api.js';

type AnyFn = (...args: never[]) => unknown;

/** A browser event whose listeners tests can fire. */
export class FakeEvent<L extends AnyFn> implements BrowserEvent<L> {
  readonly listeners = new Set<L>();
  addListener(listener: L): void {
    this.listeners.add(listener);
  }
  removeListener(listener: L): void {
    this.listeners.delete(listener);
  }
  hasListener(listener: L): boolean {
    return this.listeners.has(listener);
  }
  emit(...args: Parameters<L>): void {
    for (const l of [...this.listeners]) (l as (...a: Parameters<L>) => unknown)(...args);
  }
}

export class FakeStorageArea implements StorageArea {
  readonly data = new Map<string, unknown>();
  constructor(
    private readonly name: string,
    private readonly changed: FakeEvent<(changes: Record<string, StorageChange>, area: string) => void>,
  ) {}
  async get(keys?: string | string[] | null): Promise<Record<string, unknown>> {
    const list = keys == null ? [...this.data.keys()] : Array.isArray(keys) ? keys : [keys];
    const out: Record<string, unknown> = {};
    for (const k of list) if (this.data.has(k)) out[k] = structuredClone(this.data.get(k));
    return out;
  }
  async set(items: Record<string, unknown>): Promise<void> {
    const changes: Record<string, StorageChange> = {};
    for (const [k, v] of Object.entries(items)) {
      changes[k] = { oldValue: this.data.get(k), newValue: structuredClone(v) };
      this.data.set(k, structuredClone(v));
    }
    this.changed.emit(changes, this.name);
  }
  async remove(keys: string | string[]): Promise<void> {
    for (const k of Array.isArray(keys) ? keys : [keys]) this.data.delete(k);
  }
}

export interface FakeBrowserOptions {
  /** Provide tabGroups + tabs.group (default true). */
  nativeGroups?: boolean;
  /** Provide webNavigation (default true). */
  webNavigation?: boolean;
  /** Provide chrome.debugger (default true). */
  debugger?: boolean;
  /** Complete navigations automatically after a macrotask (default true). */
  autoLoad?: boolean;
}

/**
 * In-memory model of the WebExtension APIs tabctl uses: windows, tabs, native tab groups (with
 * Chromium's semantics: empty groups disappear), storage areas, alarms, navigation events, debugger.
 */
export class FakeBrowser {
  readonly windows = new Map<number, BrowserWindow>();
  readonly tabs = new Map<number, Tab>();
  readonly groups = new Map<number, TabGroup>();
  readonly badges = new Map<number, string>();
  readonly alarmsCreated = new Map<string, { periodInMinutes?: number }>();
  readonly sentCommands: { target: DebuggerSession; method: string; params?: object }[] = [];
  attached = new Set<number>();
  /** Tabs another debugger client (DevTools, another extension) is attached to. */
  foreignAttached = new Set<number>();
  /** Tabs whose page has a frame of another extension: Chromium refuses the debugger there. */
  extensionFramed = new Set<number>();
  /** Answers CDP commands in tests. */
  cdpHandler: (method: string, params: object | undefined, target: DebuggerSession) => unknown = () => ({});
  /** Runs inside `tabs.captureVisibleTab` (e.g. the user switching tabs while the capture runs). */
  captureHook: ((windowId: number | undefined) => void) | undefined;
  /** `scripting.executeScript({files})` calls. */
  readonly injectedFiles: { tabId: number; files: string[] }[] = [];
  /** Runs `scripting.executeScript` funcs; default calls the function with its args. */
  scriptHandler: (func: AnyFn, args: unknown[], tabId: number) => unknown = (func, args) =>
    (func as (...a: unknown[]) => unknown)(...args);
  #nextId = 100;
  readonly autoLoad: boolean;

  readonly events = {
    tabCreated: new FakeEvent<(tab: Tab) => void>(),
    tabUpdated: new FakeEvent<(tabId: number, change: TabChangeInfo, tab: Tab) => void>(),
    tabRemoved: new FakeEvent<
      (tabId: number, info: { windowId: number; isWindowClosing: boolean }) => void
    >(),
    tabActivated: new FakeEvent<(info: { tabId: number; windowId: number }) => void>(),
    tabReplaced: new FakeEvent<(added: number, removed: number) => void>(),
    groupCreated: new FakeEvent<(group: TabGroup) => void>(),
    groupUpdated: new FakeEvent<(group: TabGroup) => void>(),
    groupRemoved: new FakeEvent<(group: TabGroup) => void>(),
    storageChanged: new FakeEvent<(changes: Record<string, StorageChange>, area: string) => void>(),
    message: new FakeEvent<(m: unknown, s: MessageSender, r: (x: unknown) => void) => boolean | undefined>(),
    alarm: new FakeEvent<(alarm: Alarm) => void>(),
    navBefore: new FakeEvent<(d: WebNavigationDetails) => void>(),
    navCommitted: new FakeEvent<(d: WebNavigationDetails) => void>(),
    navDcl: new FakeEvent<(d: WebNavigationDetails) => void>(),
    navCompleted: new FakeEvent<(d: WebNavigationDetails) => void>(),
    navError: new FakeEvent<(d: WebNavigationDetails) => void>(),
    navHistory: new FakeEvent<(d: WebNavigationDetails) => void>(),
    navFragment: new FakeEvent<(d: WebNavigationDetails) => void>(),
    cdpEvent: new FakeEvent<(source: DebuggerSession, method: string, params?: unknown) => void>(),
    cdpDetach: new FakeEvent<(source: Debuggee, reason: string) => void>(),
  };

  readonly local = new FakeStorageArea('local', this.events.storageChanged);
  readonly session = new FakeStorageArea('session', this.events.storageChanged);
  readonly api: BrowserApi;

  constructor(options: FakeBrowserOptions = {}) {
    this.autoLoad = options.autoLoad ?? true;
    const e = this.events;
    const api: BrowserApi = {
      tabs: {
        get: async (id) => this.#tab(id),
        query: async (q) => this.query(q),
        create: async (p) => this.createTab(p),
        update: async (id, p) => this.updateTab(id, p),
        remove: async (ids) => {
          for (const id of Array.isArray(ids) ? ids : [ids]) this.removeTab(id);
        },
        reload: async (id) => {
          this.navigate(id, this.#tab(id).url ?? 'about:blank');
        },
        goBack: async () => {
          throw new Error('Cannot find a next page in history.');
        },
        goForward: async () => {
          throw new Error('Cannot find a next page in history.');
        },
        duplicate: async (id) => {
          const src = this.#tab(id);
          const copy = this.createTab({
            windowId: src.windowId,
            url: src.url ?? 'about:blank',
            active: true,
          });
          if (src.groupId !== undefined && src.groupId !== -1 && options.nativeGroups !== false) {
            this.setGroup(copy.id as number, src.groupId);
          }
          return this.#tab(copy.id as number);
        },
        setZoom: async (id, factor) => {
          (this.#tab(id) as Tab & { zoom?: number }).zoom = factor;
        },
        getZoom: async (id) => (this.#tab(id) as Tab & { zoom?: number }).zoom ?? 1,
        captureVisibleTab: async (windowId) => {
          this.captureHook?.(windowId);
          return 'data:image/png;base64,AAAA';
        },
        onCreated: e.tabCreated,
        onUpdated: e.tabUpdated,
        onRemoved: e.tabRemoved,
        onActivated: e.tabActivated,
        onReplaced: e.tabReplaced,
      },
      windows: {
        get: async (id) => {
          const w = this.windows.get(id);
          if (!w) throw new Error(`No window with id: ${id}.`);
          return w;
        },
        getLastFocused: async () => {
          const w = [...this.windows.values()].find((x) => x.focused) ?? [...this.windows.values()][0];
          if (!w) throw new Error('No last-focused window');
          return w;
        },
        getAll: async () => [...this.windows.values()],
        create: async (o) => {
          const w = this.createWindow();
          this.createTab({ windowId: w.id as number, url: o.url ?? 'about:blank', active: true });
          return w;
        },
        update: async (id, p) => {
          const w = this.windows.get(id);
          if (!w) throw new Error(`No window with id: ${id}.`);
          if (p.focused) for (const x of this.windows.values()) x.focused = x === w;
          return w;
        },
      },
      storage: { local: this.local, session: this.session, onChanged: e.storageChanged },
      runtime: {
        id: 'fake-extension-id',
        getManifest: () => ({ name: 'tabctl', version: '0.1.0' }),
        getURL: (p) => `chrome-extension://fake-extension-id/${p}`,
        sendMessage: async (m) =>
          new Promise((resolve) => {
            let answered = false;
            for (const l of e.message.listeners) {
              const async = l(
                m,
                { id: 'fake-extension-id', url: 'chrome-extension://fake-extension-id/popup/popup.html' },
                (r) => {
                  answered = true;
                  resolve(r);
                },
              );
              if (async || answered) return;
            }
            resolve(undefined);
          }),
        onMessage: e.message,
        onStartup: new FakeEvent<() => void>(),
        onInstalled: new FakeEvent<(d: { reason: string }) => void>(),
      },
      alarms: {
        create: (name, info) => {
          this.alarmsCreated.set(name, info);
        },
        get: async (name) => {
          const a = this.alarmsCreated.get(name);
          return a ? { name, scheduledTime: Date.now(), ...a } : undefined;
        },
        clear: async (name) => this.alarmsCreated.delete(name),
        onAlarm: e.alarm,
      },
      scripting: {
        executeScript: async (inj) => {
          this.#tab(inj.target.tabId);
          if ('files' in inj) {
            this.injectedFiles.push({ tabId: inj.target.tabId, files: inj.files });
            return [{ frameId: 0 }] as InjectionResult<never>[];
          }
          const result = await this.scriptHandler(
            inj.func as AnyFn,
            (inj.args ?? []) as unknown[],
            inj.target.tabId,
          );
          return [{ frameId: 0, result }] as InjectionResult<never>[];
        },
      },
      action: {
        setBadgeText: async ({ tabId, text }) => {
          if (tabId !== undefined) this.badges.set(tabId, text);
        },
        setBadgeBackgroundColor: async () => undefined,
      },
    };
    if (options.nativeGroups !== false) {
      api.tabs.group = async (o) => {
        const ids = Array.isArray(o.tabIds) ? o.tabIds : [o.tabIds];
        let groupId = o.groupId;
        if (groupId === undefined) {
          const first = this.#tab(ids[0] as number);
          const group: TabGroup = {
            id: this.#nextId++,
            title: '',
            color: 'grey',
            collapsed: false,
            windowId: o.createProperties?.windowId ?? first.windowId,
          };
          this.groups.set(group.id, group);
          e.groupCreated.emit({ ...group });
          groupId = group.id;
        } else if (!this.groups.has(groupId)) {
          throw new Error(`No group with id: ${groupId}.`);
        }
        for (const id of ids) this.setGroup(id, groupId);
        return groupId;
      };
      api.tabs.ungroup = async (ids) => {
        for (const id of Array.isArray(ids) ? ids : [ids]) this.setGroup(id, -1);
      };
      api.tabGroups = {
        get: async (id) => {
          const g = this.groups.get(id);
          if (!g) throw new Error(`No group with id: ${id}.`);
          return { ...g };
        },
        query: async (q) =>
          [...this.groups.values()]
            .filter((g) => q.title === undefined || g.title === q.title)
            .filter((g) => q.windowId === undefined || g.windowId === q.windowId)
            .map((g) => ({ ...g })),
        update: async (id, p) => {
          const g = this.groups.get(id);
          if (!g) throw new Error(`No group with id: ${id}.`);
          Object.assign(g, Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)));
          e.groupUpdated.emit({ ...g });
          return { ...g };
        },
        onCreated: e.groupCreated,
        onUpdated: e.groupUpdated,
        onRemoved: e.groupRemoved,
      };
    }
    if (options.webNavigation !== false) {
      api.webNavigation = {
        onBeforeNavigate: e.navBefore,
        onCommitted: e.navCommitted,
        onDOMContentLoaded: e.navDcl,
        onCompleted: e.navCompleted,
        onErrorOccurred: e.navError,
        onHistoryStateUpdated: e.navHistory,
        onReferenceFragmentUpdated: e.navFragment,
      };
    }
    if (options.debugger !== false) {
      api.debugger = {
        attach: async (t) => {
          // Chromium uses this one message for every double attach, its own included.
          if (this.attached.has(t.tabId as number) || this.foreignAttached.has(t.tabId as number))
            throw new Error(`Another debugger is already attached to the tab with id: ${t.tabId}.`);
          if (this.extensionFramed.has(t.tabId as number))
            throw new Error('Cannot access a chrome-extension:// URL of different extension');
          this.#tab(t.tabId as number);
          this.attached.add(t.tabId as number);
        },
        detach: async (t) => {
          if (!this.attached.delete(t.tabId as number))
            throw new Error('Debugger is not attached to the tab');
        },
        sendCommand: async (target, method, params) => {
          if (!this.attached.has(target.tabId as number))
            throw new Error('Debugger is not attached to the tab with id');
          this.sentCommands.push({ target, method, ...(params ? { params } : {}) });
          return this.cdpHandler(method, params, target);
        },
        onEvent: e.cdpEvent,
        onDetach: e.cdpDetach,
      };
    }
    this.api = api;
  }

  createWindow(): BrowserWindow {
    for (const w of this.windows.values()) w.focused = false;
    const w: BrowserWindow = { id: this.#nextId++, focused: true, type: 'normal' };
    this.windows.set(w.id as number, w);
    return w;
  }

  createTab(p: TabCreateProperties & { groupId?: number }): Tab {
    let windowId = p.windowId;
    if (windowId === undefined)
      windowId = ([...this.windows.values()].find((w) => w.focused) ?? this.createWindow()).id;
    if (!this.windows.has(windowId as number)) throw new Error(`No window with id: ${windowId}.`);
    const index = [...this.tabs.values()].filter((t) => t.windowId === windowId).length;
    const tab: Tab = {
      id: this.#nextId++,
      index,
      windowId: windowId as number,
      groupId: -1,
      url: p.url ?? 'about:blank',
      title: p.url ?? 'about:blank',
      status: 'complete',
      active: false,
      pinned: p.pinned ?? false,
      mutedInfo: { muted: false },
    };
    if (p.openerTabId !== undefined) tab.openerTabId = p.openerTabId;
    this.tabs.set(tab.id as number, tab);
    if (p.active) this.activate(tab.id as number);
    this.events.tabCreated.emit({ ...tab });
    if (p.groupId !== undefined) this.setGroup(tab.id as number, p.groupId);
    return { ...tab };
  }

  updateTab(id: number, p: TabUpdateProperties): Tab {
    const tab = this.#tab(id);
    if (p.active) this.activate(id);
    if (p.pinned !== undefined) {
      tab.pinned = p.pinned;
      if (p.pinned && tab.groupId !== -1) this.setGroup(id, -1);
      this.events.tabUpdated.emit(id, { pinned: p.pinned }, { ...tab });
    }
    if (p.muted !== undefined) {
      tab.mutedInfo = { muted: p.muted };
      this.events.tabUpdated.emit(id, { mutedInfo: { muted: p.muted } }, { ...tab });
    }
    if (p.url !== undefined) this.navigate(id, p.url);
    return { ...tab };
  }

  activate(id: number): void {
    const tab = this.#tab(id);
    for (const t of this.tabs.values()) if (t.windowId === tab.windowId) t.active = t.id === id;
    this.events.tabActivated.emit({ tabId: id, windowId: tab.windowId });
  }

  /** Starts a navigation: status loading now, complete after a macrotask when autoLoad is on. */
  navigate(id: number, url: string): void {
    const tab = this.#tab(id);
    tab.status = 'loading';
    tab.url = url;
    this.events.navBefore.emit(this.#nav(id, url));
    this.events.tabUpdated.emit(id, { status: 'loading', url }, { ...tab });
    if (this.autoLoad) setTimeout(() => this.finishLoad(id), 0);
  }

  finishLoad(id: number, title?: string): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.status = 'complete';
    tab.title = title ?? tab.url ?? '';
    const url = tab.url ?? '';
    this.events.navCommitted.emit(this.#nav(id, url));
    this.events.navDcl.emit(this.#nav(id, url));
    this.events.tabUpdated.emit(id, { status: 'complete', title: tab.title }, { ...tab });
    this.events.navCompleted.emit(this.#nav(id, url));
  }

  /** Swaps a tab for a new one with the same position and group (prerendering / discarding). */
  replaceTab(oldId: number, newId: number): void {
    const tab = this.#tab(oldId);
    this.tabs.delete(oldId);
    this.tabs.set(newId, { ...tab, id: newId });
    this.events.tabReplaced.emit(newId, oldId);
  }

  removeTab(id: number): void {
    const tab = this.#tab(id);
    this.setGroup(id, -1, true);
    this.tabs.delete(id);
    this.events.tabRemoved.emit(id, { windowId: tab.windowId, isWindowClosing: false });
  }

  /** Moves a tab into a group (-1 = ungroup); removes groups that became empty (Chromium semantics). */
  setGroup(id: number, groupId: number, silent = false): void {
    const tab = this.#tab(id);
    const old = tab.groupId ?? -1;
    if (old === groupId) return;
    tab.groupId = groupId;
    if (!silent) this.events.tabUpdated.emit(id, { groupId }, { ...tab });
    if (
      old !== -1 &&
      ![...this.tabs.values()].some((t) => t.groupId === old && t.id !== (silent ? id : -1))
    ) {
      const group = this.groups.get(old);
      if (group) {
        this.groups.delete(old);
        this.events.groupRemoved.emit({ ...group });
      }
    }
  }

  /** Creates a native group directly (e.g. made by the user). */
  userGroup(title: string, tabIds: number[], color = 'grey'): TabGroup {
    const first = this.#tab(tabIds[0] as number);
    const group: TabGroup = { id: this.#nextId++, title, color, collapsed: false, windowId: first.windowId };
    this.groups.set(group.id, group);
    for (const id of tabIds) this.setGroup(id, group.id);
    return { ...group };
  }

  query(q: TabQueryInfo): Tab[] {
    return [...this.tabs.values()]
      .filter((t) => q.groupId === undefined || t.groupId === q.groupId)
      .filter((t) => q.windowId === undefined || t.windowId === q.windowId)
      .filter((t) => q.active === undefined || t.active === q.active)
      .map((t) => ({ ...t }));
  }

  #nav(tabId: number, url: string): WebNavigationDetails {
    return { tabId, frameId: 0, url, timeStamp: Date.now() };
  }

  #tab(id: number): Tab {
    const tab = this.tabs.get(id);
    if (!tab) throw new Error(`No tab with id: ${id}.`);
    return tab;
  }
}

/** Waits for pending microtasks and zero-delay timers. */
export const settle = (ms = 0) => new Promise((r) => setTimeout(r, ms));
