import { Container } from '@tabctl/di';
import { TokenAuthenticator } from './auth.js';
import { FileConfigStore } from './config-store.js';
import { FanoutEventBus } from './events.js';
import { buildHandlerTable, DaemonHandlers, MetaHandlers, ScriptHandlers } from './handlers/index.js';
import { DefaultConnectionHub } from './hub.js';
import { DefaultInstanceRegistry } from './instances.js';
import { FileLogSink, JsonLogger, type LogSink, StderrLogSink } from './logger.js';
import type { ResolvedOptions } from './options.js';
import { PidLock } from './pid-lock.js';
import { DefaultRouter } from './router.js';
import { DeferredShutdown, type RuntimeInfo } from './runtime.js';
import { FileScriptLibrary } from './scripts.js';
import { ensureTokenFile } from './token-store.js';
import {
  AUTH_TOKEN,
  AUTHENTICATOR,
  CONFIG_STORE,
  DAEMON_HANDLERS,
  EVENT_BUS,
  HANDLER_TABLE,
  HUB,
  INSTANCES,
  LOGGER,
  META_HANDLERS,
  OPTIONS,
  PID_LOCK,
  ROUTER,
  RUNTIME,
  SCRIPT_HANDLERS,
  SCRIPT_LIBRARY,
  SHUTDOWN,
  TRANSPORT,
} from './tokens.js';
import { WsTransport } from './ws-server.js';

/** The daemon's composition root: every service is wired here and nowhere else. */
export function buildContainer(options: ResolvedOptions): Container {
  const c = new Container();
  c.register(OPTIONS, { useValue: options });

  c.register(LOGGER, {
    useFactory: (r) => {
      const o = r.resolve(OPTIONS);
      const sinks: LogSink[] = [];
      if (o.logLevel !== 'silent') {
        if (o.logFile) sinks.push(new FileLogSink(o.paths.log));
        if (o.logToStderr) sinks.push(new StderrLogSink());
      }
      return new JsonLogger(o.logLevel, sinks);
    },
  });
  c.register(CONFIG_STORE, { useFactory: (r) => new FileConfigStore(r.resolve(OPTIONS).paths.config) });
  c.register(AUTH_TOKEN, {
    useFactory: (r) => {
      const o = r.resolve(OPTIONS);
      return o.token ?? ensureTokenFile(o.paths.token);
    },
  });
  c.register(AUTHENTICATOR, {
    useFactory: (r) =>
      new TokenAuthenticator(r.resolve(AUTH_TOKEN), r.resolve(OPTIONS).requireExtensionToken),
  });
  c.register(PID_LOCK, {
    useFactory: (r) => new PidLock(r.resolve(OPTIONS).paths.pid),
    dispose: (lock) => lock.release(),
  });
  c.register(RUNTIME, {
    useFactory: (r): RuntimeInfo => {
      const o = r.resolve(OPTIONS);
      return { pid: process.pid, startedAt: Date.now(), host: o.host, port: o.port };
    },
  });
  c.register(SHUTDOWN, { useClass: DeferredShutdown });
  c.register(INSTANCES, { useClass: DefaultInstanceRegistry, deps: [CONFIG_STORE] });
  c.register(EVENT_BUS, { useClass: FanoutEventBus, deps: [LOGGER] });
  c.register(SCRIPT_LIBRARY, { useFactory: (r) => new FileScriptLibrary(r.resolve(OPTIONS).paths.scripts) });

  c.register(DAEMON_HANDLERS, { useClass: DaemonHandlers, deps: [RUNTIME, INSTANCES, EVENT_BUS, SHUTDOWN] });
  c.register(SCRIPT_HANDLERS, { useClass: ScriptHandlers, deps: [SCRIPT_LIBRARY] });
  c.register(META_HANDLERS, { useClass: MetaHandlers });
  c.register(HANDLER_TABLE, {
    useFactory: (r) =>
      buildHandlerTable([r.resolve(DAEMON_HANDLERS), r.resolve(SCRIPT_HANDLERS), r.resolve(META_HANDLERS)]),
  });

  c.register(ROUTER, {
    useFactory: (r) =>
      new DefaultRouter(r.resolve(INSTANCES), r.resolve(HANDLER_TABLE), r.resolve(LOGGER), {
        defaultTimeoutMs: r.resolve(OPTIONS).defaultTimeoutMs,
        startedAt: r.resolve(RUNTIME).startedAt,
        reconnectGraceMs: r.resolve(OPTIONS).reconnectGraceMs,
      }),
  });
  c.register(HUB, {
    useFactory: (r) =>
      new DefaultConnectionHub(
        r.resolve(AUTHENTICATOR),
        r.resolve(INSTANCES),
        r.resolve(ROUTER),
        r.resolve(EVENT_BUS),
        r.resolve(LOGGER),
        { handshakeTimeoutMs: r.resolve(OPTIONS).handshakeTimeoutMs },
      ),
  });
  c.register(TRANSPORT, {
    useFactory: (r) => {
      const o = r.resolve(OPTIONS);
      return new WsTransport(r.resolve(HUB), r.resolve(AUTHENTICATOR), r.resolve(LOGGER), {
        host: o.host,
        port: o.port,
        pingIntervalMs: o.pingIntervalMs,
      });
    },
    // Closed explicitly by Daemon.stop() before the container is disposed.
    dispose: false,
  });
  return c;
}
