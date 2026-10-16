import type { Container } from '@tabctl/di';
import {
  type ConfigPaths,
  insecureRemoteWarning,
  remoteBindError,
  TABCTL_VERSION,
  TabctlError,
  urlHost,
} from '@tabctl/protocol';
import { readConfigFile } from './config-store.js';
import { buildContainer } from './container.js';
import { configPathsFor, type DaemonOptions, isLoopback, resolveOptions } from './options.js';
import { AUTH_TOKEN, LOGGER, OPTIONS, PID_LOCK, ROUTER, RUNTIME, SHUTDOWN, TRANSPORT } from './tokens.js';

export interface Daemon {
  readonly host: string;
  /** Actually bound port (useful with `port: 0`). */
  readonly port: number;
  /** Base WebSocket URL, e.g. `ws://127.0.0.1:47321` (append /client or /ext). */
  readonly url: string;
  /** Token clients must present. */
  readonly token: string;
  readonly paths: ConfigPaths;
  /** The composition root (tests may inspect services). */
  readonly container: Container;
  /** Graceful stop: fails pending requests, closes connections, removes the pid file. Idempotent. */
  stop(reason?: string): Promise<void>;
  /** Resolves once the daemon has fully stopped (by stop(), daemon.stop or a signal). */
  readonly closed: Promise<void>;
}

/** Creates and starts a daemon. Rejects if the pid lock is held or the port is taken. */
export async function createDaemon(options: DaemonOptions = {}): Promise<Daemon> {
  const config = readConfigFile(configPathsFor(options).config);
  const resolved = resolveOptions(options, config);
  const container = buildContainer(resolved);
  const log = container.resolve(LOGGER);
  try {
    const refused = remoteBindError(resolved.host, resolved.insecureRemote);
    if (refused) throw refused;
    if (resolved.pidFile) container.resolve(PID_LOCK).acquire();
    const token = container.resolve(AUTH_TOKEN);
    const address = await container.resolve(TRANSPORT).listen();
    const runtime = container.resolve(RUNTIME);
    runtime.host = address.host;
    runtime.port = address.port;
    if (resolved.pidFile) {
      container.resolve(PID_LOCK).update({
        host: address.host,
        port: address.port,
        version: TABCTL_VERSION,
        startedAt: new Date(runtime.startedAt).toISOString(),
      });
    }
    const daemon = new RunningDaemon(container, address.host, address.port, token);
    if (!isLoopback(address.host)) log.warn(insecureRemoteWarning(address.host, address.port));
    log.info('tabctld started', {
      version: TABCTL_VERSION,
      pid: process.pid,
      host: address.host,
      port: address.port,
      requireExtensionToken: resolved.requireExtensionToken,
      insecureRemote: resolved.insecureRemote,
    });
    return daemon;
  } catch (error) {
    log.error('tabctld failed to start', { error });
    await container.dispose();
    throw TabctlError.from(error);
  }
}

class RunningDaemon implements Daemon {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly token: string;
  readonly container: Container;
  readonly closed: Promise<void>;
  #resolveClosed!: () => void;
  #stopping: Promise<void> | undefined;
  readonly #onSignal: (signal: NodeJS.Signals) => void;

  constructor(container: Container, host: string, port: number, token: string) {
    this.container = container;
    this.host = host;
    this.port = port;
    this.url = `ws://${urlHost(host)}:${port}`;
    this.token = token;
    this.closed = new Promise((resolve) => {
      this.#resolveClosed = resolve;
    });
    container.resolve(SHUTDOWN).onRequest((reason) => void this.stop(reason));
    this.#onSignal = (signal) => void this.stop(signal);
    if (container.resolve(OPTIONS).handleSignals) {
      process.once('SIGINT', this.#onSignal);
      process.once('SIGTERM', this.#onSignal);
    }
  }

  get paths(): ConfigPaths {
    return this.container.resolve(OPTIONS).paths;
  }

  stop(reason = 'stop'): Promise<void> {
    this.#stopping ??= this.#stop(reason);
    return this.#stopping;
  }

  async #stop(reason: string): Promise<void> {
    process.off('SIGINT', this.#onSignal);
    process.off('SIGTERM', this.#onSignal);
    const log = this.container.resolve(LOGGER);
    log.info('tabctld stopping', { reason });
    try {
      this.container
        .resolve(ROUTER)
        .failAll(new TabctlError('E_BROWSER_DISCONNECTED', 'The daemon is shutting down'));
      await this.container.resolve(TRANSPORT).close();
      log.info('tabctld stopped');
    } finally {
      await this.container.dispose();
      this.#resolveClosed();
    }
  }
}
