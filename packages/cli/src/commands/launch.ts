import { cp, mkdir, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import type { TabctlClient } from '@tabctl/client';
import {
  CLIENT_PATH,
  DEFAULT_EXTENSION_URL,
  DEFAULT_HOST,
  EXTENSION_PATH,
  type InstanceInfo,
  TabctlError,
} from '@tabctl/protocol';
import type { CliInvocation } from '../argv/parser.js';
import {
  BROWSER_KINDS,
  type BrowserBinary,
  type BrowserFinder,
  type BrowserKind,
  FIREFOX_ENV,
  INSTALL_CHROME,
  snapName,
  which,
} from '../browsers/finder.js';
import type { DaemonConnector } from '../connector.js';
import type { Io } from '../io.js';
import type { Locations } from '../locations.js';
import type { Outcome, Printer } from '../output/printer.js';
import type { ChildHandle, ProcessRunner } from '../process.js';
import { parseTimeout } from '../wire/params.js';
import { type CliCommandHandler, listFlag, positionals, stringFlag } from './types.js';

/** File the extension reads from its own package at startup (SPEC §4 "Bootstrap file"). */
export const BOOTSTRAP_FILE = 'bootstrap.json';
const DEFAULT_CONNECT_WAIT_MS = 30_000;
/**
 * Firefox caches parsed extension manifests per add-on id and version in the profile. A temporary
 * add-on rebuilt without a version bump would start with the stale manifest (e.g. an old CSP), so
 * `launch` drops the cache; Firefox rebuilds it on start.
 */
export const FIREFOX_WEBEXT_CACHE = ['startupCache', 'webext.sc.lz4'] as const;
const POLL_MS = 150;

/** Profile file recording which extension build the profile last ran (see {@link dropStaleWorker}). */
export const EXTENSION_STAMP = 'tabctl-extension.stamp';
/** Chromium's service-worker registrations and their cached scripts, per profile. */
export const CHROMIUM_WORKER_CACHE = [
  ['Default', 'Service Worker', 'Database'],
  ['Default', 'Service Worker', 'ScriptCache'],
] as const;

/**
 * Chromium keeps running the cached service worker of an unpacked extension whose version did not
 * change, so a rebuilt or upgraded tabctl would start with its old background code. When the
 * extension's manifest or background script differ from the build the profile last ran (or the
 * profile predates the stamp), the profile's service-worker registrations are dropped and Chromium
 * registers the worker afresh from the package. Websites re-register theirs on their next visit.
 * Returns whether it dropped them.
 */
export async function dropStaleWorker(profile: string, extension: string): Promise<boolean> {
  const { createHash } = process.getBuiltinModule('node:crypto');
  const hash = createHash('sha256');
  for (const file of ['manifest.json', 'background.js']) {
    hash.update(file).update(await readFile(join(extension, file)).catch(() => Buffer.alloc(0)));
  }
  const stamp = hash.digest('hex');
  const stampFile = join(profile, EXTENSION_STAMP);
  const previous = await readFile(stampFile, 'utf8').catch(() => undefined);
  if (previous === stamp) return false;
  for (const parts of CHROMIUM_WORKER_CACHE)
    await rm(join(profile, ...parts), { recursive: true, force: true });
  await writeFile(stampFile, stamp, { mode: 0o600 });
  return true;
}
/** Default headless window (see {@link chromiumArgs}). */
export const HEADLESS_WINDOW_SIZE = '1280,960';

/**
 * Profile lock symlinks: Chromium's `SingletonLock` -> `<hostname>-<pid>`, Firefox's `lock` ->
 * `<ip>:+<pid>` (Linux, macOS). Their target names the browser process that owns the profile.
 */
const PROFILE_LOCKS = { chromium: 'SingletonLock', gecko: 'lock' } as const;

/** Whether a process with this pid exists (EPERM: it does, it is someone else's). */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * The pid of a live browser holding `profile`, or undefined (no lock, a stale one left by a crash, or
 * one taken on another host sharing the directory, which the browser itself resolves).
 */
export async function profileOwner(
  profile: string,
  engine: 'chromium' | 'gecko',
): Promise<number | undefined> {
  let target: string;
  try {
    target = await readlink(join(profile, PROFILE_LOCKS[engine]));
  } catch {
    return undefined;
  }
  const m = engine === 'chromium' ? /^(.*)-(\d+)$/.exec(target) : /^(.*):\+(\d+)$/.exec(target);
  if (!m) return undefined;
  if (engine === 'chromium' && m[1] !== hostname()) return undefined;
  const pid = Number(m[2]);
  if (!(pid > 0) || pid === process.pid || !pidAlive(pid)) return undefined;
  // Where the command line is readable (Linux), a pid recycled after a crash is told apart: the owner
  // names its profile (`--user-data-dir=<profile>`, Firefox `-profile <profile>`).
  const cmdline = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => undefined);
  if (cmdline !== undefined && cmdline !== '' && !cmdline.includes(profile)) return undefined;
  return pid;
}

