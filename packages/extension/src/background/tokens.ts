import { token } from '@tabctl/di';
import type { Logger } from '../shared/logger.js';
import type { SettingsStore } from '../shared/settings-store.js';
import type { BootstrapSource } from './bootstrap.js';
import type { BrowserApi } from './browser/api.js';
import type { Connection, EventSink, SocketFactory } from './connection/connection.js';
import type { ConnectionWatchdog } from './connection/watchdog.js';
import type { ControlState } from './control.js';
import type { RequestBlocker } from './devtools/blocking.js';
import type { CdpDomains } from './devtools/cdp-domains.js';
import type { ConsoleService } from './devtools/console.js';
import type { DialogService } from './devtools/dialogs.js';
import type { DocumentScriptStore } from './devtools/document-script-store.js';
import type { DocumentScripts } from './devtools/document-scripts.js';
import type { DownloadTracker } from './devtools/downloads.js';
import type { EmulationService } from './devtools/emulation.js';
import type { GeolocationGrants } from './devtools/geolocation-grants.js';
import type { InjectionService } from './devtools/injections.js';
import type { NetworkService } from './devtools/network.js';
import type { PendingDialogs } from './devtools/pending-dialogs.js';
import type { Dispatcher } from './dispatch/dispatcher.js';
import type { HandlerModule } from './dispatch/handler.js';
import type { HandlerRegistry } from './dispatch/registry.js';
import type { CdpSessions } from './drivers/cdp-sessions.js';
import type { Driver } from './drivers/driver.js';
import type { PageScripts } from './drivers/scripts.js';
import type { DriverSelector } from './drivers/selector.js';
import type { Environment, InstanceInfoProvider } from './env/instance.js';
import type { EventForwarder } from './events.js';
import type { GroupProvider } from './groups/provider.js';
import type { Actionability } from './page/actionability.js';
import type { PageAgent } from './page/agent.js';
import type { PauseTeardown } from './pause.js';
import type { TabAccess } from './tabs/access.js';
import type { TabGuard } from './tabs/guard.js';
/** DI tokens of the background service worker. Wiring lives in `container.ts`. */
import type { TabLocks } from './tabs/locks.js';
import type { NavigationWaiter } from './tabs/navigation.js';
import type { UiBridge } from './ui/bridge.js';

export const TOKENS = {
  browser: token<BrowserApi>('BrowserApi'),
  environment: token<Environment>('Environment'),
  logger: token<Logger>('Logger'),
  settings: token<SettingsStore>('SettingsStore'),
  bootstrap: token<BootstrapSource>('BootstrapSource'),
  instanceInfo: token<InstanceInfoProvider>('InstanceInfoProvider'),
  control: token<ControlState>('ControlState'),
  groups: token<GroupProvider>('GroupProvider'),
  tabGuard: token<TabGuard>('TabGuard'),
  tabAccess: token<TabAccess>('TabAccess'),
  navigation: token<NavigationWaiter>('NavigationWaiter'),
  pageScripts: token<PageScripts>('PageScripts'),
  cdpSessions: token<CdpSessions | undefined>('CdpSessions'),
  scriptingDriver: token<Driver>('ScriptingDriver'),
  cdpDriver: token<Driver | undefined>('CdpDriver'),
  drivers: token<DriverSelector>('DriverSelector'),
  pageAgent: token<PageAgent>('PageAgent'),
  actionability: token<Actionability>('Actionability'),
  cdpDomains: token<CdpDomains | undefined>('CdpDomains'),
  documentScripts: token<DocumentScripts>('DocumentScripts'),
  documentScriptStore: token<DocumentScriptStore>('DocumentScriptStore'),
  tabLocks: token<TabLocks>('TabLocks'),
  console: token<ConsoleService>('ConsoleService'),
  network: token<NetworkService>('NetworkService'),
  blocker: token<RequestBlocker>('RequestBlocker'),
  geolocationGrants: token<GeolocationGrants>('GeolocationGrants'),
  emulation: token<EmulationService | undefined>('EmulationService'),
  dialogs: token<DialogService>('DialogService'),
  pendingDialogs: token<PendingDialogs>('PendingDialogs'),
  downloads: token<DownloadTracker>('DownloadTracker'),
  injections: token<InjectionService>('InjectionService'),
  handlerModules: token<readonly HandlerModule[]>('HandlerModules'),
  handlerRegistry: token<HandlerRegistry>('HandlerRegistry'),
  dispatcher: token<Dispatcher>('Dispatcher'),
  socketFactory: token<SocketFactory>('SocketFactory'),
  connection: token<Connection>('Connection'),
  /** Events from devtools services; resolves the connection lazily (it depends on the handlers). */
  eventSink: token<EventSink>('EventSink'),
  watchdog: token<ConnectionWatchdog>('ConnectionWatchdog'),
  events: token<EventForwarder>('EventForwarder'),
  ui: token<UiBridge>('UiBridge'),
  pauseTeardown: token<PauseTeardown>('PauseTeardown'),
} as const;

/** Tokens of individual handler modules (one per command family). */
export const HANDLERS = {
  groups: token<HandlerModule>('GroupHandlers'),
  tabs: token<HandlerModule>('TabHandlers'),
  page: token<HandlerModule>('PageHandlers'),
  elements: token<HandlerModule>('ElementHandlers'),
  input: token<HandlerModule>('InputHandlers'),
  wait: token<HandlerModule>('WaitHandlers'),
  js: token<HandlerModule>('JsHandlers'),
  capture: token<HandlerModule>('CaptureHandlers'),
  console: token<HandlerModule>('ConsoleHandlers'),
  network: token<HandlerModule>('NetworkHandlers'),
  cookies: token<HandlerModule>('CookieStorageHandlers'),
  emulate: token<HandlerModule>('EmulateHandlers'),
  dialog: token<HandlerModule>('DialogHandlers'),
  download: token<HandlerModule>('DownloadHandlers'),
} as const;
