import { Container, type Token } from '@tabctl/di';
import { ConsoleLogger, type Logger } from '../shared/logger.js';
import { StorageSettingsStore } from '../shared/settings-store.js';
import type { BrowserApi } from './browser/api.js';
import { Backoff } from './connection/backoff.js';
import { DaemonConnection, type SocketFactory } from './connection/connection.js';
import { ConnectionWatchdog } from './connection/watchdog.js';
import { StoredControlState } from './control.js';
import { Dispatcher } from './dispatch/dispatcher.js';
import type { HandlerModule } from './dispatch/handler.js';
import { HandlerRegistry } from './dispatch/registry.js';
import { CdpDriver } from './drivers/cdp.js';
import { DebuggerSessions } from './drivers/cdp-sessions.js';
import { ScriptingDriver } from './drivers/scripting.js';
import { ScriptingPageScripts } from './drivers/scripts.js';
import { OptionDriverSelector } from './drivers/selector.js';
import { type Environment, StoredInstanceInfo } from './env/instance.js';
import { EventForwarder } from './events.js';
import { NativeGroupProvider } from './groups/native.js';
import type { GroupProvider } from './groups/provider.js';
import { VirtualGroupProvider } from './groups/virtual.js';
import { GroupHandlers } from './handlers/groups.js';
import { TabHandlers } from './handlers/tabs.js';
import { GroupTabGuard } from './tabs/guard.js';
import { BrowserNavigationWaiter } from './tabs/navigation.js';
import { HANDLERS, TOKENS } from './tokens.js';
import { UiBridge } from './ui/bridge.js';

/**
 * Handler modules served by the dispatcher, in registration order. To add a command family, register
 * its class below (see `dispatch/handler.ts`) and append its token here.
 */
export const HANDLER_MODULE_TOKENS: readonly Token<HandlerModule>[] = [HANDLERS.groups, HANDLERS.tabs];

export interface BackgroundOptions {
  api: BrowserApi;
  environment: Environment;
  logger?: Logger;
  /** Defaults to the global WebSocket. */
  socketFactory?: SocketFactory;
}

/** The composition root of the background service worker: every service is wired here and only here. */
export function createBackgroundContainer(options: BackgroundOptions): Container {
  const c = new Container();
  const T = TOKENS;

  c.register(T.browser, { useValue: options.api });
  c.register(T.environment, { useValue: options.environment });
  c.register(T.logger, { useValue: options.logger ?? new ConsoleLogger() });
  c.register(T.socketFactory, {
    useValue:
      options.socketFactory ?? ((url: string) => new WebSocket(url) as unknown as ReturnType<SocketFactory>),
  });

  c.register(T.settings, { useFactory: (r) => new StorageSettingsStore(r.resolve(T.browser).storage) });
  c.register(T.instanceInfo, {
    useClass: StoredInstanceInfo,
    deps: [T.browser, T.environment, T.settings],
  });
  c.register(T.control, { useFactory: (r) => new StoredControlState(r.resolve(T.browser).storage.local) });

  c.register(T.groups, {
    useFactory: (r): GroupProvider =>
      r.resolve(T.environment).has('tabGroups')
        ? new NativeGroupProvider(r.resolve(T.browser), r.resolve(T.settings))
        : new VirtualGroupProvider(r.resolve(T.browser)),
  });
  c.register(T.tabGuard, { useClass: GroupTabGuard, deps: [T.browser, T.groups] });
  c.register(T.pageScripts, { useClass: ScriptingPageScripts, deps: [T.browser] });
  c.register(T.navigation, { useClass: BrowserNavigationWaiter, deps: [T.browser, T.pageScripts] });

  c.register(T.cdpSessions, {
    useFactory: (r) => {
      const debuggerApi = r.resolve(T.browser).debugger;
      return debuggerApi
        ? new DebuggerSessions(debuggerApi, r.resolve(T.groups), r.resolve(T.logger))
        : undefined;
    },
  });
  c.register(T.cdpDriver, {
    useFactory: (r) => {
      const sessions = r.resolve(T.cdpSessions);
      return sessions ? new CdpDriver(sessions) : undefined;
    },
  });
  c.register(T.scriptingDriver, { useClass: ScriptingDriver, deps: [T.browser, T.pageScripts] });
  c.register(T.drivers, {
    useClass: OptionDriverSelector,
    deps: [T.settings, T.environment, T.scriptingDriver, T.cdpDriver],
  });

  c.register(HANDLERS.groups, {
    useClass: GroupHandlers,
    deps: [T.browser, T.groups, T.tabGuard, T.settings],
  });
  c.register(HANDLERS.tabs, {
    useClass: TabHandlers,
    deps: [T.browser, T.groups, T.tabGuard, T.navigation, T.settings, T.pageScripts],
  });
  c.register(T.handlerModules, { useFactory: (r) => HANDLER_MODULE_TOKENS.map((t) => r.resolve(t)) });
  c.register(T.handlerRegistry, { useFactory: (r) => new HandlerRegistry(r.resolve(T.handlerModules)) });
  c.register(T.dispatcher, {
    useClass: Dispatcher,
    deps: [T.handlerRegistry, T.tabGuard, T.control, T.environment, T.settings, T.logger],
  });

  c.register(T.connection, {
    useFactory: (r) =>
      new DaemonConnection(
        r.resolve(T.settings),
        r.resolve(T.instanceInfo),
        r.resolve(T.dispatcher),
        r.resolve(T.socketFactory),
        r.resolve(T.logger),
        new Backoff(),
      ),
  });
  c.register(T.watchdog, {
    useFactory: (r) => new ConnectionWatchdog(r.resolve(T.browser).alarms, r.resolve(T.connection)),
  });
  c.register(T.events, {
    useClass: EventForwarder,
    deps: [T.browser, T.groups, T.control, T.connection],
  });
  c.register(T.ui, {
    useClass: UiBridge,
    deps: [T.browser, T.groups, T.control, T.connection, T.instanceInfo, T.settings],
  });
  return c;
}

/** Loads persisted state and starts every long-lived service. Resolves once commands can be served. */
export async function startBackground(c: Container): Promise<void> {
  await Promise.all([c.resolve(TOKENS.settings).load(), c.resolve(TOKENS.control).load()]);
  await c.resolve(TOKENS.groups).init();
  c.resolve(TOKENS.events).start();
  await c.resolve(TOKENS.watchdog).start();
  c.resolve(TOKENS.connection).start();
}
