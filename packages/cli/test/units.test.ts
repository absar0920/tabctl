import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TabctlClient } from '@tabctl/client';
import { CLI_COMMANDS, COMMANDS, MAX_TIMEOUT_MS, NAMESPACE_TITLES, TabctlError } from '@tabctl/protocol';
import { describe, expect, it } from 'vitest';
import {
  FIREFOX_ENV,
  firefoxCacheDir,
  SystemBrowserFinder,
  snapName,
  which,
} from '../src/browsers/finder.js';
import { tailLines } from '../src/commands/daemon.js';
import type { DaemonConnector } from '../src/connector.js';
import { renderHelp, renderRootHelp } from '../src/help.js';
import { FileLocations } from '../src/locations.js';
import { McpToolExecutor } from '../src/mcp/tools.js';
import { resolveOutput, StdPrinter } from '../src/output/printer.js';
import { createHookTable } from '../src/wire/hooks.js';
import { parseTimeout } from '../src/wire/params.js';
import { DaemonStopHook } from '../src/wire/stream-hooks.js';
import type { WireContext } from '../src/wire/types.js';
import { MemoryIo } from './helpers.js';

const tmp = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

describe('help', () => {
  it('renders per-command help from the registry', () => {
    for (const c of COMMANDS) {
      const text = renderHelp(c.cli.path, 100);
      expect(text, c.method).toContain(`Usage: tabctl ${c.cli.path.join(' ')}`);
      expect(text).toContain(c.summary.slice(0, 30));
      for (const example of c.examples) expect(text).toContain(example);
      for (const param of Object.keys(c.params.properties))
        expect(text).toMatch(new RegExp(`--${param.replace(/[A-Z]/g, (x) => `-${x.toLowerCase()}`)}\\b`));
    }
    for (const c of CLI_COMMANDS) expect(renderHelp(c.path, 100)).toContain(`Usage: ${c.usage}`);
  });

  it('resolves aliases, method names and tool names', () => {
    expect(renderHelp(['click'], 100)).toContain('method el.click');
    expect(renderHelp(['el.click'], 100)).toContain('Usage: tabctl el click');
    expect(renderHelp(['el_click'], 100)).toContain('Usage: tabctl el click');
  });

  it('lists namespaces and their commands', () => {
    const root = renderRootHelp(100);
    for (const ns of ['tab', 'group', 'page', 'el', 'js', 'capture', 'network', 'emulate']) {
      expect(root).toContain(`${NAMESPACE_TITLES[ns]}:`);
    }
    const tabs = renderHelp(['tab'], 100);
    expect(tabs).toContain('tab open [url]');
    expect(renderHelp(['daemon'], 100)).toContain('daemon start [--foreground]');
    expect(() => renderHelp(['bogus'], 100)).toThrow(TabctlError);
  });

  it('wraps to the terminal width', () => {
    const lines = renderHelp(['page', 'map'], 60).split('\n');
    expect(lines.filter((l) => !l.startsWith('  tabctl') && l.length > 60)).toEqual([]);
  });
});

describe('hooks', () => {
  const io = new MemoryIo();
  const table = createHookTable(io, {} as DaemonConnector, new StdPrinter(io, resolveOutput({}, false)));

  it('only hook registry methods', () => {
    for (const method of table.keys())
      expect(
        COMMANDS.some((c) => c.method === method),
        method,
      ).toBe(true);
  });

  it('cover every CLI-only flag declared in the registry', () => {
    const owners: Record<string, string[]> = {
      file: ['prepare'],
      path: ['finish'],
      base64: ['finish'],
      follow: ['execute'],
      exec: ['prepare'],
    };
    for (const c of COMMANDS) {
      for (const flag of c.cli.flags) {
        const hook = table.get(c.method);
        expect(hook, `${c.method} --${flag.name} has no hook`).toBeDefined();
        const needs = owners[flag.name];
        expect(needs, `unknown CLI flag ${flag.name}`).toBeDefined();
        for (const fn of needs ?? [])
          expect(typeof (hook as unknown as Record<string, unknown>)[fn], `${c.method} ${fn}`).toBe(
            'function',
          );
      }
    }
  });
});

