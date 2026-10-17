import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { InstanceInfo } from '@tabctl/protocol';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { type BrowserHandle, launchChrome } from './harness/browser.js';
import { CdpBrowser, type CdpPage, devToolsPort, unpackedExtensionId } from './harness/cdp.js';
import { cliFor, fixtureUrl } from './harness/context.js';
import { startDaemon } from './harness/daemon.js';
import type { GroupInfo } from './harness/fixtures.js';
import { ProcessManager } from './harness/processes.js';

/**
 * The extension's own UI in a real browser: the popup and options pages are loaded as tabs over CDP
 * (the agent may never open extension pages) and their buttons are clicked like a user would; the
 * effects are checked through the CLI.
 */
const ctx = inject('e2e');
const cli = cliFor(ctx);
const processes = new ProcessManager();
const LABEL = 'ui-browser';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let browser: BrowserHandle;
let cdp: CdpBrowser;
let base: string;
let label = LABEL;

const groups = async () => (await cli.ok<{ groups: GroupInfo[] }>(['group', 'list', '-b', label])).groups;

async function until<T>(read: () => Promise<T>, test: (value: T) => boolean, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (test(value) || Date.now() > deadline) return value;
    await sleep(100);
  }
}

/** Opens one of the extension's pages in a tab and waits until it shows the connection state. */
async function openPage(path: string): Promise<CdpPage> {
  const page = await cdp.open(`${base}/${path}`);
  await page.waitFor(`document.getElementById('state')?.textContent?.startsWith('Connected')`);
  return page;
}

const click = (page: CdpPage, id: string) =>
  page.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);

beforeAll(async () => {
  browser = await launchChrome(processes, cli, {
    dir: join(ctx.root, 'browser-ui'),
    daemonPort: ctx.daemonPort,
    token: ctx.token,
    label: LABEL,
    extraArgs: ['--remote-debugging-port=0'],
  });
  cdp = await CdpBrowser.connect(await devToolsPort(browser.profile));
  base = `chrome-extension://${unpackedExtensionId(browser.extension)}`;
});

afterAll(async () => {
  cdp?.close();
  await processes.killAll();
  // Later files run against the shared browser alone (no --browser).
  await until(
    async () => (await cli.ok<{ instances: InstanceInfo[] }>(['browsers'])).instances.length,
    (n) => n === 1,
  );
});

describe('extension popup', () => {
  let popup: CdpPage;

  it('shows the instance and that the daemon is connected', async () => {
    popup = await openPage('popup/popup.html');
    const text = await popup.evaluate<string>('document.body.innerText');
    expect(text).toContain(LABEL);
    expect(text).toMatch(/Connected\s+ws:\/\/127\.0\.0\.1:\d+\/ext · daemon \d/);
    expect(text).toContain('No agent groups yet.');
  });

  it('"New group + tab" creates an agent group the CLI controls', async () => {
    await click(popup, 'create-new');
    const list = await until(groups, (g) => g.length === 1);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: '🤖 Agent', native: true });
    expect(list[0]?.tabs).toHaveLength(1);
    // The popup lists it too (it refreshes every second).
    await popup.waitFor(`document.getElementById('groups').innerText.includes('🤖 Agent — 1 tab')`);
    // The agent can work in it right away.
    const opened = await cli.ok<{ groupId: number; url: string }>([
      'open',
      fixtureUrl(ctx, '/page-a.html'),
      '-b',
      label,
    ]);
    expect(opened.groupId).toBe(list[0]?.groupId);
  });

  it('the pause switch rejects agent commands, stops running ones, and resumes', async () => {
    // A command in flight (waiting for an element that never appears) is stopped by the pause.
    const waiting = cli.run(['wait', 'selector', '#never-there', '--timeout-ms', '20000', '-b', label]);
    await sleep(500);
    const pausedAt = Date.now();
    await click(popup, 'pause');
    await popup.waitFor(`!document.getElementById('paused').classList.contains('hidden')`);
    expect(await popup.evaluate<string>(`document.getElementById('pause').textContent`)).toBe(
      'Resume agent control',
    );
    const stopped = await waiting;
    expect(stopped.envelope).toMatchObject({ ok: false, error: { code: 'E_PERMISSION' } });
    expect(Date.now() - pausedAt).toBeLessThan(5_000);

    for (const args of [['tab', 'list'], ['map'], ['open', fixtureUrl(ctx, '/page-b.html')]]) {
      expect(await cli.fail([...args, '-b', label]), args.join(' ')).toMatchObject({
        code: 'E_PERMISSION',
        exitCode: 11,
        hint: expect.stringContaining('Resume'),
      });
    }

    await click(popup, 'pause');
    await popup.waitFor(`document.getElementById('paused').classList.contains('hidden')`);
    const tabs = await cli.ok<{ tabs: unknown[] }>(['tab', 'list', '-b', label]);
    expect(tabs.tabs.length).toBeGreaterThan(0);
  });

  it('"Release group" hands the group back to the user (its tabs stay open)', async () => {
    const before = await groups();
    const tabIds = before.flatMap((g) => g.tabs.map((t) => t.id));
    await click(popup, 'release');
    expect(await until(groups, (g) => g.length === 0)).toHaveLength(0);
    // Released tabs are out of reach for the agent but still open in the browser.
    const targets = await cdp.send<{ targetInfos: { type: string; url: string }[] }>('Target.getTargets');
    expect(targets.targetInfos.some((t) => t.url === fixtureUrl(ctx, '/page-a.html'))).toBe(true);
    expect(await cli.fail(['tab', 'info', '--tab', String(tabIds[0]), '-b', label])).toMatchObject({
      code: 'E_TAB_NOT_CONTROLLED',
    });
    await popup.close();
  });
});

