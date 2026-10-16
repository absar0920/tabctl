import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import {
  CLIENT_PATH,
  type ConfigPaths,
  connectHostFor,
  DEFAULT_HOST,
  DEFAULT_PORT,
  ENV,
  isLoopbackHost,
  isPidFileOwnerRunning,
  isWildcardHost,
  type PidProbe,
  procStatStartTime,
  resolveConfigPaths,
  TabctlError,
  urlHost,
} from '@tabctl/protocol';

export interface DiscoveryOptions {
  /** Daemon URL (`ws://host:port`, path optional). Wins over everything else. */
  url?: string;
  /** Auth token. Default: env TABCTL_TOKEN, then the token file. */
  token?: string;
  /** Config directory (default: env TABCTL_CONFIG_DIR, XDG_CONFIG_HOME/tabctl, ~/.config/tabctl). */
  configDir?: string;
  /** Environment to read (default process.env). */
  env?: Readonly<Record<string, string | undefined>>;
}

export type EndpointSource = 'option' | 'env' | 'pidfile' | 'config' | 'default';

export interface DaemonEndpoint {
  /** Full client URL, e.g. ws://127.0.0.1:47321/client (a wildcard bind is dialed through loopback). */
  url: string;
  /** The daemon's address as configured (what it binds, e.g. 0.0.0.0). */
  host: string;
  port: number;
  token: string | undefined;
  paths: ConfigPaths;
  /** Where the address came from. */
  source: EndpointSource;
  /** True when the daemon is on this machine (loopback or wildcard address: autostart is possible). */
  local: boolean;
}

const readJson = (path: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

const readText = (path: string): string | undefined => {
  try {
    const text = readFileSync(path, 'utf8').trim();
    return text === '' ? undefined : text;
  } catch {
    return undefined;
  }
};

/**
 * Whether the daemon recorded in a pid file still runs. Not just "the pid is alive": after a crash,
 * reboot or container restart the pid may belong to another process. Compares the recorded start time
 * (else the command line) through `/proc` where available: cheap enough for every CLI call.
 */
export function isPidFileDaemonRunning(info: { pid: number; startTime?: string }): boolean {
  if (info.pid === process.pid) return true; // a daemon embedded in this very process
  // Only a process of this user can be the daemon of our (0700) config dir: EPERM means someone else's.
  try {
    process.kill(info.pid, 0);
  } catch {
    return false;
  }
  const probe: PidProbe = { alive: true };
  try {
    const startTime = procStatStartTime(readFileSync(`/proc/${info.pid}/stat`, 'utf8'));
    if (startTime !== undefined) probe.startTime = startTime;
    probe.cmdline = readFileSync(`/proc/${info.pid}/cmdline`, 'utf8').split('\0').join(' ').trim();
  } catch {
    // No /proc (macOS, Windows): the pid being alive is all we know.
  }
  return isPidFileOwnerRunning(info, probe);
}

/** The `daemon.pid` record (pid, bound host and port), or undefined when missing or malformed. */
export function readDaemonPidFile(path: string): { pid: number; host?: string; port: number } | undefined {
  const pid = readJson(path);
  const port = validPort(pid?.port);
  if (!pid || port === undefined || typeof pid.pid !== 'number') return undefined;
  return { pid: pid.pid, port, ...(typeof pid.host === 'string' ? { host: pid.host } : {}) };
}

const validPort = (value: unknown): number | undefined => {
  const n = typeof value === 'string' && value !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 65_535 ? n : undefined;
};

export function configPaths(options: Pick<DiscoveryOptions, 'configDir' | 'env'> = {}): ConfigPaths {
  const env = options.env ?? process.env;
  return resolveConfigPaths(
    options.configDir ? { ...env, [ENV.configDir]: options.configDir } : env,
    homedir(),
  );
}

/** Parses `ws://h:p[/path]`, `http(s)://…` or `h:p` into a client URL. */
export function parseDaemonUrl(input: string): { url: string; host: string; port: number } {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `ws://${input}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new TabctlError('E_INVALID_PARAMS', `Invalid daemon URL "${input}"`, {
      hint: 'Use ws://127.0.0.1:47321 (env TABCTL_URL or --daemon-url).',
    });
  }
  if (parsed.protocol === 'http:') parsed.protocol = 'ws:';
  else if (parsed.protocol === 'https:') parsed.protocol = 'wss:';
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new TabctlError('E_INVALID_PARAMS', `Unsupported daemon URL scheme "${parsed.protocol}"`);
  }
  if (parsed.pathname === '' || parsed.pathname === '/') parsed.pathname = CLIENT_PATH;
  const port = parsed.port === '' ? (parsed.protocol === 'wss:' ? 443 : 80) : Number(parsed.port);
  const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1'); // IPv6 literals without brackets
  // "Every interface" is not an address to dial: reach such a daemon through loopback.
  if (isWildcardHost(host)) parsed.hostname = urlHost(connectHostFor(host));
  return { url: parsed.toString(), host, port };
}

/** Client URL of a daemon at host:port (`ws://`, IPv6 bracketed, wildcard binds dialed via loopback). */
export const daemonUrl = (host: string, port: number): string =>
  `ws://${urlHost(connectHostFor(host))}:${port}${CLIENT_PATH}`;

const make = (
  host: string,
  port: number,
  source: EndpointSource,
): { url: string; host: string; port: number; source: EndpointSource } => ({
  url: daemonUrl(host, port),
  host,
  port,
  source,
});

/**
 * Finds the daemon: `url` option > TABCTL_URL > TABCTL_HOST/TABCTL_PORT > pid file of a running
 * daemon > config.json host/port > 127.0.0.1:47321. Token: option > TABCTL_TOKEN > token file.
 */
export function discover(options: DiscoveryOptions = {}): DaemonEndpoint {
  const env = options.env ?? process.env;
  const paths = configPaths(options);
  let found: { url: string; host: string; port: number; source: EndpointSource };
  const envUrl = env[ENV.url];
  const envHost = env[ENV.host];
  const envPort = validPort(env[ENV.port]);
  if (options.url) {
    found = { ...parseDaemonUrl(options.url), source: 'option' };
  } else if (envUrl) {
    found = { ...parseDaemonUrl(envUrl), source: 'env' };
  } else if (envHost || envPort) {
    found = make(envHost || DEFAULT_HOST, envPort ?? DEFAULT_PORT, 'env');
  } else {
    const pid = readJson(paths.pid);
    const pidPort = validPort(pid?.port);
    if (
      pid &&
      pidPort &&
      typeof pid.pid === 'number' &&
      isPidFileDaemonRunning({
        pid: pid.pid,
        ...(typeof pid.startTime === 'string' ? { startTime: pid.startTime } : {}),
      })
    ) {
      found = make(typeof pid.host === 'string' ? pid.host : DEFAULT_HOST, pidPort, 'pidfile');
    } else {
      const config = readJson(paths.config);
      const host = typeof config?.host === 'string' ? config.host : undefined;
      const port = validPort(config?.port);
      found =
        host || port
          ? make(host ?? DEFAULT_HOST, port ?? DEFAULT_PORT, 'config')
          : make(DEFAULT_HOST, DEFAULT_PORT, 'default');
    }
  }
  const token = options.token ?? (env[ENV.token] || undefined) ?? readText(paths.token);
  return { ...found, token, paths, local: isLoopbackHost(found.host) || isWildcardHost(found.host) };
}