describe('DaemonStopHook', () => {
  const stopWith = async (endpointLocal: boolean, answerPid: number) => {
    const dir = tmp('tabctl-stop-');
    const pidFile = join(dir, 'daemon.pid');
    // This config dir's pid file names a live process that is not the daemon being stopped.
    writeFileSync(pidFile, JSON.stringify({ pid: process.pid, host: '127.0.0.1', port: 1, version: '0' }));
    const calls: string[] = [];
    const connector = {
      paths: () => ({ pid: pidFile }),
      connect: async () => ({
        endpoint: { local: endpointLocal },
        closed: Promise.resolve(),
        call: async (method: string) => {
          calls.push(method);
          return { stopping: true, pid: answerPid };
        },
      }),
    } as unknown as DaemonConnector;
    const ctx = { command: COMMANDS.find((c) => c.method === 'daemon.stop'), call: {} } as WireContext;
    const started = Date.now();
    const outcome = await new DaemonStopHook(connector).execute(ctx);
    return { outcome, calls, elapsed: Date.now() - started };
  };

  it('reports the pid of the daemon it reached, not the local pid file', async () => {
    const { outcome, calls, elapsed } = await stopWith(false, 424242);
    expect(calls).toEqual(['daemon.stop']);
    expect(outcome.result).toEqual({ stopping: true, pid: 424242 });
    expect(outcome.human).toBe('Daemon stopped (pid 424242).');
    // A remote daemon has no local process to wait for.
    expect(elapsed).toBeLessThan(1_000);
  });

  it('waits for a local daemon process to exit, and not for an unrelated live pid', async () => {
    const remote = await stopWith(false, process.pid);
    expect(remote.elapsed).toBeLessThan(1_000);
    const local = await stopWith(true, process.pid);
    expect(local.elapsed).toBeGreaterThanOrEqual(2_900);
  });
});

describe('tailLines', () => {
  it('returns the last lines, and none for a count of 0', async () => {
    const dir = tmp('tabctl-tail-');
    const path = join(dir, 'daemon.log');
    writeFileSync(path, 'a\nb\nc\n');
    expect(await tailLines(path, 2)).toEqual({ lines: ['b', 'c'], size: 6 });
    expect(await tailLines(path, 0)).toEqual({ lines: [], size: 6 });
  });
});

describe('parseTimeout', () => {
  it('accepts ms, s and m', () => {
    expect(parseTimeout('1500')).toBe(1500);
    expect(parseTimeout('2s')).toBe(2000);
    expect(parseTimeout('1.5m')).toBe(90_000);
    expect(parseTimeout(undefined)).toBeUndefined();
    expect(() => parseTimeout('soon')).toThrow(/Invalid --timeout/);
  });

  it('rejects timeouts below 1 ms instead of sending a malformed frame', () => {
    for (const text of ['0', '0.4', '0ms', '0s']) {
      expect(() => parseTimeout(text)).toThrow(/must be at least 1 ms/);
      try {
        parseTimeout(text);
      } catch (error) {
        expect(error).toMatchObject({ code: 'E_INVALID_PARAMS' });
      }
    }
    expect(parseTimeout('0.6')).toBe(1);
  });

  it('clamps huge timeouts to the largest timer delay', () => {
    expect(parseTimeout('99999999999')).toBe(MAX_TIMEOUT_MS);
    expect(parseTimeout('100000m')).toBe(MAX_TIMEOUT_MS);
    expect(parseTimeout(String(MAX_TIMEOUT_MS))).toBe(MAX_TIMEOUT_MS);
  });
});