describe('extension options page', () => {
  it('saves label, group title and color; the connection and new groups pick them up', async () => {
    const options = await openPage('options/options.html');
    const shown = await options.evaluate<string>('document.body.innerText');
    expect(shown).toContain(browser.instance.instanceId);
    expect(shown).toMatch(/Tab groups\s+native/);
    expect(await options.evaluate<string>(`document.getElementById('label').value`)).toBe(LABEL);

    await options.evaluate(`(() => {
      document.getElementById('label').value = 'ui-renamed';
      document.getElementById('groupTitle').value = 'Bot work';
      document.getElementById('groupColor').value = 'cyan';
      document.getElementById('form').requestSubmit();
    })()`);
    await options.waitFor(`document.getElementById('saved').textContent === 'Saved.'`);

    // A new label means a new handshake: the instance shows up under it.
    const renamed = await until(
      async () => (await cli.ok<{ instances: InstanceInfo[] }>(['browsers'])).instances,
      (list) => list.some((i) => i.label === 'ui-renamed'),
    );
    const instance = renamed.find((i) => i.label === 'ui-renamed');
    expect(instance?.instanceId).toBe(browser.instance.instanceId);
    label = 'ui-renamed';

    const created = await cli.ok<{ groupId: number; title: string; color: string }>([
      'group',
      'create',
      '-b',
      label,
    ]);
    expect(created).toMatchObject({ title: 'Bot work', color: 'cyan' });

    // A daemon URL that is not ws(s):// is refused by the form.
    const valid = await options.evaluate<boolean>(`(() => {
      const input = document.getElementById('daemonUrl');
      input.value = 'http://127.0.0.1:1/ext';
      input.dispatchEvent(new Event('input'));
      return input.checkValidity();
    })()`);
    expect(valid).toBe(false);
    await options.close();
  });

  it('without a pairing token, popup and options say the daemon is unverified', async () => {
    // A second daemon that lets extensions connect without pairing (loopback only).
    const configDir = join(ctx.root, 'daemon-unpaired');
    await mkdir(configDir, { recursive: true, mode: 0o700 });
    await writeFile(join(configDir, 'config.json'), JSON.stringify({ requireExtensionToken: false }));
    const unpaired = await startDaemon(processes, configDir);

    const options = await openPage('options/options.html');
    // The paired connection to the main daemon is verified.
    expect(await options.evaluate<string>(`document.getElementById('detail').textContent`)).not.toContain(
      'unverified',
    );
    await options.evaluate(`(() => {
      document.getElementById('daemonUrl').value = ${JSON.stringify(`${unpaired.url}/ext`)};
      document.getElementById('token').value = '';
      document.getElementById('form').requestSubmit();
    })()`);
    await options.waitFor(
      `document.getElementById('state').textContent.startsWith('Connected') && document.getElementById('detail').textContent.includes(${JSON.stringify(unpaired.url)})`,
    );
    expect(await options.evaluate<string>(`document.getElementById('detail').textContent`)).toContain(
      'unverified daemon: no pairing token',
    );
    const popup = await openPage('popup/popup.html');
    expect(await popup.evaluate<string>('document.body.innerText')).toMatch(
      /Connected\s+ws:\/\/127\.0\.0\.1:\d+\/ext · daemon \d\S* · unverified daemon: no pairing token/,
    );
    await popup.close();
    await options.close();
  });
});
