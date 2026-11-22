import { Container, type Token } from '@tabctl/di';
import { ConsoleLogger, type Logger } from '../shared/logger.js';
import { StorageSettingsStore } from '../shared/settings-store.js';
import { applyBootstrap, type Fetcher, PackagedBootstrap } from './bootstrap.js';
import type { BrowserApi } from './browser/api.js';
import { Backoff } from './connection/backoff.js';
import { DaemonConnection, type SocketFactory } from './connection/connection.js';
import { ConnectionWatchdog } from './connection/watchdog.js';
import { StoredControlState } from './control.js';
import { RequestBlocker } from './devtools/blocking.js';
import { RefCountedDomains } from './devtools/cdp-domains.js';
import { ConsoleService } from './devtools/console.js';
import { DialogService } from './devtools/dialogs.js';
import { DocumentScriptStore, restoreDocumentScripts } from './devtools/document-script-store.js';
import { NavigationDocumentScripts } from './devtools/document-scripts.js';
import { DownloadTracker } from './devtools/downloads.js';
import { EmulationService } from './devtools/emulation.js';
import { GeolocationGrants } from './devtools/geolocation-grants.js';
import { InjectionService } from './devtools/injections.js';
import { NetworkService } from './devtools/network.js';
import { PendingDialogs } from './devtools/pending-dialogs.js';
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
import { CaptureHandlers } from './handlers/capture.js';
import { CookieStorageHandlers } from './handlers/cookies.js';
import { ConsoleHandlers, DialogHandlers, NetworkHandlers } from './handlers/devtools.js';
import { DownloadHandlers } from './handlers/download.js';
import { ElementHandlers } from './handlers/elements.js';
import { EmulateHandlers } from './handlers/emulate.js';
import { GroupHandlers } from './handlers/groups.js';
import { InputHandlers } from './handlers/input.js';
import { JsHandlers } from './handlers/js.js';
import { PageHandlers } from './handlers/page.js';
import { TabHandlers } from './handlers/tabs.js';
import { WaitHandlers } from './handlers/wait.js';
import { ProbeActionability } from './page/actionability.js';
import { ScriptingPageAgent } from './page/agent.js';
import { PauseTeardown } from './pause.js';
import { AgentTabAccess } from './tabs/access.js';
import { GroupTabGuard } from './tabs/guard.js';
import { TabActionLocks } from './tabs/locks.js';
import { BrowserNavigationWaiter } from './tabs/navigation.js';
import { HANDLERS, TOKENS } from './tokens.js';
import { UiBridge } from './ui/bridge.js';

/**
 * Handler modules served by the dispatcher, in registration order. To add a command family, register
 * its class below (see `dispatch/handler.ts`) and append its token here.
 */
export const HANDLER_MODULE_TOKENS: readonly Token<HandlerModule>[] = [
  HANDLERS.groups,
  HANDLERS.tabs,
  HANDLERS.page,
  HANDLERS.elements,
  HANDLERS.input,
  HANDLERS.wait,
  HANDLERS.js,
  HANDLERS.capture,
  HANDLERS.console,
  HANDLERS.network,
  HANDLERS.cookies,
  HANDLERS.emulate,
  HANDLERS.dialog,
  HANDLERS.download,
];

export interface BackgroundOptions {
  api: BrowserApi;
  environment: Environment;
  logger?: Logger;
  /** Defaults to the global WebSocket. */
  socketFactory?: SocketFactory;
  /** Reads the packaged `bootstrap.json`; defaults to the global `fetch`. */
  fetcher?: Fetcher;
}