describe('SystemBrowserFinder', () => {
  const exe = (path: string) => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, '#!/bin/sh\n');
    chmodSync(path, 0o755);
  };

  // Linux layout: on macOS and Windows the real /Applications and Program Files installs are found too.
  it.runIf(process.platform === 'linux')(
    'prefers Chrome for Testing, then PATH browsers, honours TABCTL_CHROME',
    () => {
      const home = tmp('tabctl-home-');
      const bin = tmp('tabctl-bin-');
      exe(join(home, '.cache/ms-playwright/chromium-1100/chrome-linux64/chrome'));
      exe(join(home, '.cache/ms-playwright/chromium-1248/chrome-linux64/chrome'));
      exe(join(home, '.cache/ms-playwright/chromium_headless_shell-1248/chrome-linux/headless_shell'));
      // `npx @puppeteer/browsers install chrome@stable --path ~/.cache/puppeteer` (INSTALL_CHROME).
      exe(join(home, '.cache/puppeteer/chrome/linux-131.0.6778.85/chrome-linux64/chrome'));
      exe(join(bin, 'google-chrome'));
      exe(join(bin, 'vivaldi'));
      exe(join(bin, 'firefox'));
      writeFileSync(join(bin, 'brave'), 'not executable');
      const finder = new SystemBrowserFinder({ PATH: bin }, home);
      const all = finder.findAll();
      expect(all[0]?.path).toBe(join(home, '.cache/ms-playwright/chromium-1248/chrome-linux64/chrome'));
      expect(
        all.some((b) => b.path.endsWith('puppeteer/chrome/linux-131.0.6778.85/chrome-linux64/chrome')),
      ).toBe(true);
      expect(finder.find('chrome')?.name).toBe('Chrome for Testing');
      expect(finder.find('vivaldi')?.path).toBe(join(bin, 'vivaldi'));
      expect(finder.find('firefox')?.engine).toBe('gecko');
      expect(finder.find('brave')).toBeUndefined();
      expect(all.find((b) => b.name === 'Google Chrome')?.loadsUnpacked).toBe(false);
      expect(all.some((b) => b.path.includes('headless_shell'))).toBe(false);

      const custom = join(bin, 'my-chrome');
      exe(custom);
      expect(new SystemBrowserFinder({ PATH: '', TABCTL_CHROME: custom }, '/none').find('chrome')?.path).toBe(
        custom,
      );
      expect(new SystemBrowserFinder({ PATH: bin }, '/none').find('chrome')?.name).toBe('Google Chrome');
      expect(which('vivaldi', { PATH: bin })).toBe(join(bin, 'vivaldi'));

      // Firefox: TABCTL_FIREFOX, then the `pnpm setup:firefox` install, then PATH.
      const cached = join(firefoxCacheDir({}, home), 'firefox');
      exe(cached);
      expect(firefoxCacheDir({}, home)).toBe(join(home, '.cache/tabctl/firefox'));
      expect(firefoxCacheDir({ XDG_CACHE_HOME: '/xdg' }, home)).toBe('/xdg/tabctl/firefox');
      expect(new SystemBrowserFinder({ PATH: bin }, home).find('firefox')?.path).toBe(cached);
      const fx = join(bin, 'my-firefox');
      exe(fx);
      expect(new SystemBrowserFinder({ PATH: bin, [FIREFOX_ENV]: fx }, home).find('firefox')).toMatchObject({
        path: fx,
        engine: 'gecko',
        kind: 'firefox',
      });
      expect(which('nope', { PATH: bin })).toBeUndefined();
    },
  );

  it('recognises snap browsers (Ubuntu) and their wrapper scripts', () => {
    const bin = tmp('tabctl-snapbin-');
    expect(snapName('/snap/bin/chromium')).toBe('chromium');
    expect(snapName('/snap/bin/firefox.geckodriver')).toBe('firefox');
    // Ubuntu's /usr/bin/chromium-browser is a shell script that execs the snap.
    const wrapper = join(bin, 'chromium-browser');
    writeFileSync(wrapper, '#!/bin/sh\n# transitional package\nexec /snap/bin/chromium "$@"\n');
    chmodSync(wrapper, 0o755);
    expect(snapName(wrapper)).toBe('chromium');
    const plain = join(bin, 'vivaldi');
    writeFileSync(plain, '#!/bin/sh\nexec /opt/vivaldi/vivaldi "$@"\n');
    chmodSync(plain, 0o755);
    expect(snapName(plain)).toBeUndefined();
    expect(snapName(join(bin, 'missing'))).toBeUndefined();
    // Two ways to the same snap (both wrappers) are listed once.
    const second = join(bin, 'chromium');
    writeFileSync(second, '#!/bin/sh\nexec /snap/bin/chromium "$@"\n');
    chmodSync(second, 0o755);
    const finder = new SystemBrowserFinder({ PATH: bin }, '/none');
    expect(finder.find('chromium')).toMatchObject({ path: second, snap: 'chromium' });
    expect(finder.findAll().filter((b) => b.snap === 'chromium')).toHaveLength(1);
    expect(finder.find('vivaldi')?.snap).toBeUndefined();
  });
});

