import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { InstanceInfo } from '@tabctl/protocol';
import type { Cli } from './cli.js';
import { EXTENSION_DIR, findChrome } from './paths.js';
import type { ManagedProcess, ProcessManager } from './processes.js';

export interface BrowserHandle {
  readonly process: ManagedProcess;
  readonly label: string;
  readonly profile: string;
  /** The extension copy the browser loaded (its id derives from this path). */
  readonly extension: string;
  readonly logFile: string;
  /** Download directory configured in the profile preferences. */
  readonly downloadDir: string;
  readonly instance: InstanceInfo;
}

export interface LaunchOptions {
  /** Directory owning the profile, extension copy and logs of this browser. */
  dir: string;
  /** Daemon port the extension should dial. */
  daemonPort: number;
  /** Pairing token (the daemon's token file): the extension proves it knows it (SPEC §3). */
  token: string;
  label: string;
  /** How long to wait for the extension to connect. */
  timeoutMs?: number;
  /** More browser switches (e.g. `--remote-debugging-port=0`). */
  extraArgs?: readonly string[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Launches Chrome for Testing headless with a copy of the built extension whose `bootstrap.json`
 * points at the test daemon and sets the instance label, then waits until that instance shows up
 * in `tabctl browsers`.
 */
export async function launchChrome(
  processes: ProcessManager,
  cli: Cli,
  options: LaunchOptions,
): Promise<BrowserHandle> {
  const profile = join(options.dir, 'profile');
  const extension = join(options.dir, 'extension');
  const logFile = join(options.dir, 'chrome.log');
  const downloadDir = join(options.dir, 'downloads');
  await mkdir(join(profile, 'Default'), { recursive: true });
  await mkdir(downloadDir, { recursive: true });
  // Keep downloads inside the run's temp dir instead of ~/Downloads.
  await writeFile(
    join(profile, 'Default', 'Preferences'),
    JSON.stringify({ download: { default_directory: downloadDir, prompt_for_download: false } }),
  );
  await cp(EXTENSION_DIR, extension, { recursive: true });
  await writeFile(
    join(extension, 'bootstrap.json'),
    JSON.stringify({
      daemonUrl: `ws://127.0.0.1:${options.daemonPort}/ext`,
      label: options.label,
      token: options.token,
    }),
  );
  const proc = processes.spawn(
    `chrome:${options.label}`,
    findChrome(),
    [
      '--headless=new',
      '--no-sandbox',
      `--user-data-dir=${profile}`,
      `--load-extension=${extension}`,
      `--disable-extensions-except=${extension}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disable-search-engine-choice-screen',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--window-size=1280,720',
      ...(options.extraArgs ?? []),
      'about:blank',
    ],
    { logFile },
  );
  const deadline = Date.now() + (options.timeoutMs ?? 30_000);
  while (Date.now() < deadline) {
    if (proc.hasExited()) {
      const log = await readFile(logFile, 'utf8').catch(() => '');
      throw new Error(`Chrome (${options.label}) exited before connecting:\n${log.slice(-3000)}`);
    }
    const list = await cli.ok<{ instances: InstanceInfo[] }>(['browsers']).catch(() => undefined);
    const instance = list?.instances.find((i) => i.label === options.label);
    if (instance) {
      return { process: proc, label: options.label, profile, extension, logFile, downloadDir, instance };
    }
    await sleep(150);
  }
  await processes.kill(proc);
  const log = await readFile(logFile, 'utf8').catch(() => '');
  throw new Error(`extension of Chrome (${options.label}) did not connect:\n${log.slice(-3000)}`);
}

export interface LaunchedFirefox {
  pid: number;
  instance: InstanceInfo;
  profile: string;
  extension: string;
  executable: string;
  headless: boolean;
  log: string;
}

/**
 * Launches headless Firefox through the real `tabctl launch --browser firefox` (web-ext, a profile
 * under `dir`, a bootstrap copy of `dist/firefox` pointing at the test daemon) and adopts its process
 * group for teardown. The Firefox binary is handed over as `TABCTL_FIREFOX`, as a user would.
 */
export async function launchFirefox(
  processes: ProcessManager,
  cli: Cli,
  options: { dir: string; label: string; firefox: string; timeoutMs?: number },
): Promise<LaunchedFirefox> {
  const launched = await cli.ok<LaunchedFirefox>(
    [
      'launch',
      '--browser',
      'firefox',
      '--headless',
      '--label',
      options.label,
      '--profile',
      join(options.dir, 'profile'),
      '--timeout',
      String(options.timeoutMs ?? 60_000),
    ],
    { env: { TABCTL_FIREFOX: options.firefox } },
  );
  processes.adopt(launched.pid);
  return launched;
}
