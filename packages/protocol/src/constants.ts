/** Wire protocol version carried in hello/welcome frames. */
export const PROTOCOL_VERSION = 1;

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 47321;
export const CLIENT_PATH = '/client';
export const EXTENSION_PATH = '/ext';
export const DEFAULT_EXTENSION_URL = `ws://${DEFAULT_HOST}:${DEFAULT_PORT}${EXTENSION_PATH}`;

/** Maximum WebSocket frame size accepted by every party (64 MiB, screenshots/PDFs are large). */
export const MAX_FRAME_BYTES = 64 * 1024 * 1024;
/** Default per-request timeout enforced by the daemon. */
export const DEFAULT_TIMEOUT_MS = 30_000;
/**
 * Largest request timeout (≈ 24.8 days, the largest delay `setTimeout` accepts; longer delays fire at
 * once). Larger requested timeouts are clamped to it everywhere.
 */
export const MAX_TIMEOUT_MS = 2_147_483_647;
/** Application-level ping interval (also keeps the MV3 service worker alive). */
export const PING_INTERVAL_MS = 20_000;
/** How long the CLI waits for an auto-started daemon to become ready. */
export const DAEMON_START_TIMEOUT_MS = 3_000;
/** Default auto-wait for element interactions (attached, visible, enabled, stable). */
export const DEFAULT_ACTION_TIMEOUT_MS = 5_000;
/** Default timeout of explicit wait.* commands. */
export const DEFAULT_WAIT_TIMEOUT_MS = 10_000;
/** Idle time after which the CDP driver detaches from a tab. */
export const DEBUGGER_IDLE_DETACH_MS = 30_000;

export const DEFAULT_GROUP_TITLE = '🤖 Agent';
export const DEFAULT_GROUP_COLOR = 'purple';

/** Native tab-group colors (chrome.tabGroups.Color). */
export const GROUP_COLORS = [
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
  'orange',
] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];

/** Environment variables understood by the CLI, client and daemon. */
export const ENV = {
  host: 'TABCTL_HOST',
  port: 'TABCTL_PORT',
  url: 'TABCTL_URL',
  token: 'TABCTL_TOKEN',
  browser: 'TABCTL_BROWSER',
  group: 'TABCTL_GROUP',
  configDir: 'TABCTL_CONFIG_DIR',
  chrome: 'TABCTL_CHROME',
  logLevel: 'TABCTL_LOG_LEVEL',
} as const;

/** Files below the config directory. */
export const CONFIG_FILES = {
  token: 'token',
  config: 'config.json',
  scripts: 'scripts',
  pid: 'daemon.pid',
  log: 'daemon.log',
  profiles: 'profiles',
} as const;

export interface ConfigPaths {
  dir: string;
  token: string;
  config: string;
  scripts: string;
  pid: string;
  log: string;
  profiles: string;
}

/**
 * Resolves tabctl's config paths without touching Node APIs (callers pass env and home directory):
 * `$TABCTL_CONFIG_DIR`, else `$XDG_CONFIG_HOME/tabctl`, else `<home>/.config/tabctl`.
 */
export function resolveConfigPaths(
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): ConfigPaths {
  const dir =
    env[ENV.configDir] || (env.XDG_CONFIG_HOME ? `${env.XDG_CONFIG_HOME}/tabctl` : `${home}/.config/tabctl`);
  return {
    dir,
    token: `${dir}/${CONFIG_FILES.token}`,
    config: `${dir}/${CONFIG_FILES.config}`,
    scripts: `${dir}/${CONFIG_FILES.scripts}`,
    pid: `${dir}/${CONFIG_FILES.pid}`,
    log: `${dir}/${CONFIG_FILES.log}`,
    profiles: `${dir}/${CONFIG_FILES.profiles}`,
  };
}

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const LOCAL_HOST_RE = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i;

/**
 * Normalizes a user/agent supplied URL: URLs with a scheme are kept, `localhost`/loopback hosts get
 * `http://`, any other bare host gets `https://` (`example.com/a` -> `https://example.com/a`).
 */
export function normalizeUrl(input: string): string {
  const url = input.trim();
  if (SCHEME_RE.test(url) && !/^[^:/]+:\d+(\/|$)/.test(url)) return url;
  return LOCAL_HOST_RE.test(url) ? `http://${url}` : `https://${url}`;
}
