import { namedGroupTitle, TabctlError } from '@tabctl/protocol';
import type { SettingsStore } from '../../shared/settings-store.js';
import type { BrowserApi, Tab } from '../browser/api.js';
import type { ControlledGroup, GroupProvider } from '../groups/provider.js';
import { extensionPageError, isExtensionUrl } from './url-policy.js';

/**
 * Enforces SPEC §3/§4: commands may only touch tabs inside controlled groups, and never a tab that shows
 * a browser extension page (see `url-policy.ts`). Resolves the implicit "current tab" for commands
 * called without `tab`.
 */
export interface TabGuard {
  /**
   * Returns the controlled tab to act on (explicit `tab` or the current tab) and marks it current. With
   * a group name (`--group`) the tab must be in that named group, and the current tab is its own.
   */
  resolve(tab?: number, groupName?: string): Promise<number>;
  /**
   * Throws E_TAB_NOT_CONTROLLED (or E_TAB_NOT_FOUND) unless the tab is controlled, and E_PERMISSION when
   * it shows (or is loading) an extension page.
   */
  assertControlled(tabId: number): Promise<void>;
  /**
   * Explicit group id (must be controlled), else the named group (`--group`), else the most recently
   * used group; throws E_NO_GROUP.
   */
  group(groupId?: number, groupName?: string): number;
  /** The controlled group titled for `name` (see {@link namedGroupTitle}), if there is one. */
  findNamed(name: string): ControlledGroup | undefined;
  /** Title a group created for `name` gets. */
  namedTitle(name: string): string;
}

export class GroupTabGuard implements TabGuard {
  constructor(
    private readonly api: BrowserApi,
    private readonly groups: GroupProvider,
    private readonly settings: SettingsStore,
  ) {}

  async resolve(tab?: number, groupName?: string): Promise<number> {
    const tabId = tab ?? (await this.#currentTab(groupName));
    await this.assertControlled(tabId);
    if (groupName !== undefined && this.groups.groupOf(tabId) !== this.group(undefined, groupName)) {
      throw new TabctlError('E_TAB_NOT_CONTROLLED', `Tab ${tabId} is not in agent group "${groupName}".`, {
        hint: `List this group's tabs with \`tabctl tab list --group ${groupName}\`.`,
      });
    }
    this.groups.touch(tabId);
    return tabId;
  }

  namedTitle(name: string): string {
    return namedGroupTitle(this.settings.get().groupTitle, name);
  }

  findNamed(name: string): ControlledGroup | undefined {
    const title = this.namedTitle(name);
    return this.groups.list().find((g) => g.title === title);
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

  group(groupId?: number, groupName?: string): number {
    if (groupId !== undefined) {
      if (this.groups.get(groupId)) return groupId;
      throw new TabctlError('E_NO_GROUP', `Group ${groupId} is not an agent group.`, {
        hint: 'See `tabctl group list`, or adopt it with `tabctl group adopt <id>`.',
      });
    }
    if (groupName !== undefined) {
      const named = this.findNamed(groupName);
      if (named) return named.groupId;
      throw new TabctlError('E_NO_GROUP', `There is no agent group named "${groupName}" yet.`, {
        hint: `Open a tab in it first: \`tabctl open <url> --group ${groupName}\`.`,
      });
    }
    const fallback = this.groups.defaultGroupId();
    if (fallback === undefined) throw new TabctlError('E_NO_GROUP', 'There is no agent tab group yet.');
    return fallback;
  }

  /** The current tab of the (named or most recently used) group, else its active tab, else its last tab. */
  async #currentTab(groupName?: string): Promise<number> {
    const groupId = this.group(undefined, groupName);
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
