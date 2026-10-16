import type { Cli } from './cli.js';

export interface TabInfo {
  id: number;
  title: string;
  url: string;
  active: boolean;
  status: string;
  groupId: number;
  windowId: number;
  pinned: boolean;
  muted: boolean;
  current: boolean;
}

export interface GroupInfo {
  groupId: number;
  title: string;
  color: string;
  windowId: number;
  collapsed: boolean;
  native: boolean;
  currentTabId?: number;
  tabs: TabInfo[];
}

export interface CreatedGroup {
  groupId: number;
  tabId: number;
}

/** Creates a fresh agent group whose first tab shows `url`; every test file works in its own group. */
export async function createGroup(cli: Cli, title: string, url: string): Promise<CreatedGroup> {
  const created = await cli.ok<CreatedGroup>(['group', 'create', title, '--url', url]);
  await cli.ok(['tab', 'wait', '--tab', String(created.tabId), '--state', 'load']);
  return created;
}

/** Closes a group if it still exists (teardown helper; ignores "already gone"). */
export async function closeGroup(cli: Cli, groupId: number | undefined): Promise<void> {
  if (groupId === undefined) return;
  await cli.run(['group', 'close', '--group-id', String(groupId)]);
}

export async function listGroups(cli: Cli): Promise<GroupInfo[]> {
  return (await cli.ok<{ groups: GroupInfo[] }>(['group', 'list'])).groups;
}
