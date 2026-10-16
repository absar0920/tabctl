import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DAEMON_START_TIMEOUT_MS, TabctlError } from '@tabctl/protocol';
import { type ClientOptions, TabctlClient } from './client.js';
import { type DaemonEndpoint, discover } from './discovery.js';

/** A spawned daemon process, as far as the starter cares. */
export interface DaemonProcess {
  /** Exit code once the process has exited (it should not while the daemon runs). */
  readonly exitCode: number | null | undefined;
  readonly error: Error | undefined;
}

export type DaemonSpawner = (
  entry: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
) => DaemonProcess;

export interface AutostartOptions extends ClientOptions {
  /** Start the daemon when it is not running (default true; only for loopback addresses). */
  autostart?: boolean;
  /** Path of the daemon entry script (default: resolve `@tabctl/daemon/bin`). */
  daemonEntry?: string;
  /** How long to wait for a started daemon (default 3000 ms). */
  startTimeoutMs?: number;
  /** Starts the process (tests inject fakes). */
  spawner?: DaemonSpawner;
}

/** Finds the bundled `tabctld` entry of the installed @tabctl/daemon package. */
export function resolveDaemonEntry(): string {
  try {
    return fileURLToPath(import.meta.resolve('@tabctl/daemon/bin'));
  } catch (cause) {
    throw new TabctlError('E_DAEMON_UNAVAILABLE', 'Cannot locate the tabctld binary (@tabctl/daemon)', {
      hint: 'Start it yourself with `tabctld` / `tabctl daemon start`, or pass daemonEntry.',
      cause,
    });
  }
}

/** Spawns `node <entry> …args` detached from this process, with stdio ignored. */
export const spawnDetached: DaemonSpawner = (entry, args, env) => {
  const state: { exitCode: number | null | undefined; error: Error | undefined } = {
    exitCode: undefined,
    error: undefined,
  };
  const child = spawn(process.execPath, [entry, ...args], {
    detached: true,
    stdio: 'ignore',
    env: env as NodeJS.ProcessEnv,
    windowsHide: true,
  });
  child.on('exit', (code) => {
    state.exitCode = code;
  });
  child.on('error', (error) => {
    state.error = error;
  });
  child.unref();
  return state;
};

const isUnavailable = (error: unknown): boolean =>
  error instanceof TabctlError && error.code === 'E_DAEMON_UNAVAILABLE';

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Connects to the daemon, starting it first if it is not running (detached, so it outlives this
 * process). The first successful connection is returned, so autostart costs no extra round trip.
 */
export async function connectOrStart(options: AutostartOptions = {}): Promise<TabctlClient> {
  try {
    return await TabctlClient.connect(options);
  } catch (error) {
    if (!isUnavailable(error) || options.autostart === false) throw error;
    const endpoint = discover(options);
    if (!endpoint.local) throw error;
    return startAndConnect(endpoint, options);
  }
}

/** Makes sure a daemon is running; reports whether this call started it. */
export async function ensureDaemon(
  options: AutostartOptions = {},
): Promise<{ started: boolean; endpoint: DaemonEndpoint }> {
  let started = false;
  let client: TabctlClient;
  try {
    client = await TabctlClient.connect(options);
  } catch (error) {
    const endpoint = discover(options);
    if (!isUnavailable(error) || options.autostart === false || !endpoint.local) throw error;
    client = await startAndConnect(endpoint, options);
    started = true;
  }
  await client.close();
  return { started, endpoint: client.endpoint ?? discover(options) };
}

async function startAndConnect(endpoint: DaemonEndpoint, options: AutostartOptions): Promise<TabctlClient> {
  const entry = options.daemonEntry ?? resolveDaemonEntry();
  const args = ['--host', endpoint.host, '--port', String(endpoint.port), '--config-dir', endpoint.paths.dir];
  const child = (options.spawner ?? spawnDetached)(entry, args, options.env ?? process.env);
  const timeoutMs = options.startTimeoutMs ?? DAEMON_START_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  // The daemon creates the token file on first start, so re-discover on every attempt; but keep
  // the address we started it on.
  const attemptOptions = { ...options, url: endpoint.url };
  // Refused loopback connections are cheap, so poll tightly: readiness latency matters for the CLI.
  let wait = 20;
  let triesAfterExit = 0;
  let lastError: unknown;
  while (Date.now() < deadline) {
    await delay(wait);
    wait = Math.min(wait * 1.25, 50);
    try {
      return await TabctlClient.connect({
        ...attemptOptions,
        connectTimeoutMs: Math.max(100, Math.min(1_000, deadline - Date.now())),
      });
    } catch (error) {
      if (!isUnavailable(error)) throw error;
      lastError = error;
    }
    // A daemon that exited may have lost a start race against another one; give that one a moment.
    if ((child.exitCode !== undefined || child.error) && ++triesAfterExit > 3) break;
  }
  const exited =
    child.error !== undefined
      ? ` (spawn failed: ${child.error.message})`
      : child.exitCode !== undefined
        ? ` (tabctld exited with code ${child.exitCode})`
        : '';
  throw new TabctlError(
    'E_DAEMON_UNAVAILABLE',
    `The daemon did not become ready within ${timeoutMs} ms${exited}`,
    {
      hint: `See ${endpoint.paths.log}, or run \`tabctld --foreground\` to see why.`,
      cause: lastError,
    },
  );
}