/**
 * Where a snap-confined browser can keep a profile: inside `$HOME` but not in a hidden directory
 * (`~/.config` is off limits to snaps), and not in the host's `/tmp` (snaps get a private one).
 */
export function snapReadable(path: string, home: string): boolean {
  const rel = relative(home, path);
  if (rel === '' || rel.startsWith('..') || resolve(home, rel) !== resolve(path)) return false;
  const parts = rel.split(sep);
  // ~/snap/<name>/... is the snap's own area and always readable, dot-dirs below it included.
  if (parts[0] === 'snap') return true;
  return !parts.some((p) => p.startsWith('.'));
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface ChromiumArgsOptions {
  profile: string;
  extension: string;
  headless: boolean;
  noSandbox: boolean;
  extra: readonly string[];
}

/** Command line of a Chromium-family browser with the unpacked extension loaded. */
export function chromiumArgs(o: ChromiumArgsOptions): string[] {
  const args = [
    `--user-data-dir=${o.profile}`,
    `--load-extension=${o.extension}`,
    `--disable-extensions-except=${o.extension}`,
    // Keeps --load-extension working in Chrome builds that gate it behind this feature.
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-search-engine-choice-screen',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ];
  if (o.headless) {
    args.push('--headless=new');
    // The size of the whole window: headless=new still lays out the toolbar and tab strip (~200 px), so
    // this leaves pages a viewport of about 1280x760 (less a debugger infobar while it shows).
    if (!o.extra.some((a) => a.startsWith('--window-size')))
      args.push(`--window-size=${HEADLESS_WINDOW_SIZE}`);
  }
  if (o.noSandbox) args.push('--no-sandbox');
  args.push(...o.extra);
  return args;
}

export interface WebExtArgsOptions {
  extension: string;
  firefox: string;
  profile: string;
  headless: boolean;
  extra: readonly string[];
}

/** `web-ext run` command line for Firefox with a persistent profile. */
export function webExtArgs(o: WebExtArgsOptions): string[] {
  const args = [
    'run',
    `--source-dir=${o.extension}`,
    `--firefox=${o.firefox}`,
    `--firefox-profile=${o.profile}`,
    '--profile-create-if-missing',
    '--keep-profile-changes',
    '--no-reload',
    '--no-input',
  ];
  if (o.headless) args.push('--arg=--headless');
  for (const a of o.extra) args.push(`--arg=${a}`);
  return args;
}

interface LaunchPlan {
  kind: BrowserKind;
  binary: BrowserBinary;
  command: string;
  args: (noSandbox: boolean) => string[];
  env: Record<string, string | undefined>;
  profile: string;
  extension: string;
  log: string;
  headless: boolean;
}

/**
 * `tabctl launch`: starts a browser with the extension and a persistent profile, then waits until
 * its extension instance connects to the daemon.
 */
export class LaunchCommand implements CliCommandHandler {
  readonly path = 'launch';
  readonly #connector: DaemonConnector;
  readonly #finder: BrowserFinder;
  readonly #locations: Locations;
  readonly #processes: ProcessRunner;
  readonly #printer: Printer;
  readonly #io: Io;

  constructor(
    connector: DaemonConnector,
    finder: BrowserFinder,
    locations: Locations,
    processes: ProcessRunner,
    printer: Printer,
    io: Io,
  ) {
    this.#connector = connector;
    this.#finder = finder;
    this.#locations = locations;
    this.#processes = processes;
    this.#printer = printer;
    this.#io = io;
  }

  async run(invocation: CliInvocation): Promise<Outcome | undefined> {
    positionals(invocation, 0, 0);
    const kind = this.#kind(stringFlag(invocation, 'browser'));
    const binary = this.#binary(kind, stringFlag(invocation, 'executable'));
    if (!binary.loadsUnpacked) {
      this.#printer.note(
        `warning: ${binary.name} (${binary.path}) may ignore --load-extension (Chrome 137+). Prefer Chrome for Testing or Chromium: ${INSTALL_CHROME}`,
      );
    }
    const client = await this.#connector.connect();
    const status = (await client.call('daemon.status')) as { host: string; port: number };
    const before = new Set((await this.#instances(client)).map((i) => i.instanceId));
    const plan = await this.#plan(invocation, kind, binary, status);
    const detach = invocation.flags.detach !== false;
    const waitMs = parseTimeout(invocation.globals.timeout) ?? DEFAULT_CONNECT_WAIT_MS;

    let noSandbox = binary.engine === 'chromium' && !this.#finder.chromiumSandbox();
    let child = this.#start(plan, noSandbox);
    let instance: InstanceInfo;
    try {
      instance = await this.#waitForInstance(client, child, before, waitMs, plan.log);
    } catch (error) {
      const sandboxFailure =
        binary.engine === 'chromium' &&
        !noSandbox &&
        (await this.#logMentions(plan.log, 'No usable sandbox'));
      if (!(error instanceof TabctlError) || !sandboxFailure) throw error;
      this.#printer.note('Chromium sandbox unavailable here; retrying with --no-sandbox.');
      noSandbox = true;
      child = this.#start(plan, noSandbox);
      instance = await this.#waitForInstance(client, child, before, waitMs, plan.log);
    }

    const result: Record<string, unknown> = {
      pid: child.pid ?? null,
      browser: binary.name,
      kind,
      engine: binary.engine,
      executable: binary.path,
      profile: plan.profile,
      extension: plan.extension,
      headless: plan.headless,
      sandbox: binary.engine === 'chromium' ? !noSandbox : null,
      ...(binary.snap ? { snap: binary.snap } : {}),
      detached: detach,
      log: plan.log,
      instance,
    };
    const open = stringFlag(invocation, 'open');
    if (open !== undefined) {
      result.opened = await client.call('tab.open', { url: open }, { target: instance.instanceId });
    }
    const human = [
      `Launched ${binary.name}${plan.headless ? ' (headless)' : ''}, pid ${child.pid ?? '?'}`,
      `instance ${instance.instanceId}  label "${instance.label}"  ${instance.browser.name} ${instance.browser.version}`,
      `profile  ${plan.profile}`,
      `log      ${plan.log}`,
    ].join('\n');
    const outcome: Outcome = { result, human };
    if (detach) {
      child.unref();
      return outcome;
    }
    this.#printer.print(outcome);
    this.#printer.note('Browser attached; Ctrl-C closes it.');
    const reason = await Promise.race([child.exited.then(() => 'exit'), this.#io.interrupted()]);
    if (reason !== 'exit') {
      child.kill('SIGTERM');
      await Promise.race([child.exited, delay(5_000)]);
      child.kill('SIGKILL');
    }
    return undefined;
  }

  #kind(value: string | undefined): BrowserKind {
    const kind = (value ?? 'chrome').toLowerCase();
    if ((BROWSER_KINDS as readonly string[]).includes(kind)) return kind as BrowserKind;
    throw new TabctlError('E_INVALID_PARAMS', `Unknown browser "${value}"`, {
      hint: `One of ${BROWSER_KINDS.join(', ')}.`,
    });
  }

  #binary(kind: BrowserKind, executable: string | undefined): BrowserBinary {
    if (executable !== undefined) {
      const path = resolve(this.#io.cwd, executable);
      const binary: BrowserBinary = {
        kind,
        name: basename(path),
        path,
        engine: kind === 'firefox' ? 'gecko' : 'chromium',
        loadsUnpacked: true,
      };
      const snap = snapName(path);
      return snap ? { ...binary, snap } : binary;
    }
    const found = this.#finder.find(kind);
    if (found) return found;
    const available = this.#finder.findAll().map((b) => `${b.kind} (${b.path})`);
    const install =
      kind === 'firefox'
        ? `Install Firefox (Linux, no root: \`pnpm setup:firefox\` in the tabctl repo) or pass --executable <path> / set ${FIREFOX_ENV}.`
        : `Install Chrome for Testing: ${INSTALL_CHROME}; or pass --executable <path> / set TABCTL_CHROME.`;
    throw new TabctlError('E_UNSUPPORTED', `No ${kind} browser found`, {
      hint:
        available.length > 0
          ? `Found: ${available.join(', ')}. Use --browser <kind> or --executable <path>. ${install}`
          : install,
    });
  }

  async #plan(
    invocation: CliInvocation,
    kind: BrowserKind,
    binary: BrowserBinary,
    status: { host: string; port: number },
  ): Promise<LaunchPlan> {
    const endpoint = await this.#connector.endpoint();
    const profileFlag = stringFlag(invocation, 'profile');
    // A snap browser cannot read ~/.config/tabctl: its default profile lives in the snap's own area.
    const profile =
      profileFlag !== undefined
        ? resolve(this.#io.cwd, profileFlag)
        : binary.snap
          ? join(this.#io.home, 'snap', binary.snap, 'common', 'tabctl', 'profiles', kind)
          : join(endpoint.paths.profiles, kind);
    if (binary.engine === 'chromium' && profile.includes(',')) {
      // The extension copy lives in the profile, and --load-extension takes a comma-separated list.
      throw new TabctlError(
        'E_INVALID_PARAMS',
        `Chromium cannot load an extension from a path with a comma: ${profile}`,
        {
          hint: 'Pick a --profile directory without commas.',
        },
      );
    }
    if (binary.snap && !snapReadable(profile, this.#io.home)) {
      this.#printer.note(
        `warning: ${binary.name} (${binary.path}) is a snap and cannot read ${profile} (hidden directories and /tmp are off limits). Use a --profile under ${join(this.#io.home, 'snap', binary.snap)} or a non-snap browser.`,
      );
    }
    const owner = await profileOwner(profile, binary.engine);
    if (owner !== undefined) {
      throw new TabctlError(
        'E_BAD_REQUEST',
        `The profile ${profile} is in use by a running browser (pid ${owner})`,
        {
          hint: 'Its extension is probably connected already (tabctl browsers). Pass --profile <dir> for another instance, or close that browser first.',
          data: { profile, pid: owner },
        },
      );
    }
    await mkdir(profile, { recursive: true, mode: 0o700 });
    const logDir = join(endpoint.paths.dir, 'logs');
    await mkdir(logDir, { recursive: true, mode: 0o700 });
    const log = join(logDir, `browser-${basename(profile)}.log`);
    await writeFile(log, '', { mode: 0o600 });

    const target = binary.engine === 'gecko' ? 'firefox' : 'chrome';
    let extension = this.#locations.extensionDir(target);
    const bootstrap = this.#bootstrap(invocation, extensionUrlFor(endpoint.url, status), endpoint.token);
    // A snap cannot read the build either when it sits in a hidden directory: it always gets a copy.
    if (bootstrap || binary.snap) {
      extension = await this.#copyWithBootstrap(extension, profile, target, bootstrap ?? {});
    }

    const headless = this.#headless(invocation);
    const extra = listFlag(invocation, 'arg');
    const env: Record<string, string | undefined> = { ...this.#io.env };
    if (binary.engine === 'gecko') {
      const webExt = this.#locations.webExtBinary() ?? which('web-ext', this.#io.env);
      if (!webExt) {
        throw new TabctlError('E_UNSUPPORTED', 'Launching Firefox needs web-ext', {
          hint: 'Install it (npm i -g web-ext) or load the extension manually: about:debugging, Load Temporary Add-on, `tabctl extension path --target firefox`.',
        });
      }
      if (headless) env.MOZ_HEADLESS = '1';
      await rm(join(profile, ...FIREFOX_WEBEXT_CACHE), { force: true });
      return {
        kind,
        binary,
        command: webExt,
        args: () => webExtArgs({ extension, firefox: binary.path, profile, headless, extra }),
        env,
        profile,
        extension,
        log,
        headless,
      };
    }
    if (await dropStaleWorker(profile, extension)) {
      this.#printer.debug("extension build changed: dropped the profile's cached service workers");
    }
    return {
      kind,
      binary,
      command: binary.path,
      args: (noSandbox) => chromiumArgs({ profile, extension, headless, noSandbox, extra }),
      env,
      profile,
      extension,
      log,
      headless,
    };
  }

  /**
   * `--headless`, or headless anyway on a Linux machine without a display (a VPS): a headed browser
   * could only exit with "Missing X server". `--headless false` there fails at once.
   */
  #headless(invocation: CliInvocation): boolean {
    const flag = invocation.flags.headless;
    if (flag === true) return true;
    const env = this.#io.env;
    const noDisplay = process.platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY;
    if (!noDisplay) return false;
    if (flag === false) {
      throw new TabctlError(
        'E_BAD_REQUEST',
        'No display: a headed browser cannot start here ($DISPLAY and $WAYLAND_DISPLAY are unset)',
        {
          hint: 'Use --headless, or a virtual display: start `Xvfb :99 &` and set DISPLAY=:99, or `xvfb-run -a tabctl launch --headless false --detach false` (xvfb-run ends the display when launch returns; see docs/headless-servers.md).',
        },
      );
    }
    this.#printer.note(
      'No display ($DISPLAY is unset): launching headless. Pass --headless to silence this.',
    );
    return true;
  }

  /**
   * Settings the extension cannot know by itself: a non-default daemon address, a label, and the
   * pairing token (the extension proves it knows it and checks that the daemon does: SPEC §3).
   * Undefined when the defaults work.
   */
  #bootstrap(
    invocation: CliInvocation,
    daemonUrl: string,
    token: string | undefined,
  ): Record<string, string> | undefined {
    const out: Record<string, string> = {};
    if (daemonUrl !== DEFAULT_EXTENSION_URL) out.daemonUrl = daemonUrl;
    const label = stringFlag(invocation, 'label');
    if (label !== undefined) out.label = label;
    if (token) out.token = token;
    return Object.keys(out).length > 0 ? out : undefined;
  }

  /** Copies the extension into the profile and adds bootstrap.json (the build itself stays pristine). */
  async #copyWithBootstrap(
    source: string,
    profile: string,
    target: string,
    bootstrap: Record<string, string>,
  ): Promise<string> {
    const dir = join(profile, `tabctl-extension-${target}`);
    await rm(dir, { recursive: true, force: true });
    await cp(source, dir, { recursive: true });
    await writeFile(join(dir, BOOTSTRAP_FILE), `${JSON.stringify(bootstrap, null, 2)}\n`, { mode: 0o600 });
    return dir;
  }

  #start(plan: LaunchPlan, noSandbox: boolean): ChildHandle {
    const args = plan.args(noSandbox);
    this.#printer.debug(`spawn ${plan.command} ${args.join(' ')}`);
    return this.#processes.spawn(plan.command, args, {
      detached: true,
      env: plan.env,
      stdio: { logFile: plan.log },
    });
  }

  async #instances(client: TabctlClient): Promise<InstanceInfo[]> {
    const list = (await client.call('browser.list')) as { instances?: InstanceInfo[] };
    return list.instances ?? [];
  }

  async #waitForInstance(
    client: TabctlClient,
    child: ChildHandle,
    before: ReadonlySet<string>,
    waitMs: number,
    log: string,
  ): Promise<InstanceInfo> {
    const deadline = Date.now() + waitMs;
    let exitedAt: number | undefined;
    while (Date.now() < deadline) {
      const fresh = (await this.#instances(client)).find((i) => !before.has(i.instanceId));
      if (fresh) return fresh;
      if (child.hasExited) {
        // A launcher (web-ext, a snap wrapper) may exit after handing off; give the extension a moment.
        exitedAt ??= Date.now();
        if (Date.now() - exitedAt > 2_000) {
          const code = await child.exited.catch((e: Error) => e.message);
          const tail = await this.#tail(log);
          const text = tail.join('\n');
          const why = /Missing X server|cannot open display|no DISPLAY environment/i.test(text)
            ? ' It found no display: use --headless, or start Xvfb and set DISPLAY.'
            : /SingletonLock|ProcessSingleton|already running/i.test(text)
              ? ' Another browser holds the profile: pass another --profile.'
              : '';
          throw new TabctlError(
            'E_NO_BROWSER',
            `The browser exited (${String(code)}) before its extension connected`,
            { hint: `See the browser log: ${log}.${why}`, data: { log, tail } },
          );
        }
      }
      await delay(POLL_MS);
    }
    child.kill('SIGTERM');
    throw new TabctlError('E_TIMEOUT', `The extension did not connect within ${waitMs} ms`, {
      hint: `Check the extension's daemon URL (options page) and \`tabctl doctor\`; browser log: ${log}. Raise the wait with --timeout.`,
      data: { log, tail: await this.#tail(log) },
    });
  }

  async #logMentions(log: string, text: string): Promise<boolean> {
    return (await readFile(log, 'utf8').catch(() => '')).includes(text);
  }

  async #tail(log: string): Promise<string[]> {
    const text = await readFile(log, 'utf8').catch(() => '');
    return text.split('\n').filter(Boolean).slice(-15);
  }
}

/**
 * The URL the launched browser's extension dials: the one this CLI reached the daemon through, with
 * `/client` swapped for `/ext` (the browser runs on this machine, so an SSH tunnel's local port or a
 * `wss://` proxy works for it too), else the daemon's own address (a wildcard bind through loopback).
 */
export function extensionUrlFor(clientUrl: string, status: { host: string; port: number }): string {
  try {
    const url = new URL(clientUrl);
    if (url.pathname.endsWith(CLIENT_PATH)) {
      url.pathname = `${url.pathname.slice(0, -CLIENT_PATH.length)}${EXTENSION_PATH}`;
      return url.toString();
    }
  } catch {
    // Not a URL: fall back to the daemon's address.
  }
  const host = status.host === '0.0.0.0' || status.host === '::' ? DEFAULT_HOST : status.host;
  return `ws://${host.includes(':') ? `[${host}]` : host}:${status.port}${EXTENSION_PATH}`;
}
