import { homedir } from 'node:os';
import {
  type ConfigPaths,
  DEFAULT_HOST,
  DEFAULT_PORT,
  DEFAULT_TIMEOUT_MS,
  ENV,
  isLoopbackHost,
  PING_INTERVAL_MS,
  resolveConfigPaths,
} from '@tabctl/protocol';
import type { DaemonConfig } from './config-store.js';
import { isLogLevel, type LogLevel } from './logger.js';

/** Options accepted by {@link createDaemon}; everything is optional. */
export interface DaemonOptions {
  /** Interface to bind (default 127.0.0.1, env TABCTL_HOST, config `host`). */
  host?: string;
  /** Port to bind; 0 picks a free port (default 47321, env TABCTL_PORT, config `port`). */
  port?: number;
  /** Config directory holding token, config.json, scripts, pid and log (default ~/.config/tabctl). */
  configDir?: string;
  /** Use this token instead of the token file. */
  token?: string;
  /** Extensions must send the pairing token (forced on when binding a non-loopback host). */
  requireExtensionToken?: boolean;
  /**
   * Allow binding a non-loopback host although the daemon speaks unencrypted ws:// (config
   * `insecureRemote`). Without it such a bind is refused (SPEC §3).
   */
  insecureRemote?: boolean;
  /** Minimum log level (default info, env TABCTL_LOG_LEVEL). `silent` disables logging. */
  logLevel?: LogLevel;
  /** Write the log file `daemon.log` (default true). */
  logFile?: boolean;
  /** Also log to stderr (foreground mode). */
  logToStderr?: boolean;
  /** Default per-request timeout in ms (default 30 000). */
  defaultTimeoutMs?: number;
  /**
   * How long after start a request that finds no matching browser waits for one to connect
   * (default 8 000, `RECONNECT_GRACE_MS`; 0 answers E_NO_BROWSER at once).
   */
  reconnectGraceMs?: number;
  /** WebSocket ping interval used to reap dead connections (default 20 000). */
  pingIntervalMs?: number;
  /** Time a new connection has to send `hello` (default 5 000). */
  handshakeTimeoutMs?: number;
  /** Write and honour the pid/lock file (default true). */
  pidFile?: boolean;
  /** Stop on SIGINT/SIGTERM (default false programmatically; the bin turns it on). */
  handleSignals?: boolean;
  /** Environment to read TABCTL_* variables from (default process.env). */
  env?: Readonly<Record<string, string | undefined>>;
}

/** Fully resolved options; produced once at startup by {@link resolveOptions}. */
export interface ResolvedOptions {
  host: string;
  port: number;
  paths: ConfigPaths;
  token: string | undefined;
  requireExtensionToken: boolean;
  insecureRemote: boolean;
  logLevel: LogLevel;
  logFile: boolean;
  logToStderr: boolean;
  defaultTimeoutMs: number;
  pingIntervalMs: number;
  reconnectGraceMs: number | undefined;
  handshakeTimeoutMs: number;
  pidFile: boolean;
  handleSignals: boolean;
}

export const isLoopback = (host: string): boolean => isLoopbackHost(host);

const toPort = (value: string | number | undefined): number | undefined => {
  if (value === undefined || value === '') return undefined;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 65_535 ? n : undefined;
};

export function configPathsFor(options: Pick<DaemonOptions, 'configDir' | 'env'>): ConfigPaths {
  const env = options.env ?? process.env;
  return resolveConfigPaths(
    options.configDir ? { ...env, [ENV.configDir]: options.configDir } : env,
    homedir(),
  );
}

/** Precedence: explicit option > environment > config.json > built-in default. */
export function resolveOptions(options: DaemonOptions, config: DaemonConfig): ResolvedOptions {
  const env = options.env ?? process.env;
  const host = (options.host ?? (env[ENV.host] || undefined) ?? config.host ?? DEFAULT_HOST).replace(
    /^\[(.*)\]$/,
    '$1', // `[::1]` as written in URLs: listen() wants the bare literal
  );
  const envLevel = env[ENV.logLevel];
  const logLevel =
    options.logLevel ?? (isLogLevel(envLevel) ? envLevel : undefined) ?? config.logLevel ?? 'info';
  return {
    host,
    port: options.port ?? toPort(env[ENV.port]) ?? toPort(config.port) ?? DEFAULT_PORT,
    paths: configPathsFor(options),
    token: options.token ?? undefined,
    // Pairing is required by default (SPEC §3); loopback daemons may opt out with `false`.
    requireExtensionToken:
      !isLoopback(host) || (options.requireExtensionToken ?? config.requireExtensionToken ?? true),
    insecureRemote: options.insecureRemote ?? config.insecureRemote === true,
    logLevel,
    logFile: options.logFile ?? true,
    logToStderr: options.logToStderr ?? false,
    defaultTimeoutMs: options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS,
    pingIntervalMs: options.pingIntervalMs ?? PING_INTERVAL_MS,
    reconnectGraceMs: options.reconnectGraceMs,
    handshakeTimeoutMs: options.handshakeTimeoutMs ?? 5_000,
    pidFile: options.pidFile ?? true,
    handleSignals: options.handleSignals ?? false,
  };
}
