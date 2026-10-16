import { readFileSync } from 'node:fs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type { TabctlClient } from '@tabctl/client';
import { DEFAULT_HOST, DEFAULT_PORT, EXTENSION_PATH, type InstanceInfo, TabctlError } from '@tabctl/protocol';
import type { CliInvocation } from '../argv/parser.js';
import {
  BROWSER_KINDS,
  type BrowserBinary,
  type BrowserFinder,
  type BrowserKind,
  FIREFOX_ENV,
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
    if (!o.extra.some((a) => a.startsWith('--window-size'))) args.push('--window-size=1280,720');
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
        `warning: ${binary.name} (${binary.path}) may ignore --load-extension (Chrome 137+). Prefer Chrome for Testing or Chromium: npx @puppeteer/browsers install chrome@stable`,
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
      return {
        kind,
        name: basename(path),
        path,
        engine: kind === 'firefox' ? 'gecko' : 'chromium',
        loadsUnpacked: true,
      };
    }
    const found = this.#finder.find(kind);
    if (found) return found;
    const available = this.#finder.findAll().map((b) => `${b.kind} (${b.path})`);
    const install =
      kind === 'firefox'
        ? `Install Firefox (Linux, no root: \`pnpm setup:firefox\` in the tabctl repo) or pass --executable <path> / set ${FIREFOX_ENV}.`
        : 'Install Chrome for Testing (npx @puppeteer/browsers install chrome@stable, or npx playwright install chromium) or pass --executable <path> / set TABCTL_CHROME.';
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
    const profile =
      profileFlag !== undefined ? resolve(this.#io.cwd, profileFlag) : join(endpoint.paths.profiles, kind);
    await mkdir(profile, { recursive: true, mode: 0o700 });
    const logDir = join(endpoint.paths.dir, 'logs');
    await mkdir(logDir, { recursive: true, mode: 0o700 });
    const log = join(logDir, `browser-${basename(profile)}.log`);
    await writeFile(log, '', { mode: 0o600 });

    const target = binary.engine === 'gecko' ? 'firefox' : 'chrome';
    let extension = this.#locations.extensionDir(target);
    const bootstrap = this.#bootstrap(invocation, status, endpoint.token);
    if (bootstrap) extension = await this.#copyWithBootstrap(extension, profile, target, bootstrap);

    const headless = invocation.flags.headless === true;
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
   * Settings the extension cannot know by itself: a non-default daemon address, a label, or the
   * pairing token when the daemon requires it. Undefined when the defaults work.
   */
  #bootstrap(
    invocation: CliInvocation,
    status: { host: string; port: number },
    token: string | undefined,
  ): Record<string, string> | undefined {
    const out: Record<string, string> = {};
    if (status.port !== DEFAULT_PORT || status.host !== DEFAULT_HOST) {
      const host = status.host === '0.0.0.0' || status.host === '::' ? DEFAULT_HOST : status.host;
      out.daemonUrl = `ws://${host.includes(':') ? `[${host}]` : host}:${status.port}${EXTENSION_PATH}`;
    }
    const label = stringFlag(invocation, 'label');
    if (label !== undefined) out.label = label;
    const config = this.#readConfig();
    if (token && (config.requireExtensionToken === true || status.host !== DEFAULT_HOST)) out.token = token;
    return Object.keys(out).length > 0 ? out : undefined;
  }

  #readConfig(): Record<string, unknown> {
    try {
      return JSON.parse(readFileSync(this.#connector.paths().config, 'utf8')) as Record<string, unknown>;
    } catch {
      return {};
    }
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
          throw new TabctlError(
            'E_NO_BROWSER',
            `The browser exited (${String(code)}) before its extension connected`,
            {
              hint: `See the browser log: ${log}. A profile already in use by a running browser cannot be launched twice.`,
              data: { log, tail: await this.#tail(log) },
            },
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
