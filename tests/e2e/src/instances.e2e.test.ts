import { join } from 'node:path';
import type { InstanceInfo } from '@tabctl/protocol';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { type BrowserHandle, launchChrome } from './harness/browser.js';
import { cliFor, fixtureUrl } from './harness/context.js';
import type { CreatedGroup, TabInfo } from './harness/fixtures.js';
import { isAlive, ProcessManager } from './harness/processes.js';

const ctx = inject('e2e');
const cli = cliFor(ctx);
const processes = new ProcessManager();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let alpha: BrowserHandle;
let beta: { pid: number; instance: InstanceInfo; extension: string };
const groups: { browser: string; groupId: number }[] = [];

const instances = async () =>
  (await cli.ok<{ instances: (InstanceInfo & { default: boolean })[] }>(['browsers'])).instances;

async function waitForInstances(count: number): Promise<void> {
  for (let i = 0; i < 100 && (await instances()).length !== count; i++) await sleep(100);
  expect(await instances()).toHaveLength(count);
}

beforeAll(async () => {
  // One extra browser through the harness, one through the real `tabctl launch` command.
  alpha = await launchChrome(processes, cli, {
    dir: join(ctx.root, 'browser-alpha'),
    daemonPort: ctx.daemonPort,
    token: ctx.token,
    label: 'alpha',
  });
  const launched = await cli.ok<{
    pid: number;
    instance: InstanceInfo;
    extension: string;
    headless: boolean;
  }>([
    'launch',
    '--headless',
    '--label',
    'beta',
    '--profile',
    join(ctx.root, 'browser-beta'),
    '--timeout',
    '45s',
  ]);
  processes.adopt(launched.pid);
  beta = launched;
  expect(launched.headless).toBe(true);
});

afterAll(async () => {
  for (const g of groups) await cli.run(['group', 'close', '--group-id', String(g.groupId), '-b', g.browser]);
  await cli.run(['browser', 'use', 'auto']);
  await processes.killAll();
  await waitForInstances(1);
});

describe('multiple browser instances', () => {
  it('lists every connected instance with its label', async () => {
    const list = await instances();
    expect(list.map((i) => i.label).sort()).toEqual(['alpha', 'beta', ctx.label].sort());
    expect(new Set(list.map((i) => i.instanceId)).size).toBe(3);
    expect(beta.instance.label).toBe('beta');
    // `tabctl launch` copied the extension and wrote the bootstrap file next to the profile.
    expect(beta.extension).toBe(join(ctx.root, 'browser-beta', 'tabctl-extension-chrome'));
  });

  it('commands without --browser are ambiguous when several instances are connected', async () => {
    const error = await cli.fail(['tab', 'list']);
    expect(error).toMatchObject({ code: 'E_AMBIGUOUS_BROWSER', exitCode: 4 });
    expect(error.hint).toBeTruthy();
    const candidates = (error.data as { candidates: { label: string }[] }).candidates;
    expect(candidates.map((c) => c.label).sort()).toEqual(['alpha', 'beta', ctx.label].sort());
  });

  it('a browser name matching several instances is ambiguous; unknown selectors fail', async () => {
    const name = alpha.instance.browser.name;
    expect(await cli.fail(['tab', 'list', '-b', name])).toMatchObject({ code: 'E_AMBIGUOUS_BROWSER' });
    expect(await cli.fail(['tab', 'list', '-b', 'no-such-browser'])).toMatchObject({
      code: 'E_NO_BROWSER',
      exitCode: 4,
    });
  });

  it('routes by label, by instance id and by id prefix to the right browser', async () => {
    const a = await cli.ok<CreatedGroup>([
      'group',
      'create',
      'Alpha',
      '--url',
      fixtureUrl(ctx, '/page-a.html'),
      '-b',
      'alpha',
    ]);
    groups.push({ browser: 'alpha', groupId: a.groupId });
    const b = await cli.ok<CreatedGroup>([
      'group',
      'create',
      'Beta',
      '--url',
      fixtureUrl(ctx, '/page-b.html'),
      '-b',
      'BETA',
    ]);
    groups.push({ browser: 'beta', groupId: b.groupId });

    const tabsOf = async (selector: string) =>
      (await cli.ok<{ tabs: TabInfo[] }>(['tab', 'list', '--browser', selector])).tabs.map((t) => t.id);
    expect(await tabsOf('alpha')).toEqual([a.tabId]);
    expect(await tabsOf('beta')).toEqual([b.tabId]);
    expect(await tabsOf(alpha.instance.instanceId)).toEqual([a.tabId]);
    expect(await tabsOf(beta.instance.instanceId.slice(0, 8))).toEqual([b.tabId]);

    // Tabs of one browser are unknown to the other.
    expect(await cli.fail(['tab', 'info', String(a.tabId), '-b', 'beta'])).toMatchObject({
      code: expect.stringMatching(/^E_TAB_NOT_(FOUND|CONTROLLED)$/),
    });
    expect(await cli.ok(['eval', 'document.title', '-b', 'alpha', '--tab', String(a.tabId)])).toMatchObject({
      value: 'Page A',
    });
    // TABCTL_BROWSER selects too.
    expect(await cli.ok(['tab', 'info', String(b.tabId)], { env: { TABCTL_BROWSER: 'beta' } })).toMatchObject(
      {
        title: 'Page B',
      },
    );
  });

  it('browser use pins a default instance; auto clears it', async () => {
    const pinned = await cli.ok<{ default: string; instance: InstanceInfo }>(['browser', 'use', 'alpha']);
    expect(pinned).toMatchObject({ default: 'alpha', instance: { instanceId: alpha.instance.instanceId } });
    expect(await cli.ok(['status'])).toMatchObject({ defaultInstance: 'alpha' });
    const list = await instances();
    expect(list.find((i) => i.label === 'alpha')?.default).toBe(true);
    const tabs = (await cli.ok<{ tabs: TabInfo[] }>(['tab', 'list'])).tabs;
    expect(tabs.map((t) => t.groupId)).toEqual([groups[0]?.groupId]);
    // An explicit --browser still wins over the pin.
    expect(
      (await cli.ok<{ tabs: TabInfo[] }>(['tab', 'list', '-b', 'beta'])).tabs.map((t) => t.groupId),
    ).toEqual([groups[1]?.groupId]);
    expect(await cli.ok(['browser', 'use', 'auto'])).toMatchObject({ default: null });
    expect(await cli.fail(['tab', 'list'])).toMatchObject({ code: 'E_AMBIGUOUS_BROWSER' });
    expect(await cli.fail(['browser', 'use', 'no-such-browser'])).toMatchObject({ code: 'E_NO_BROWSER' });
  });

  it('an instance that goes away is dropped and its selector fails', async () => {
    await processes.kill(beta.pid);
    expect(isAlive(beta.pid)).toBe(false);
    await waitForInstances(2);
    groups.pop();
    expect(await cli.fail(['tab', 'list', '-b', 'beta'])).toMatchObject({ code: 'E_NO_BROWSER' });
    expect((await cli.ok<{ tabs: TabInfo[] }>(['tab', 'list', '-b', 'alpha'])).tabs).toHaveLength(1);
  });
});
