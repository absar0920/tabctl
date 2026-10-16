import { TabctlError } from '@tabctl/protocol';
import type { BrowserApi, Tab } from '../browser/api.js';
import type { GroupProvider } from '../groups/provider.js';
import { extensionPageError, isExtensionUrl } from './url-policy.js';

/**
 * Enforces SPEC §3/§4: commands may only touch tabs inside controlled groups, and never a tab that shows
 * a browser extension page (see `url-policy.ts`). Resolves the implicit "current tab" for commands
 * called without `tab`.
 */
export interface TabGuard {
  /** Returns the controlled tab to act on (explicit `tab` or the current tab) and marks it current. */
  resolve(tab?: number): Promise<number>;
  /**
   * Throws E_TAB_NOT_CONTROLLED (or E_TAB_NOT_FOUND) unless the tab is controlled, and E_PERMISSION when
   * it shows (or is loading) an extension page.
   */
  assertControlled(tabId: number): Promise<void>;
  /** Explicit group id (must be controlled) or the most recently used group; throws E_NO_GROUP. */
  group(groupId?: number): number;
}

export class GroupTabGuard implements TabGuard {
  constructor(
    private readonly api: BrowserApi,
    private readonly groups: GroupProvider,
  ) {}

  async resolve(tab?: number): Promise<number> {
    const tabId = tab ?? (await this.#currentTab());
    await this.assertControlled(tabId);
    this.groups.touch(tabId);
    return tabId;
  }

  async assertControlled(tabId: number): Promise<void> {
    let tab: Tab;
    try {
      tab = await this.api.tabs.get(tabId);
    } catch {
      throw new TabctlError('E_TAB_NOT_FOUND', `No tab with id ${tabId}.`, {
        hint: 'List controlled tabs with `tabctl tab list`.',
      });
    }
    if (this.groups.groupOf(tabId) === undefined) {
      throw new TabctlError('E_TAB_NOT_CONTROLLED', `Tab ${tabId} is not in an agent tab group.`);
    }
    if (isExtensionUrl(tab.url) || isExtensionUrl(tab.pendingUrl)) throw extensionPageError(tabId);
  }

  group(groupId?: number): number {
    if (groupId !== undefined) {
      if (this.groups.get(groupId)) return groupId;
      throw new TabctlError('E_NO_GROUP', `Group ${groupId} is not an agent group.`, {
        hint: 'See `tabctl group list`, or adopt it with `tabctl group adopt <id>`.',
      });
    }
    const fallback = this.groups.defaultGroupId();
    if (fallback === undefined) throw new TabctlError('E_NO_GROUP', 'There is no agent tab group yet.');
    return fallback;
  }

  /** The current tab of the most recently used group, else that group's active tab, else its last tab. */
  async #currentTab(): Promise<number> {
    const groupId = this.group();
    const current = this.groups.currentTab(groupId);
    if (current !== undefined) return current;
    const group = this.groups.get(groupId);
    const members = group?.tabIds ?? [];
    if (!group || members.length === 0) {
      throw new TabctlError('E_NO_GROUP', `Agent group ${groupId} has no tabs.`, {
        hint: 'Open one with `tabctl open <url>`.',
      });
    }
    const active = await this.api.tabs.query({ active: true, windowId: group.windowId });
    const hit = active.find((t) => t.id !== undefined && members.includes(t.id));
    return hit?.id ?? (members[members.length - 1] as number);
  }
}
