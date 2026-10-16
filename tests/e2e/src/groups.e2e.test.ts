import { afterAll, describe, expect, inject, it } from 'vitest';
import { cliFor, fixtureUrl } from './harness/context.js';
import {
  type CreatedGroup,
  closeGroup,
  type GroupInfo,
  listGroups,
  type TabInfo,
} from './harness/fixtures.js';

const ctx = inject('e2e');
const cli = cliFor(ctx);
const url = (path: string) => fixtureUrl(ctx, path);
const cleanup: number[] = [];

afterAll(async () => {
  for (const id of cleanup) await closeGroup(cli, id);
});

describe('agent tab groups', () => {
  let group: CreatedGroup;

  it('group create opens a tab in a new native group', async () => {
    group = await cli.ok<CreatedGroup & { title: string; color: string; native: boolean }>([
      'group',
      'create',
      'E2E Groups',
      '--color',
      'blue',
      '--url',
      url('/page-a.html'),
    ]);
    cleanup.push(group.groupId);
    expect(group).toMatchObject({ title: 'E2E Groups', color: 'blue', native: true });
    expect(group.tabId).toBeGreaterThan(0);
    const tab = await cli.ok<TabInfo>(['tab', 'wait', '--tab', String(group.tabId)]);
    expect(tab.url).toBe(url('/page-a.html'));
  });

  it('group list shows the group with its tabs and current tab', async () => {
    const found = (await listGroups(cli)).find((g) => g.groupId === group.groupId);
    expect(found).toMatchObject({
      title: 'E2E Groups',
      color: 'blue',
      native: true,
      currentTabId: group.tabId,
    });
    expect(found?.tabs.map((t) => t.id)).toEqual([group.tabId]);
    expect(found?.tabs[0]).toMatchObject({ groupId: group.groupId, current: true, url: url('/page-a.html') });
  });

  it('group update renames, recolors and collapses', async () => {
    const updated = await cli.ok([
      'group',
      'update',
      '--group-id',
      String(group.groupId),
      '--title',
      'E2E Renamed',
      '--color',
      'green',
      '--collapsed',
    ]);
    expect(updated).toMatchObject({
      groupId: group.groupId,
      title: 'E2E Renamed',
      color: 'green',
      collapsed: true,
    });
    await cli.ok(['group', 'update', '--group-id', String(group.groupId), '--collapsed', 'false']);
    const found = (await listGroups(cli)).find((g) => g.groupId === group.groupId);
    expect(found).toMatchObject({ title: 'E2E Renamed', color: 'green', collapsed: false });
  });

  it('released groups and their tabs are no longer controllable', async () => {
    expect(await cli.ok(['group', 'release', '--group-id', String(group.groupId)])).toEqual({
      released: group.groupId,
    });
    expect((await listGroups(cli)).some((g) => g.groupId === group.groupId)).toBe(false);
    const tabs = (await cli.ok<{ tabs: TabInfo[] }>(['tab', 'list'])).tabs;
    expect(tabs.some((t) => t.id === group.tabId)).toBe(false);

    // The tab still exists in the browser, but every command against it is refused.
    for (const args of [
      ['tab', 'info', String(group.tabId)],
      ['tab', 'navigate', url('/page-b.html'), '--tab', String(group.tabId)],
      ['page', 'text', '--tab', String(group.tabId)],
      ['js', 'eval', 'document.title', '--tab', String(group.tabId)],
      ['tab', 'close', String(group.tabId)],
    ]) {
      const error = await cli.fail(args);
      expect(error, args.join(' ')).toMatchObject({ code: 'E_TAB_NOT_CONTROLLED', exitCode: 5 });
      expect(error.hint).toBeTruthy();
    }
  });

  it('group list --all offers released groups for adoption', async () => {
    const all = await cli.ok<{ groups: GroupInfo[]; uncontrolled: { groupId: number; title: string }[] }>([
      'groups',
      '--all',
    ]);
    expect(all.uncontrolled).toContainEqual(
      expect.objectContaining({ groupId: group.groupId, title: 'E2E Renamed' }),
    );
  });

  it('group adopt takes control back, by id and by title', async () => {
    const adopted = await cli.ok<{ groupId: number; tabs: TabInfo[] }>([
      'group',
      'adopt',
      String(group.groupId),
    ]);
    expect(adopted.groupId).toBe(group.groupId);
    expect(adopted.tabs.map((t) => t.id)).toEqual([group.tabId]);
    expect(await cli.ok(['tab', 'info', String(group.tabId)])).toMatchObject({ id: group.tabId });

    await cli.ok(['group', 'release', '--group-id', String(group.groupId)]);
    const byTitle = await cli.ok<{ groupId: number }>(['group', 'adopt-by-title', 'e2e renamed']);
    expect(byTitle.groupId).toBe(group.groupId);

    const missing = await cli.fail(['group', 'adopt-by-title', 'no such group title']);
    expect(missing).toMatchObject({ code: 'E_NO_GROUP', exitCode: 5 });
  });

  it('refuses unknown tabs and groups', async () => {
    expect(await cli.fail(['tab', 'info', '987654321'])).toMatchObject({
      code: 'E_TAB_NOT_FOUND',
      exitCode: 5,
    });
    expect(await cli.fail(['group', 'close', '--group-id', '987654321'])).toMatchObject({
      code: 'E_NO_GROUP',
    });
  });

  it('group close closes every tab of the group', async () => {
    await cli.ok(['tab', 'open', url('/page-b.html'), '--group-id', String(group.groupId)]);
    const closed = await cli.ok(['group', 'close', '--group-id', String(group.groupId)]);
    expect(closed).toEqual({ closed: group.groupId, tabs: 2 });
    expect((await listGroups(cli)).some((g) => g.groupId === group.groupId)).toBe(false);
    expect(await cli.fail(['tab', 'info', String(group.tabId)])).toMatchObject({ code: 'E_TAB_NOT_FOUND' });
  });
});