describe('FileLocations', () => {
  it('finds the extension build via TABCTL_EXTENSION_DIR or next to the CLI', () => {
    const root = tmp('tabctl-loc-');
    mkdirSync(join(root, 'chrome'));
    writeFileSync(join(root, 'chrome', 'manifest.json'), '{}');
    const loc = new FileLocations({ TABCTL_EXTENSION_DIR: root }, join(root, 'dist'));
    expect(loc.extensionDir('chrome')).toBe(join(root, 'chrome'));
    expect(() => loc.extensionDir('firefox')).toThrow(/not built/);
    expect(loc.daemonEntry()).toBeUndefined();
    const here = join(root, 'cli-dist');
    mkdirSync(join(here, 'extension', 'firefox'), { recursive: true });
    writeFileSync(join(here, 'extension', 'firefox', 'manifest.json'), '{}');
    writeFileSync(join(here, 'tabctld.mjs'), '');
    const packaged = new FileLocations({}, here);
    expect(packaged.extensionDir('firefox')).toBe(join(here, 'extension', 'firefox'));
    expect(packaged.daemonEntry()).toBe(join(here, 'tabctld.mjs'));
  });
});

describe('McpToolExecutor', () => {
  const fakeClient = (handler: (method: string, params: Record<string, unknown>) => unknown) =>
    ({
      call: async (method: string, params: Record<string, unknown>) => handler(method, params),
    }) as unknown as TabctlClient;

  it('validates/coerces arguments and returns JSON text', async () => {
    const calls: [string, unknown][] = [];
    const exec = new McpToolExecutor({
      client: async () =>
        fakeClient((m, p) => {
          calls.push([m, p]);
          return { id: 3 };
        }),
      call: { target: 'work' },
      outputDir: tmp('tabctl-mcp-'),
    });
    const res = await exec.execute('tab_info', { tab: '3' });
    expect(res).toEqual({ content: [{ type: 'text', text: '{"id":3}' }] });
    expect(calls).toEqual([['tab.info', { tab: 3 }]]);
    const bad = await exec.execute('tab_info', { tab: 'x' });
    expect(bad.isError).toBe(true);
    const unknown = await exec.execute('nope', {});
    expect(unknown.content[0]).toEqual({ type: 'text', text: 'E_UNKNOWN_METHOD: Unknown tool "nope"' });
  });

  it('only runs the commands tools/list advertises', async () => {
    let contacted = false;
    const exec = new McpToolExecutor({
      client: async () => {
        contacted = true;
        return fakeClient(() => ({}));
      },
      call: {},
      outputDir: tmp('tabctl-mcp-'),
    });
    for (const name of ['daemon_stop', 'events_subscribe', 'daemon.stop', 'events.subscribe']) {
      const res = await exec.execute(name, {});
      expect(res.isError, name).toBe(true);
      expect((res.content[0] as { text: string }).text).toMatch(/^E_UNKNOWN_METHOD: Unknown tool/);
    }
    expect(contacted).toBe(false);
  });

  it('passes the MCP request signal to the call, so a cancelled request stops waiting', async () => {
    let seen: AbortSignal | undefined;
    const exec = new McpToolExecutor({
      client: async () =>
        ({
          call: (_m: string, _p: unknown, options: { signal?: AbortSignal }) => {
            seen = options.signal;
            return new Promise((_resolve, reject) => {
              options.signal?.addEventListener('abort', () =>
                reject(new TabctlError('E_INTERNAL', 'Request aborted')),
              );
            });
          },
        }) as unknown as TabctlClient,
      call: { target: 'work' },
      outputDir: tmp('tabctl-mcp-'),
    });
    const controller = new AbortController();
    const pending = exec.execute('tab_info', {}, controller.signal);
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toBeDefined();
    controller.abort();
    const res = await pending;
    expect(res.isError).toBe(true);
    expect((res.content[0] as { text: string }).text).toContain('Request aborted');
  });

  it('reads pages in chunks: default maxChars and a note telling how to continue', async () => {
    const calls: Record<string, unknown>[] = [];
    const exec = new McpToolExecutor({
      client: async () =>
        fakeClient((_m, p) => {
          calls.push(p);
          return {
            markdown: 'chunk',
            title: 'T',
            length: 120_000,
            offset: 40_000,
            nextOffset: 40_005,
            truncated: true,
          };
        }),
      call: {},
      outputDir: tmp('tabctl-mcp-'),
    });
    const res = await exec.execute('page_markdown', { offset: 40_000 });
    expect(calls[0]).toMatchObject({ maxChars: 40_000, offset: 40_000 });
    expect(res.content[0]).toEqual({
      type: 'text',
      text: 'chunk\n[truncated: showing characters 40000-40005 of 120000; call again with offset=40005 for more]',
    });
    await exec.execute('page_text', { maxChars: 10 });
    expect(calls[1]).toMatchObject({ maxChars: 10 });
  });

  it('returns a truncated map outline without a second note', async () => {
    const text =
      '# A — https://a/\n[e1abc] link "x"\n… truncated at 1 elements (use --max, --within or --viewport-only)';
    const exec = new McpToolExecutor({
      client: async () => fakeClient(() => ({ text, count: 1, truncated: true })),
      call: {},
      outputDir: tmp('tabctl-mcp-'),
    });
    expect((await exec.execute('page_map', { max: 1 })).content).toEqual([{ type: 'text', text }]);
  });

  it('writes PDFs and HAR files to the output dir and returns text for text results', async () => {
    const outputDir = tmp('tabctl-mcp-');
    const exec = new McpToolExecutor({
      client: async () =>
        fakeClient((m) => {
          if (m === 'capture.pdf') return { data: Buffer.from('%PDF').toString('base64'), bytes: 4 };
          if (m === 'network.har') return { har: { log: {} }, entries: 0 };
          return { markdown: '# Title', truncated: true };
        }),
      call: {},
      outputDir,
    });
    const pdf = await exec.execute('capture_pdf', {});
    const { path, bytes } = JSON.parse((pdf.content[0] as { text: string }).text) as {
      path: string;
      bytes: number;
    };
    expect(path.startsWith(outputDir)).toBe(true);
    expect(bytes).toBe(4);
    expect(readFileSync(path, 'utf8')).toBe('%PDF');
    const har = await exec.execute('network_har', {});
    expect(JSON.parse((har.content[0] as { text: string }).text)).toMatchObject({ entries: 0 });
    const md = await exec.execute('page_markdown', {});
    expect(md.content).toEqual([{ type: 'text', text: '# Title\n[truncated]' }]);
  });

  it('turns daemon errors into MCP errors with hints', async () => {
    const exec = new McpToolExecutor({
      client: async () => {
        throw new TabctlError('E_NO_BROWSER', 'No browser connected');
      },
      call: {},
      outputDir: tmp('tabctl-mcp-'),
    });
    const res = await exec.execute('tab_list', {});
    expect(res.isError).toBe(true);
    expect((res.content[0] as { text: string }).text).toContain(
      'hint: No browser is connected. On a server: `tabctl launch --headless`',
    );
  });
});
