import { normalizeUrl, TabctlError } from '@tabctl/protocol';
import type { SettingsStore } from '../../shared/settings-store.js';
import type { BrowserApi, Tab } from '../browser/api.js';
import { defineHandlers, type HandlerContext, type HandlerModule } from '../dispatch/handler.js';
import type { ControlledGroup, GroupProvider } from '../groups/provider.js';
import type { TabGuard } from '../tabs/guard.js';
import { type TabInfo, toTabInfo } from '../tabs/info.js';
import { assertNavigable } from '../tabs/url-policy.js';

interface GroupCreateParams {
  title?: string;
  color?: string;
  windowId?: number;
  url?: string;
}

interface GroupUpdateParams {
  groupId?: number;
  title?: string;
  color?: string;
  collapsed?: boolean;
}

/** `group.*` commands. */
export class GroupHandlers implements HandlerModule {
  constructor(
    private readonly api: BrowserApi,
    private readonly groups: GroupProvider,
    private readonly guard: TabGuard,
    private readonly settings: SettingsStore,
  ) {}

  readonly handlers = defineHandlers({
    'group.create': async (p: GroupCreateParams, ctx: HandlerContext) => {
      const settings = this.settings.get();
      if (ctx.group !== undefined && p.title === undefined && this.guard.findNamed(ctx.group)) {
        throw new TabctlError('E_INVALID_PARAMS', `Agent group "${ctx.group}" already exists.`, {
          hint: `Use it (\`tabctl open <url> --group ${ctx.group}\`), or close it first.`,
        });
      }
      const url = p.url === undefined ? undefined : normalizeUrl(p.url);
      if (url !== undefined) assertNavigable(url);
      const { group, tabId } = await this.groups.create({
        title: p.title ?? (ctx.group === undefined ? settings.groupTitle : this.guard.namedTitle(ctx.group)),
        color: p.color ?? settings.groupColor,
        ...(p.windowId !== undefined ? { windowId: p.windowId } : {}),
        ...(url !== undefined ? { url } : {}),
      });
      return {
        groupId: group.groupId,
        tabId,
        title: group.title,
        color: group.color,
        windowId: group.windowId,
        native: group.native,
      };
    },

    'group.list': async (p: { all: boolean }) => {
      const tabs = await this.#tabsById();
      const result: { groups: unknown[]; uncontrolled?: unknown[] } = {
        groups: this.groups.list().map((g) => this.describe(g, tabs)),
      };
      if (p.all) result.uncontrolled = await this.groups.listUncontrolled();
      return result;
    },

    'group.adopt': async (p: { groupId: number }) =>
      this.describe(await this.groups.adopt(p.groupId), await this.#tabsById()),

    'group.adoptByTitle': async (p: { title: string }) =>
      this.describe(await this.groups.adoptByTitle(p.title), await this.#tabsById()),

    'group.release': async (p: { groupId?: number }, ctx: HandlerContext) => {
      const groupId = this.guard.group(p.groupId, ctx.group);
      await this.groups.release(groupId);
      return { released: groupId };
    },

    'group.close': async (p: { groupId?: number }, ctx: HandlerContext) => {
      const groupId = this.guard.group(p.groupId, ctx.group);
      const tabs = await this.groups.close(groupId);
      return { closed: groupId, tabs };
    },

    'group.update': async (p: GroupUpdateParams, ctx: HandlerContext) => {
      const groupId = this.guard.group(p.groupId, ctx.group);
      const patch: { title?: string; color?: string; collapsed?: boolean } = {};
      if (p.title !== undefined) patch.title = p.title;
      if (p.color !== undefined) patch.color = p.color;
      if (p.collapsed !== undefined) patch.collapsed = p.collapsed;
      const group = await this.groups.update(groupId, patch);
      return { groupId, title: group.title, color: group.color, collapsed: group.collapsed };
    },
  });

  /** Public shape of a controlled group with its tabs (in tab-strip order). */
  describe(group: ControlledGroup, tabs: ReadonlyMap<number, Tab>) {
    const members = group.tabIds
      .map((id) => tabs.get(id))
      .filter((tab): tab is Tab => tab !== undefined)
      .sort((a, b) => a.windowId - b.windowId || a.index - b.index);
    return {
      groupId: group.groupId,
      title: group.title,
      color: group.color,
      windowId: group.windowId,
      collapsed: group.collapsed,
      native: group.native,
      currentTabId: group.currentTabId ?? null,
      tabs: members.map((tab): TabInfo => toTabInfo(tab, this.groups)),
    };
  }

  async #tabsById(): Promise<Map<number, Tab>> {
    const tabs = await this.api.tabs.query({});
    const map = new Map<number, Tab>();
    for (const tab of tabs) if (tab.id !== undefined) map.set(tab.id, tab);
    return map;
  }
}
