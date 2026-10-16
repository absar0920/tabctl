import type { Tab } from '../browser/api.js';
import type { GroupProvider } from '../groups/provider.js';

/** Tab description returned by tab.* commands (registry `TAB_INFO`). */
export interface TabInfo {
  id: number;
  title: string;
  url: string;
  active: boolean;
  status: string;
  groupId: number | null;
  windowId: number;
  pinned: boolean;
  muted: boolean;
  current: boolean;
}

export function toTabInfo(tab: Tab, groups: GroupProvider): TabInfo {
  const id = tab.id ?? -1;
  const groupId = groups.groupOf(id);
  return {
    id,
    title: tab.title ?? '',
    url: tab.pendingUrl || tab.url || '',
    active: tab.active,
    status: tab.status ?? 'complete',
    groupId: groupId ?? null,
    windowId: tab.windowId,
    pinned: tab.pinned,
    muted: tab.mutedInfo?.muted ?? false,
    current: groupId !== undefined && groups.currentTab(groupId) === id,
  };
}
