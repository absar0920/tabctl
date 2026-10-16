/**
 * Thin, typed view of the WebExtension APIs tabctl uses. The real implementation is the browser's own
 * `browser.*` (Firefox) or `chrome.*` (Chromium) namespace — both are promise based in MV3 — so this
 * module only declares shapes. Tests hand services an in-memory fake implementing the same interface.
 *
 * Only the members tabctl calls are declared; optional namespaces are absent on browsers (or with
 * permissions) that lack them, which is what capability detection checks.
 */

/** A browser event (`chrome.tabs.onUpdated`, ...). */
export interface BrowserEvent<L extends (...args: never[]) => unknown> {
  addListener(listener: L): void;
  removeListener(listener: L): void;
  hasListener?(listener: L): boolean;
}

export const TAB_GROUP_ID_NONE = -1;
export const TAB_ID_NONE = -1;

export interface Tab {
  id?: number;
  index: number;
  windowId: number;
  groupId?: number;
  openerTabId?: number;
  url?: string;
  pendingUrl?: string;
  title?: string;
  status?: 'unloaded' | 'loading' | 'complete' | string;
  active: boolean;
  pinned: boolean;
  highlighted?: boolean;
  discarded?: boolean;
  incognito?: boolean;
  mutedInfo?: { muted: boolean; reason?: string };
  audible?: boolean;
  width?: number;
  height?: number;
  favIconUrl?: string;
  /** Vivaldi-only extension data (used for browser detection). */
  vivExtData?: unknown;
}

export interface TabChangeInfo {
  status?: string;
  url?: string;
  title?: string;
  groupId?: number;
  pinned?: boolean;
  mutedInfo?: { muted: boolean };
  discarded?: boolean;
  favIconUrl?: string;
}

export interface TabRemoveInfo {
  windowId: number;
  isWindowClosing: boolean;
}

export interface TabActiveInfo {
  tabId: number;
  windowId: number;
}

export interface TabCreateProperties {
  url?: string;
  active?: boolean;
  windowId?: number;
  index?: number;
  openerTabId?: number;
  pinned?: boolean;
}

export interface TabUpdateProperties {
  url?: string;
  active?: boolean;
  pinned?: boolean;
  muted?: boolean;
  highlighted?: boolean;
}

export interface TabQueryInfo {
  active?: boolean;
  currentWindow?: boolean;
  lastFocusedWindow?: boolean;
  windowId?: number;
  groupId?: number;
  url?: string | string[];
  status?: string;
}

export interface TabsApi {
  get(tabId: number): Promise<Tab>;
  query(queryInfo: TabQueryInfo): Promise<Tab[]>;
  create(props: TabCreateProperties): Promise<Tab>;
  update(tabId: number, props: TabUpdateProperties): Promise<Tab | undefined>;
  remove(tabIds: number | number[]): Promise<void>;
  reload(tabId: number, props?: { bypassCache?: boolean }): Promise<void>;
  goBack(tabId: number): Promise<void>;
  goForward(tabId: number): Promise<void>;
  duplicate(tabId: number): Promise<Tab | undefined>;
  setZoom(tabId: number, zoomFactor: number): Promise<void>;
  getZoom(tabId: number): Promise<number>;
  captureVisibleTab(
    windowId: number,
    options: { format?: 'png' | 'jpeg'; quality?: number },
  ): Promise<string>;
  /** Absent on browsers without native tab groups. */
  group?(options: {
    tabIds: number | number[];
    groupId?: number;
    createProperties?: { windowId?: number };
  }): Promise<number>;
  ungroup?(tabIds: number | number[]): Promise<void>;
  onCreated: BrowserEvent<(tab: Tab) => void>;
  onUpdated: BrowserEvent<(tabId: number, changeInfo: TabChangeInfo, tab: Tab) => void>;
  onRemoved: BrowserEvent<(tabId: number, removeInfo: TabRemoveInfo) => void>;
  onActivated: BrowserEvent<(activeInfo: TabActiveInfo) => void>;
  onReplaced?: BrowserEvent<(addedTabId: number, removedTabId: number) => void>;
}

export type GroupColorName =
  | 'grey'
  | 'blue'
  | 'red'
  | 'yellow'
  | 'green'
  | 'pink'
  | 'purple'
  | 'cyan'
  | 'orange';

export interface TabGroup {
  id: number;
  title?: string;
  color: GroupColorName | string;
  collapsed: boolean;
  windowId: number;
}

export interface TabGroupsApi {
  get(groupId: number): Promise<TabGroup>;
  query(queryInfo: { title?: string; windowId?: number; color?: string }): Promise<TabGroup[]>;
  update(
    groupId: number,
    props: { title?: string; color?: string; collapsed?: boolean },
  ): Promise<TabGroup | undefined>;
  onCreated: BrowserEvent<(group: TabGroup) => void>;
  onUpdated: BrowserEvent<(group: TabGroup) => void>;
  onRemoved: BrowserEvent<(group: TabGroup) => void>;
}

export interface BrowserWindow {
  id?: number;
  focused: boolean;
  type?: string;
  incognito?: boolean;
}

export interface WindowsApi {
  get(windowId: number): Promise<BrowserWindow>;
  getLastFocused(options?: { windowTypes?: string[] }): Promise<BrowserWindow>;
  getAll(options?: { windowTypes?: string[] }): Promise<BrowserWindow[]>;
  create(options: { url?: string; focused?: boolean; type?: string }): Promise<BrowserWindow | undefined>;
  update(windowId: number, props: { focused?: boolean }): Promise<BrowserWindow>;
}

