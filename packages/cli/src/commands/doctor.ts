import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { TabctlClient } from '@tabctl/client';
import type { InstanceInfo } from '@tabctl/protocol';
import { TABCTL_VERSION, TabctlError } from '@tabctl/protocol';
import type { CliInvocation } from '../argv/parser.js';
import { type BrowserFinder, INSTALL_CHROME } from '../browsers/finder.js';
import type { DaemonConnector } from '../connector.js';
import type { Io } from '../io.js';
import { EXTENSION_TARGETS, type Locations } from '../locations.js';
import type { Outcome } from '../output/printer.js';
import { type CliCommandHandler, positionals } from './types.js';

export type CheckStatus = 'ok' | 'warn' | 'fail';

export interface Check {
  name: string;
  status: CheckStatus;
  detail: string;
  fix?: string;
}

const MIN_NODE = [22, 12] as const;
/** Budget of the per-instance round trip. */
const PROBE_TIMEOUT_MS = 3_000;

/** `tabctl doctor`: one line per check with a fix for anything that is not OK. Exits 1 on failures. */
export class DoctorCommand implements CliCommandHandler {
  readonly path = 'doctor';
  readonly #connector: DaemonConnector;
  readonly #locations: Locations;
  readonly #finder: BrowserFinder;
  readonly #io: Io;

  constructor(connector: DaemonConnector, locations: Locations, finder: BrowserFinder, io: Io) {
    this.#connector = connector;
    this.#locations = locations;
    this.#finder = finder;
    this.#io = io;
  }