/** The composition root of the background service worker: every service is wired here and only here. */
/** A cheap extension API call: each one resets the MV3 service worker's idle timer. */
const keepWorkerAlive = (runtime: BrowserApi['runtime']) => (): void => {
  void runtime.getPlatformInfo?.().catch(() => undefined);
};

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
  c.register(T.bootstrap, {
    useFactory: (r) =>
      new PackagedBootstrap(
        r.resolve(T.browser).runtime,
        options.fetcher ?? ((url) => fetch(url)),
        r.resolve(T.logger),
      ),
  });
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
  c.register(T.tabGuard, { useClass: GroupTabGuard, deps: [T.browser, T.groups, T.settings] });
  c.register(T.pendingDialogs, { useFactory: () => new PendingDialogs() });
  c.register(T.tabAccess, { useClass: AgentTabAccess, deps: [T.groups, T.control, T.pendingDialogs] });
  c.register(T.pageScripts, { useClass: ScriptingPageScripts, deps: [T.browser, T.tabAccess] });
  c.register(T.navigation, { useClass: BrowserNavigationWaiter, deps: [T.browser, T.pageScripts] });

  c.register(T.cdpSessions, {
    useFactory: (r) => {
      const api = r.resolve(T.browser);
      return api.debugger
        ? new DebuggerSessions(
            api.debugger,
            api.tabs,
            r.resolve(T.groups),
            r.resolve(T.tabAccess),
            r.resolve(T.pendingDialogs),
            r.resolve(T.logger),
          )
        : undefined;
    },
  });
  c.register(T.cdpDriver, {
    useFactory: (r) => {
      const sessions = r.resolve(T.cdpSessions);
      return sessions ? new CdpDriver(sessions, r.resolve(T.scriptingDriver)) : undefined;
    },
  });
  c.register(T.pageAgent, { useClass: ScriptingPageAgent, deps: [T.browser, T.tabAccess] });
  c.register(T.tabLocks, { useFactory: () => new TabActionLocks() });
  c.register(T.actionability, { useClass: ProbeActionability, deps: [T.pageAgent] });
  c.register(T.scriptingDriver, {
    useClass: ScriptingDriver,
    deps: [T.browser, T.pageScripts, T.pageAgent, T.tabAccess],
  });
  c.register(T.drivers, {
    useClass: OptionDriverSelector,
    deps: [T.settings, T.environment, T.scriptingDriver, T.cdpDriver, T.cdpSessions],
  });

  c.register(T.eventSink, {
    useFactory: (r) => ({
      emit: (event: string, data: unknown) => r.resolve(T.connection).emit(event, data),
    }),
  });

  // DevTools-style services (state per tab, cleaned up when a tab leaves agent control).
  c.register(T.cdpDomains, {
    useFactory: (r) => {
      const sessions = r.resolve(T.cdpSessions);
      return sessions ? new RefCountedDomains(sessions) : undefined;
    },
  });
  c.register(T.documentScripts, {
    useClass: NavigationDocumentScripts,
    deps: [T.browser, T.groups, T.logger],
  });
  c.register(T.documentScriptStore, {
    useFactory: (r) =>
      new DocumentScriptStore(r.resolve(T.browser).storage.session, r.resolve(T.groups), r.resolve(T.logger)),
  });
  c.register(T.console, {
    useClass: ConsoleService,
    deps: [
      T.browser,
      T.drivers,
      T.cdpSessions,
      T.cdpDomains,
      T.pageScripts,
      T.documentScripts,
      T.eventSink,
      T.groups,
      T.documentScriptStore,
    ],
  });
  c.register(T.network, {
    useClass: NetworkService,
    deps: [T.browser, T.drivers, T.cdpSessions, T.cdpDomains, T.eventSink, T.groups],
  });
  c.register(T.blocker, { useClass: RequestBlocker, deps: [T.browser, T.groups] });
  c.register(T.geolocationGrants, { useClass: GeolocationGrants, deps: [T.browser] });
  c.register(T.emulation, {
    useFactory: (r) => {
      const sessions = r.resolve(T.cdpSessions);
      const domains = r.resolve(T.cdpDomains);
      return sessions && domains
        ? new EmulationService(
            r.resolve(T.browser),
            sessions,
            domains,
            r.resolve(T.geolocationGrants),
            r.resolve(T.groups),
          )
        : undefined;
    },
  });
  c.register(T.dialogs, {
    useClass: DialogService,
    deps: [
      T.drivers,
      T.cdpSessions,
      T.cdpDomains,
      T.pageScripts,
      T.documentScripts,
      T.eventSink,
      T.groups,
      T.pendingDialogs,
      T.documentScriptStore,
    ],
  });
  c.register(T.downloads, { useClass: DownloadTracker, deps: [T.browser, T.groups, T.eventSink] });
  c.register(T.injections, {
    useClass: InjectionService,
    deps: [
      T.drivers,
      T.cdpSessions,
      T.cdpDomains,
      T.pageScripts,
      T.documentScripts,
      T.groups,
      T.documentScriptStore,
    ],
  });

  c.register(HANDLERS.groups, {
    useClass: GroupHandlers,
    deps: [T.browser, T.groups, T.tabGuard, T.settings],
  });
  c.register(HANDLERS.tabs, {
    useClass: TabHandlers,
    deps: [T.browser, T.groups, T.tabGuard, T.navigation, T.settings, T.pageScripts],
  });
  c.register(HANDLERS.page, { useClass: PageHandlers, deps: [T.pageAgent, T.drivers, T.cdpSessions] });
  c.register(HANDLERS.elements, {
    useClass: ElementHandlers,
    deps: [T.pageAgent, T.actionability, T.drivers, T.cdpSessions, T.tabLocks],
  });
  c.register(HANDLERS.input, {
    useClass: InputHandlers,
    deps: [T.pageAgent, T.actionability, T.drivers, T.tabLocks],
  });
  c.register(HANDLERS.wait, {
    useClass: WaitHandlers,
    deps: [T.pageAgent, T.drivers, T.navigation, T.network],
  });
  c.register(HANDLERS.js, { useClass: JsHandlers, deps: [T.drivers, T.injections] });
  c.register(HANDLERS.capture, {
    useClass: CaptureHandlers,
    deps: [T.browser, T.pageAgent, T.actionability, T.drivers, T.cdpSessions],
  });
  c.register(HANDLERS.console, { useClass: ConsoleHandlers, deps: [T.console] });
  c.register(HANDLERS.network, { useClass: NetworkHandlers, deps: [T.network, T.blocker, T.environment] });
  c.register(HANDLERS.cookies, { useClass: CookieStorageHandlers, deps: [T.browser, T.groups, T.pageAgent] });
  c.register(HANDLERS.emulate, { useClass: EmulateHandlers, deps: [T.drivers, T.emulation] });
  c.register(HANDLERS.dialog, { useClass: DialogHandlers, deps: [T.dialogs] });
  c.register(HANDLERS.download, { useClass: DownloadHandlers, deps: [T.downloads] });
  c.register(T.handlerModules, { useFactory: (r) => HANDLER_MODULE_TOKENS.map((t) => r.resolve(t)) });
  c.register(T.handlerRegistry, { useFactory: (r) => new HandlerRegistry(r.resolve(T.handlerModules)) });
  c.register(T.dispatcher, {
    useClass: Dispatcher,
    deps: [T.handlerRegistry, T.tabGuard, T.control, T.environment, T.settings, T.logger, T.pendingDialogs],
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
        { keepAlive: keepWorkerAlive(r.resolve(T.browser).runtime) },
      ),
  });
  c.register(T.watchdog, {
    useFactory: (r) => new ConnectionWatchdog(r.resolve(T.browser).alarms, r.resolve(T.connection)),
  });
  c.register(T.events, {
    useClass: EventForwarder,
    deps: [T.browser, T.groups, T.control, T.connection],
  });
  c.register(T.pauseTeardown, {
    useFactory: (r) =>
      new PauseTeardown(
        r.resolve(T.control),
        [
          r.resolve(T.injections),
          r.resolve(T.dialogs),
          r.resolve(T.console),
          r.resolve(T.network),
          r.resolve(T.blocker),
          r.resolve(T.emulation),
        ],
        r.resolve(T.cdpSessions),
        r.resolve(T.logger),
      ),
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
  await applyBootstrap(c.resolve(TOKENS.bootstrap), c.resolve(TOKENS.settings));
  await c.resolve(TOKENS.groups).init();
  // Scripting-mode hooks (dialog policies, js.inject, console) of a terminated worker/event page.
  await restoreDocumentScripts(
    c.resolve(TOKENS.documentScriptStore),
    c.resolve(TOKENS.groups),
    [c.resolve(TOKENS.injections), c.resolve(TOKENS.dialogs), c.resolve(TOKENS.console)],
    c.resolve(TOKENS.logger),
  );
  c.resolve(TOKENS.events).start();
  c.resolve(TOKENS.pauseTeardown).start();
  // Geolocation permissions granted by an earlier worker/browser session belong to nobody now.
  void c.resolve(TOKENS.geolocationGrants).recover();
  await c.resolve(TOKENS.watchdog).start();
  c.resolve(TOKENS.connection).start();
}