export interface StorageArea {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface StorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

export interface StorageApi {
  local: StorageArea;
  /** In-memory area that survives service-worker restarts but not browser restarts. */
  session?: StorageArea;
  onChanged: BrowserEvent<(changes: Record<string, StorageChange>, areaName: string) => void>;
}

export interface MessageSender {
  id?: string;
  url?: string;
  tab?: Tab;
}

export interface RuntimeApi {
  id: string;
  getManifest(): { version: string; name: string; [key: string]: unknown };
  getURL(path: string): string;
  /** Firefox only. */
  getBrowserInfo?(): Promise<{ name: string; vendor: string; version: string; buildID: string }>;
  getPlatformInfo?(): Promise<{ os: string; arch: string }>;
  sendMessage(message: unknown): Promise<unknown>;
  onMessage: BrowserEvent<
    (
      message: unknown,
      sender: MessageSender,
      sendResponse: (response: unknown) => void,
    ) => boolean | undefined
  >;
  onStartup: BrowserEvent<() => void>;
  onInstalled: BrowserEvent<(details: { reason: string }) => void>;
  openOptionsPage?(): Promise<void>;
}

export interface Alarm {
  name: string;
  scheduledTime: number;
  periodInMinutes?: number;
}

export interface AlarmsApi {
  create(name: string, info: { periodInMinutes?: number; delayInMinutes?: number; when?: number }): unknown;
  clear(name: string): Promise<boolean>;
  get(name: string): Promise<Alarm | undefined>;
  onAlarm: BrowserEvent<(alarm: Alarm) => void>;
}

export type ExecutionWorld = 'ISOLATED' | 'MAIN';

export interface InjectionTarget {
  tabId: number;
  frameIds?: number[];
  allFrames?: boolean;
}

export interface InjectionResult<T = unknown> {
  frameId: number;
  result?: T;
  /** Chromium reports script exceptions here (Firefox rejects the promise instead). */
  error?: unknown;
  documentId?: string;
}

export interface ScriptingApi {
  executeScript<A extends unknown[], R>(injection: {
    target: InjectionTarget;
    func: (...args: A) => R;
    args?: A;
    world?: ExecutionWorld;
    injectImmediately?: boolean;
  }): Promise<InjectionResult<Awaited<R>>[]>;
}

export interface Debuggee {
  tabId?: number;
  targetId?: string;
  extensionId?: string;
}

export interface DebuggerSession extends Debuggee {
  sessionId?: string;
}

export interface DebuggerApi {
  attach(target: Debuggee, requiredVersion: string): Promise<void>;
  detach(target: Debuggee): Promise<void>;
  sendCommand(target: DebuggerSession, method: string, params?: object): Promise<unknown>;
  getTargets?(): Promise<{ tabId?: number; attached: boolean; type: string }[]>;
  onEvent: BrowserEvent<(source: DebuggerSession, method: string, params?: unknown) => void>;
  onDetach: BrowserEvent<(source: Debuggee, reason: string) => void>;
}

export interface WebNavigationDetails {
  tabId: number;
  frameId: number;
  url: string;
  timeStamp: number;
  parentFrameId?: number;
  transitionType?: string;
  transitionQualifiers?: string[];
  error?: string;
}

export interface WebNavigationApi {
  onBeforeNavigate: BrowserEvent<(details: WebNavigationDetails) => void>;
  onCommitted: BrowserEvent<(details: WebNavigationDetails) => void>;
  onDOMContentLoaded: BrowserEvent<(details: WebNavigationDetails) => void>;
  onCompleted: BrowserEvent<(details: WebNavigationDetails) => void>;
  onErrorOccurred: BrowserEvent<(details: WebNavigationDetails) => void>;
  onHistoryStateUpdated: BrowserEvent<(details: WebNavigationDetails) => void>;
  onReferenceFragmentUpdated: BrowserEvent<(details: WebNavigationDetails) => void>;
}

export interface ActionApi {
  setBadgeText(details: { text: string; tabId?: number }): Promise<void>;
  setBadgeBackgroundColor(details: { color: string; tabId?: number }): Promise<void>;
  setTitle?(details: { title: string; tabId?: number }): Promise<void>;
}

/**
 * Namespaces used by later handler modules (cookies, downloads, page capture, network rules). They are
 * typed loosely here on purpose: each handler module narrows what it needs.
 */
export type LooseNamespace = Record<string, unknown>;

export interface BrowserApi {
  tabs: TabsApi;
  windows: WindowsApi;
  storage: StorageApi;
  runtime: RuntimeApi;
  alarms?: AlarmsApi;
  tabGroups?: TabGroupsApi;
  scripting?: ScriptingApi;
  debugger?: DebuggerApi;
  webNavigation?: WebNavigationApi;
  action?: ActionApi;
  cookies?: LooseNamespace;
  downloads?: LooseNamespace;
  pageCapture?: LooseNamespace;
  declarativeNetRequest?: LooseNamespace;
}

/**
 * Returns the browser's extension namespace: `browser` on Firefox (promise-native), `chrome` elsewhere.
 * Chromium MV3 returns promises from `chrome.*` when no callback is passed, matching {@link BrowserApi}.
 */
export function nativeBrowserApi(scope: object = globalThis): BrowserApi {
  const g = scope as { browser?: { runtime?: { id?: string } }; chrome?: { runtime?: { id?: string } } };
  const ns = g.browser?.runtime?.id ? g.browser : g.chrome;
  if (!ns?.runtime) throw new Error('No WebExtension API found (not running inside an extension).');
  return ns as unknown as BrowserApi;
}

/** Message of `chrome.runtime.lastError`-style rejections, normalized. */
export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : JSON.stringify(error);
