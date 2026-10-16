import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { cliFor, fixtureUrl } from './harness/context.js';
import { type CreatedGroup, closeGroup, createGroup, listGroups, type TabInfo } from './harness/fixtures.js';

const ctx = inject('e2e');
const cli = cliFor(ctx);
const url = (path: string) => fixtureUrl(ctx, path);

let group: CreatedGroup;
beforeAll(async () => {
  group = await createGroup(cli, 'E2E Tabs', url('/page-a.html'));
});
afterAll(() => closeGroup(cli, group?.groupId));

const listTabs = async () =>
  (await cli.ok<{ tabs: TabInfo[] }>(['tab', 'list', '--group-id', String(group.groupId)])).tabs;

describe('tabs', () => {
  let opened: TabInfo;

  it('tab open loads the page inside the agent group and makes it current', async () => {
    opened = await cli.ok<TabInfo>(['tab', 'open', url('/page-b.html'), '--group-id', String(group.groupId)]);
    expect(opened).toMatchObject({
      url: url('/page-b.html'),
      title: 'Page B',
      status: 'complete',
      groupId: group.groupId,
      current: true,
      active: false,
    });
    const tabs = await listTabs();
    expect(tabs.map((t) => t.id).sort()).toEqual([group.tabId, opened.id].sort());
    expect(tabs.find((t) => t.current)?.id).toBe(opened.id);
  });

  it('commands without --tab target the current tab; tab select changes it', async () => {
    expect(await cli.ok(['tab', 'info'])).toMatchObject({ id: opened.id, title: 'Page B' });
    const selected = await cli.ok<TabInfo>(['tab', 'select', String(group.tabId)]);
    expect(selected).toMatchObject({ id: group.tabId, current: true });
    expect(await cli.ok(['tab', 'info'])).toMatchObject({ id: group.tabId, title: 'Page A' });
    const tabs = await listTabs();
    expect(tabs.filter((t) => t.current).map((t) => t.id)).toEqual([group.tabId]);
  });

  it('tab open --wait none returns before load; tab wait waits for it', async () => {
    const tab = await cli.ok<TabInfo>([
      'open',
      url('/slow?ms=1200'),
      '--wait',
      'none',
      '--group-id',
      String(group.groupId),
    ]);
    expect(tab.status).not.toBe('complete');
    const waited = await cli.ok<{ status: string; title: string; waitedMs: number }>([
      'tab',
      'wait',
      '--tab',
      String(tab.id),
      '--state',
      'load',
    ]);
    expect(waited).toMatchObject({ status: 'complete', title: 'Slow 1200' });
    expect(waited.waitedMs).toBeGreaterThan(0);
    await cli.ok(['tab', 'close', String(tab.id)]);
  });

  it('tab wait --url and its timeout', async () => {
    const tab = String(opened.id);
    expect(await cli.ok(['tab', 'wait', '--tab', tab, '--url', '*/page-b.html'])).toMatchObject({
      url: url('/page-b.html'),
    });
    const timeout = await cli.fail([
      'tab',
      'wait',
      '--tab',
      tab,
      '--url',
      '/never-\\d+/',
      '--timeout-ms',
      '400',
    ]);
    expect(timeout).toMatchObject({ code: 'E_TIMEOUT', exitCode: 7 });
  });

  it('navigate, back, forward and reload', async () => {
    const tab = String(opened.id);
    expect(await cli.ok(['goto', url('/page-a.html'), '--tab', tab])).toMatchObject({
      tabId: opened.id,
      url: url('/page-a.html'),
      title: 'Page A',
      status: 'complete',
      navigated: true,
      httpStatus: 200,
    });
    expect(await cli.ok(['tab', 'back', '--tab', tab])).toMatchObject({
      url: url('/page-b.html'),
      title: 'Page B',
      navigated: true,
    });
    expect(await cli.ok(['tab', 'forward', '--tab', tab])).toMatchObject({
      url: url('/page-a.html'),
      title: 'Page A',
      navigated: true,
    });
    // No forward entry now: a no-op says so.
    expect(await cli.ok(['tab', 'forward', '--tab', tab])).toMatchObject({
      url: url('/page-a.html'),
      navigated: false,
    });
    // An HTTP error page loads like any page; httpStatus tells.
    expect(await cli.ok(['goto', url('/no-such-page.html'), '--tab', tab])).toMatchObject({
      url: url('/no-such-page.html'),
      navigated: true,
      httpStatus: 404,
    });

    await cli.ok(['goto', url('/page-b.html'), '--tab', tab]);
    const before = await cli.ok<{ value: string }>([
      'eval',
      "document.getElementById('loaded-at').textContent",
      '--tab',
      tab,
    ]);
    await new Promise((r) => setTimeout(r, 5));
    expect(await cli.ok(['reload', '--tab', tab])).toMatchObject({
      url: url('/page-b.html'),
      title: 'Page B',
    });
    const after = await cli.ok<{ value: string }>([
      'eval',
      "document.getElementById('loaded-at').textContent",
      '--tab',
      tab,
    ]);
    expect(after.value).toMatch(/^loaded \d+$/);
    expect(after.value).not.toBe(before.value);
    expect(await cli.ok(['tab', 'reload', '--hard', '--tab', tab])).toMatchObject({ title: 'Page B' });
  });

  it('navigate --wait networkidle in a background tab', async () => {
    const tab = String(opened.id);
    const started = Date.now();
    expect(await cli.ok(['goto', url('/page-a.html'), '--wait', 'networkidle', '--tab', tab])).toMatchObject({
      url: url('/page-a.html'),
      status: 'complete',
      navigated: true,
    });
    // Quiet is measured from the load on: at least the 500 ms idle window, far from the page's throttled timers.
    expect(Date.now() - started).toBeGreaterThanOrEqual(500);
    expect(await cli.ok(['tab', 'wait', '--state', 'networkidle', '--tab', tab])).toMatchObject({
      status: 'complete',
    });
  });

  it('navigate follows redirects and normalizes bare localhost URLs', async () => {
    const tab = String(opened.id);
    expect(await cli.ok(['goto', url('/redirect?to=/page-a.html'), '--tab', tab])).toMatchObject({
      url: url('/page-a.html'),
    });
    const port = new URL(ctx.fixtureOrigin).port;
    expect(await cli.ok(['goto', `localhost:${port}/page-b.html`, '--tab', tab])).toMatchObject({
      url: `http://localhost:${port}/page-b.html`,
      title: 'Page B',
    });
  });

  it('navigation errors fail with E_NAVIGATION', async () => {
    // Port 9 (discard) on loopback refuses connections.
    const error = await cli.fail(['goto', 'http://127.0.0.1:9/', '--tab', String(opened.id)]);
    expect(error).toMatchObject({ code: 'E_NAVIGATION', exitCode: 8 });
    await cli.ok(['goto', url('/page-b.html'), '--tab', String(opened.id)]);
  });

  it('tab info reports browser-level details', async () => {
    expect(await cli.ok(['tab', 'info', String(opened.id)])).toMatchObject({
      id: opened.id,
      url: url('/page-b.html'),
      groupId: group.groupId,
      windowId: opened.windowId,
      pinned: false,
      muted: false,
    });
  });

  it('tab duplicate keeps the copy in the group and makes it current', async () => {
    const copy = await cli.ok<TabInfo>(['tab', 'duplicate', '--tab', String(opened.id)]);
    expect(copy.id).not.toBe(opened.id);
    expect(copy).toMatchObject({ groupId: group.groupId, current: true });
    const loaded = await cli.ok<TabInfo>(['tab', 'wait', '--tab', String(copy.id)]);
    expect(loaded.url).toBe(url('/page-b.html'));
    expect((await listTabs()).map((t) => t.id)).toContain(copy.id);
    expect(await cli.ok(['tab', 'close', String(copy.id)])).toEqual({ closed: copy.id });
  });

  it('tab activate, mute and zoom', async () => {
    const tab = String(opened.id);
    expect(await cli.ok(['tab', 'activate', tab])).toMatchObject({
      id: opened.id,
      active: true,
      current: true,
    });
    expect(await cli.ok(['tab', 'mute', '--tab', tab])).toMatchObject({ muted: true });
    expect(await cli.ok(['tab', 'mute', '--muted', 'false', '--tab', tab])).toMatchObject({ muted: false });
    expect(await cli.ok(['tab', 'zoom', '1.5', '--tab', tab])).toEqual({ factor: 1.5 });
    expect(await cli.ok(['tab', 'zoom', '1', '--tab', tab])).toEqual({ factor: 1 });
  });

  it('tab close closes the tab and the current tab moves on', async () => {
    expect(await cli.ok(['tab', 'close', String(opened.id)])).toEqual({ closed: opened.id });
    const tabs = await listTabs();
    expect(tabs.map((t) => t.id)).toEqual([group.tabId]);
    expect(await cli.fail(['tab', 'info', String(opened.id)])).toMatchObject({ code: 'E_TAB_NOT_FOUND' });
    const groups = await listGroups(cli);
    expect(groups.find((g) => g.groupId === group.groupId)?.currentTabId).toBe(group.tabId);
  });

  it('rejects invalid params before reaching the browser', async () => {
    expect(await cli.fail(['tab', 'zoom', '99'])).toMatchObject({ code: 'E_INVALID_PARAMS', exitCode: 2 });
    expect(await cli.fail(['tab', 'open', '--wait', 'sometimes'])).toMatchObject({
      code: 'E_INVALID_PARAMS',
    });
  });

  it('refuses extension pages and browser-internal URLs (no escape from the agent group)', async () => {
    const id = await extensionId();
    const own = `chrome-extension://${id}/options/options.html`;
    const before = await cli.ok<TabInfo>(['tab', 'info']);
    for (const target of [own, 'chrome://settings', 'file:///etc/passwd']) {
      expect(await cli.fail(['goto', target]), target).toMatchObject({ code: 'E_PERMISSION', exitCode: 11 });
      expect(
        await cli.fail(['tab', 'open', target, '--group-id', String(group.groupId)]),
        target,
      ).toMatchObject({
        code: 'E_PERMISSION',
      });
    }
    expect((await cli.ok<TabInfo>(['tab', 'info'])).url).toBe(before.url);
    expect((await listTabs()).some((t) => t.url.startsWith('chrome-extension:'))).toBe(false);
  });
});

/** The id Chrome gave the unpacked extension copy of the shared browser (from its profile). */
async function extensionId(): Promise<string> {
  const dir = join(ctx.root, 'browser-main');
  const extensionDir = join(dir, 'extension');
  for (const file of ['Secure Preferences', 'Preferences']) {
    try {
      const prefs = JSON.parse(await readFile(join(dir, 'profile', 'Default', file), 'utf8')) as {
        extensions?: { settings?: Record<string, { path?: string }> };
      };
      for (const [id, entry] of Object.entries(prefs.extensions?.settings ?? {}))
        if (entry.path === extensionDir) return id;
    } catch {
      // not written yet: compute it below
    }
  }
  // Unpacked extension ids are the first 128 bits of sha256(path), hex digits mapped to a-p.
  const hex = createHash('sha256').update(extensionDir).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + Number.parseInt(c, 16))).join('');
}