  async run(invocation: CliInvocation): Promise<Outcome> {
    positionals(invocation, 0, 0);
    const checks: Check[] = [this.#node(), ...(await this.#config())];
    checks.push(...(await this.#daemon()));
    checks.push(...this.#extension(), this.#browsers(), this.#display());
    const failed = checks.filter((c) => c.status === 'fail').length;
    const warned = checks.filter((c) => c.status === 'warn').length;
    const icon = { ok: '✓', warn: '!', fail: '✗' } as const;
    const human = [
      ...checks.map(
        (c) =>
          `${icon[c.status]} ${c.name.padEnd(18)} ${c.detail}${c.fix ? `\n  ${''.padEnd(18)} fix: ${c.fix}` : ''}`,
      ),
      '',
      failed > 0
        ? `${failed} problem(s) found.`
        : warned > 0
          ? `OK with ${warned} warning(s).`
          : 'Everything looks good.',
    ].join('\n');
    const outcome: Outcome = { result: { ok: failed === 0, checks }, human };
    if (failed > 0) outcome.exitCode = 1;
    return outcome;
  }

  #node(): Check {
    const [major, minor] = process.versions.node.split('.').map(Number) as [number, number];
    const ok = major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
    return ok
      ? { name: 'node', status: 'ok', detail: `v${process.versions.node}` }
      : {
          name: 'node',
          status: 'fail',
          detail: `v${process.versions.node} is too old`,
          fix: `Install Node ${MIN_NODE.join('.')} or newer.`,
        };
  }

  async #config(): Promise<Check[]> {
    const endpoint = await this.#connector.endpoint();
    const { paths } = endpoint;
    const checks: Check[] = [];
    try {
      const mode = statSync(paths.dir).mode & 0o777;
      checks.push(
        mode & 0o077
          ? {
              name: 'config dir',
              status: 'warn',
              detail: `${paths.dir} is accessible by other users (${mode.toString(8)})`,
              fix: `chmod 700 ${paths.dir}`,
            }
          : { name: 'config dir', status: 'ok', detail: paths.dir },
      );
    } catch {
      checks.push({
        name: 'config dir',
        status: 'warn',
        detail: `${paths.dir} does not exist yet`,
        fix: 'It is created when the daemon first starts (any tabctl command).',
      });
    }
    checks.push(
      endpoint.token
        ? { name: 'token', status: 'ok', detail: `present (${paths.token})` }
        : {
            name: 'token',
            status: 'warn',
            detail: 'no auth token yet',
            fix: 'The daemon creates it on first start; or pass --token / TABCTL_TOKEN.',
          },
    );
    return checks;
  }

  async #daemon(): Promise<Check[]> {
    const endpoint = await this.#connector.endpoint();
    const address = `ws://${endpoint.host}:${endpoint.port}`;
    let status: { version: string; pid: number; instances: InstanceInfo[]; defaultInstance?: string };
    let client: TabctlClient;
    try {
      client = await this.#connector.connect();
      status = (await client.call('daemon.status')) as typeof status;
    } catch (error) {
      const e = TabctlError.from(error);
      return [
        {
          name: 'daemon',
          status: 'fail',
          detail: `${address}: ${e.message}`,
          fix:
            e.code === 'E_UNAUTHORIZED'
              ? 'The token does not match: remove --token/TABCTL_TOKEN or restart the daemon.'
              : (e.hint ?? 'tabctl daemon start --foreground (shows startup errors)'),
        },
      ];
    }
    const checks: Check[] = [
      status.version === TABCTL_VERSION
        ? { name: 'daemon', status: 'ok', detail: `${address} (pid ${status.pid}, v${status.version})` }
        : {
            name: 'daemon',
            status: 'warn',
            detail: `${address} runs v${status.version}, this CLI is v${TABCTL_VERSION}`,
            fix: 'Restart it: tabctl daemon stop (the next command starts the new version).',
          },
    ];
    const instances = status.instances ?? [];
    if (instances.length === 0) {
      checks.push({
        name: 'browsers',
        status: 'fail',
        detail: 'no browser extension connected',
        fix: 'tabctl launch --headless (servers) or load `tabctl extension path` as an unpacked extension.',
      });
    } else {
      const list = instances
        .map((i) => `${i.label} [${i.browser.name} ${i.browser.version}, ${i.instanceId}]`)
        .join(', ');
      checks.push({ name: 'browsers', status: 'ok', detail: `${instances.length} connected: ${list}` });
      checks.push(...(await Promise.all(instances.map((i) => this.#probe(client, i)))));
      const missingCdp = instances.filter(
        (i) => i.browser.engine === 'chromium' && !i.capabilities.includes('debugger'),
      );
      if (missingCdp.length > 0) {
        checks.push({
          name: 'debugger',
          status: 'warn',
          detail: `no debugger capability in ${missingCdp.map((i) => i.label).join(', ')}`,
          fix: 'Set "Debugger usage" to auto in the extension options for trusted input, PDF and full-page screenshots.',
        });
      }
    }
    return checks;
  }

  /**
   * One cheap round trip through each instance: a connected extension can still be unable to work
   * (paused from its popup, a stuck background).
   */
  async #probe(client: TabctlClient, instance: InstanceInfo): Promise<Check> {
    const name = `browser ${instance.label}`;
    try {
      const result = (await client.call(
        'group.list',
        {},
        { target: instance.instanceId, timeoutMs: PROBE_TIMEOUT_MS },
      )) as { groups?: { tabs?: unknown[] }[] } | null;
      const groups = result?.groups ?? [];
      const tabs = groups.reduce((n, g) => n + (g.tabs?.length ?? 0), 0);
      return {
        name,
        status: 'ok',
        detail: `answers; ${groups.length} agent group(s), ${tabs} tab(s)`,
      };
    } catch (error) {
      const e = TabctlError.from(error);
      if (e.code === 'E_PERMISSION') {
        return {
          name,
          status: 'warn',
          detail: 'agent control is paused in its popup: every command is refused',
          fix: 'Click "Resume agent control" in the tabctl extension popup of that browser.',
        };
      }
      return {
        name,
        status: 'warn',
        detail: `does not answer: ${e.message}`,
        fix: e.code === 'E_TIMEOUT' ? 'Reload the extension or restart the browser.' : e.hint,
      };
    }
  }

  #extension(): Check[] {
    return EXTENSION_TARGETS.map((target): Check => {
      try {
        const dir = this.#locations.extensionDir(target);
        const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { version?: string };
        return { name: `extension ${target}`, status: 'ok', detail: `${dir} (v${manifest.version ?? '?'})` };
      } catch (error) {
        const e = TabctlError.from(error);
        return {
          name: `extension ${target}`,
          status: target === 'chrome' ? 'fail' : 'warn',
          detail: 'not built',
          fix: e.hint ?? 'pnpm --filter @tabctl/extension build',
        };
      }
    });
  }

  #browsers(): Check {
    const all = this.#finder.findAll();
    if (all.length === 0) {
      return {
        name: 'browser binaries',
        status: 'warn',
        detail: 'none found',
        fix: `${INSTALL_CHROME}, or set TABCTL_CHROME.`,
      };
    }
    const launchable = all.filter((b) => b.loadsUnpacked);
    const detail = all.map((b) => `${b.name}${b.snap ? ' [snap]' : ''} (${b.path})`).join(', ');
    return launchable.length > 0
      ? { name: 'browser binaries', status: 'ok', detail }
      : {
          name: 'browser binaries',
          status: 'warn',
          detail: `${detail}: branded Chrome ignores --load-extension`,
          fix: 'Install Chrome for Testing or Chromium for `tabctl launch`, or load the extension by hand.',
        };
  }

  #display(): Check {
    if (process.platform !== 'linux') return { name: 'display', status: 'ok', detail: process.platform };
    const display = this.#io.env.DISPLAY || this.#io.env.WAYLAND_DISPLAY;
    return display
      ? { name: 'display', status: 'ok', detail: display }
      : {
          name: 'display',
          status: 'ok',
          detail:
            'no display (headless server): `tabctl launch` runs headless, or start Xvfb and set DISPLAY',
        };
  }
}
