import type { AutostartOptions, ClientOptions, DaemonEndpoint, TabctlClient } from '@tabctl/client';
import { type ConfigPaths, resolveConfigPaths, TABCTL_VERSION } from '@tabctl/protocol';
import type { Locations } from './locations.js';
import { openLiteChannel } from './transport/lite-channel.js';

/** Connection settings derived from global flags and the environment. */
export interface ConnectionSettings {
  daemonUrl?: string | undefined;
  token?: string | undefined;
  autostart: boolean;
  env: Readonly<Record<string, string | undefined>>;
  home: string;
}

/** Config paths without loading the client: $TABCTL_CONFIG_DIR > $XDG_CONFIG_HOME/tabctl > ~/.config/tabctl. */
export const configPathsFor = (
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): ConfigPaths => resolveConfigPaths(env, home);

/** Hands out the (single, lazily opened) daemon connection of this CLI invocation. */
export interface DaemonConnector {
  /** Connects, auto-starting the daemon unless disabled (per call or by `--no-autostart`). */
  connect(options?: { autostart?: boolean }): Promise<TabctlClient>;
  /** Where the daemon is expected and the token, without connecting. */
  endpoint(): Promise<DaemonEndpoint>;
  /** Config files (token, config.json, pid, log, scripts, profiles). */
  paths(): ConfigPaths;
  /** Options for @tabctl/client helpers (ensureDaemon, …). */
  clientOptions(extra?: Partial<AutostartOptions>): AutostartOptions;
  close(): Promise<void>;
}

export class DefaultDaemonConnector implements DaemonConnector, AsyncDisposable {
  readonly #settings: ConnectionSettings;
  readonly #locations: Locations;
  #client: Promise<TabctlClient> | undefined;
  #connected: TabctlClient | undefined;

  constructor(settings: ConnectionSettings, locations: Locations) {
    this.#settings = settings;
    this.#locations = locations;
  }

  clientOptions(extra: Partial<AutostartOptions> = {}): AutostartOptions {
    const s = this.#settings;
    const options: AutostartOptions = {
      env: s.env,
      clientName: 'tabctl',
      clientVersion: TABCTL_VERSION,
      channelFactory: openLiteChannel,
    };
    if (s.daemonUrl !== undefined) options.url = s.daemonUrl;
    if (s.token !== undefined) options.token = s.token;
    const entry = this.#locations.daemonEntry();
    if (entry !== undefined) options.daemonEntry = entry;
    options.autostart = s.autostart;
    return { ...options, ...extra };
  }

  connect(options: { autostart?: boolean } = {}): Promise<TabctlClient> {
    // A long-lived user (the MCP server) reconnects after the daemon restarted.
    if (this.#connected?.isClosed) this.#client = undefined;
    const clientOptions = this.clientOptions({
      autostart: this.#settings.autostart && options.autostart !== false,
    });
    // The WebSocket stack (ws, http, tls, zlib) loads only when a command needs the daemon.
    this.#client ??= import('@tabctl/client')
      .then(({ connectOrStart }) => connectOrStart(clientOptions))
      .then(
        (client) => {
          this.#connected = client;
          return client;
        },
        (error: unknown) => {
          this.#client = undefined;
          throw error;
        },
      );
    return this.#client;
  }

  async endpoint(): Promise<DaemonEndpoint> {
    const { discover } = await import('@tabctl/client');
    const options: ClientOptions = { env: this.#settings.env };
    if (this.#settings.daemonUrl !== undefined) options.url = this.#settings.daemonUrl;
    if (this.#settings.token !== undefined) options.token = this.#settings.token;
    return discover(options);
  }

  paths(): ConfigPaths {
    return configPathsFor(this.#settings.env, this.#settings.home);
  }

  async close(): Promise<void> {
    const pending = this.#client;
    this.#client = undefined;
    this.#connected = undefined;
    if (!pending) return;
    try {
      await (await pending).close();
    } catch {
      // Never connected: nothing to close.
    }
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }
}
