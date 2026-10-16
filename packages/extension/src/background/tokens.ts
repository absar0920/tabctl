import { token } from '@tabctl/di';
import type { Logger } from '../shared/logger.js';
import type { SettingsStore } from '../shared/settings-store.js';
import type { BrowserApi } from './browser/api.js';
import type { Connection, SocketFactory } from './connection/connection.js';
import type { ConnectionWatchdog } from './connection/watchdog.js';
import type { ControlState } from './control.js';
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
import type { TabGuard } from './tabs/guard.js';
import type { NavigationWaiter } from './tabs/navigation.js';
import type { UiBridge } from './ui/bridge.js';

/** DI tokens of the background service worker. Wiring lives in `container.ts`. */
export const TOKENS = {
  browser: token<BrowserApi>('BrowserApi'),
  environment: token<Environment>('Environment'),
  logger: token<Logger>('Logger'),
  settings: token<SettingsStore>('SettingsStore'),
  instanceInfo: token<InstanceInfoProvider>('InstanceInfoProvider'),
  control: token<ControlState>('ControlState'),
  groups: token<GroupProvider>('GroupProvider'),
  tabGuard: token<TabGuard>('TabGuard'),
  navigation: token<NavigationWaiter>('NavigationWaiter'),
  pageScripts: token<PageScripts>('PageScripts'),
  cdpSessions: token<CdpSessions | undefined>('CdpSessions'),
  scriptingDriver: token<Driver>('ScriptingDriver'),
  cdpDriver: token<Driver | undefined>('CdpDriver'),
  drivers: token<DriverSelector>('DriverSelector'),
  handlerModules: token<readonly HandlerModule[]>('HandlerModules'),
  handlerRegistry: token<HandlerRegistry>('HandlerRegistry'),
  dispatcher: token<Dispatcher>('Dispatcher'),
  socketFactory: token<SocketFactory>('SocketFactory'),
  connection: token<Connection>('Connection'),
  watchdog: token<ConnectionWatchdog>('ConnectionWatchdog'),
  events: token<EventForwarder>('EventForwarder'),
  ui: token<UiBridge>('UiBridge'),
} as const;

/** Tokens of individual handler modules (one per command family). */
export const HANDLERS = {
  groups: token<HandlerModule>('GroupHandlers'),
  tabs: token<HandlerModule>('TabHandlers'),
} as const;
