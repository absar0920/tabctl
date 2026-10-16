import { TabctlError } from '@tabctl/protocol';
import type { SettingsStore } from '../../shared/settings-store.js';
import {
  type BrowserApi,
  TAB_GROUP_ID_NONE,
  type Tab,
  type TabChangeInfo,
  type TabGroup,
  type TabGroupsApi,
} from '../browser/api.js';
import { GroupModel } from './model.js';
import { tabId as idOf, openTab } from './open-tab.js';
import type {
  ControlledGroup,
  CreateGroupOptions,
  GroupEvent,
  GroupPatch,
  GroupProvider,
  GroupRecord,
  UncontrolledGroup,
} from './provider.js';

/** `storage.local` key holding `{groupId → {title,color,windowId,createdAt}}` (SPEC §4). */
export const NATIVE_GROUPS_KEY = 'groups.native';
export const NATIVE_SESSION_KEY = 'groups.native.session';

type StoredRecord = Omit<GroupRecord, 'groupId' | 'collapsed'>;

const toRecord = (group: TabGroup, createdAt: number): GroupRecord => ({
  groupId: group.id,
  title: group.title ?? '',
  color: group.color,
  windowId: group.windowId,
  collapsed: group.collapsed,
  createdAt,
});

const sameTitle = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;

/**
 * Controlled groups backed by the browser's native tab groups (Chromium, Firefox ≥ 138). Group ids are
 * only stable within a browser session, so after a restart each persisted record whose id vanished
 * re-adopts one live group: first by equal title, then by the configured agent title prefix. Released
 * groups are not in the records, so they are never re-adopted.
 */
export class NativeGroupProvider implements GroupProvider {
  readonly native = true;
  readonly #model: GroupModel;
  readonly #groups: TabGroupsApi;
  readonly #group: NonNullable<BrowserApi['tabs']['group']>;
  readonly #ungroup: NonNullable<BrowserApi['tabs']['ungroup']>;
  #initialized: Promise<void> | undefined;

  constructor(
    private readonly api: BrowserApi,
    private readonly settings: SettingsStore,
  ) {
    const { tabGroups } = api;
    const group = api.tabs.group?.bind(api.tabs);
    const ungroup = api.tabs.ungroup?.bind(api.tabs);
    if (!tabGroups || !group || !ungroup) throw new Error('Native tab groups are not available.');
    this.#groups = tabGroups;
    this.#group = group;
    this.#ungroup = ungroup;
    const session = api.storage.session ?? api.storage.local;
    this.#model = new GroupModel(true, session, NATIVE_SESSION_KEY, () => this.#persistRecords());
  }

  init(): Promise<void> {
    this.#initialized ??= this.#init();
    return this.#initialized;
  }

  async #init(): Promise<void> {
    const [stored, live, tabs, settings] = await Promise.all([
      this.api.storage.local.get(NATIVE_GROUPS_KEY),
      this.#groups.query({}),
      this.api.tabs.query({}),
      this.settings.load(),
    ]);
    const records = (stored[NATIVE_GROUPS_KEY] ?? {}) as Record<string, StoredRecord>;
    const liveIds = new Set(live.map((g) => g.id));
    // Records whose group id vanished (browser restart): recover by exact title.
    const stale = Object.entries(records).filter(([id]) => !liveIds.has(Number(id)));
    const prefix = settings.groupTitle;
    const byGroup = new Map<number, number[]>();
    for (const tab of tabs) {
      if (tab.id === undefined || tab.groupId === undefined || tab.groupId === TAB_GROUP_ID_NONE) continue;
      const list = byGroup.get(tab.groupId);
      if (list) list.push(tab.id);
      else byGroup.set(tab.groupId, [tab.id]);
    }
    const recovered = new Map<number, number>();
    const claim = (group: TabGroup, test: (r: StoredRecord) => boolean): void => {
      if (recovered.has(group.id) || records[String(group.id)]) return;
      const match = stale.findIndex(([, r]) => test(r));
      if (match === -1) return;
      recovered.set(group.id, stale[match]?.[1].createdAt ?? Date.now());
      stale.splice(match, 1);
    };
    // Pass 1: exact title; pass 2: both titles carry the agent prefix (renamed "🤖 Agent 2" etc.).
    for (const group of live) claim(group, (r) => sameTitle(r.title, group.title ?? ''));
    for (const group of live) {
      if (prefix && (group.title ?? '').startsWith(prefix)) claim(group, (r) => r.title.startsWith(prefix));
    }
    for (const group of live) {
      const createdAt = records[String(group.id)]?.createdAt ?? recovered.get(group.id);
      if (createdAt !== undefined)
        this.#model.addGroup(toRecord(group, createdAt), byGroup.get(group.id) ?? [], true);
    }
    await this.#model.restoreSession();
    this.#subscribe();
    await this.#persistRecords();
  }

  list(): ControlledGroup[] {
    return this.#model.list();
  }

  get(groupId: number): ControlledGroup | undefined {
    return this.#model.view(groupId);
  }

  async listUncontrolled(): Promise<UncontrolledGroup[]> {
    const groups = await this.#groups.query({});
    return groups
      .filter((g) => !this.#model.has(g.id))
      .map((g) => ({ groupId: g.id, title: g.title ?? '', color: g.color, windowId: g.windowId }));
  }

  async create(options: CreateGroupOptions): Promise<{ group: ControlledGroup; tabId: number }> {
    const tab =
      options.tabId !== undefined
        ? await this.api.tabs.get(options.tabId)
        : await openTab(this.api, {
            ...(options.url !== undefined ? { url: options.url } : {}),
            ...(options.windowId !== undefined ? { windowId: options.windowId } : {}),
            active: options.active ?? false,
          });
    const tabId = idOf(tab);
    const groupId = await this.#group({ tabIds: [tabId], createProperties: { windowId: tab.windowId } });
    const group =
      (await this.#groups.update(groupId, { title: options.title, color: options.color })) ??
      (await this.#groups.get(groupId));
    this.#model.addGroup(toRecord({ ...group, title: options.title, color: options.color }, Date.now()), [
      tabId,
    ]);
    this.#model.touch(tabId);
    return { group: this.#view(groupId), tabId };
  }

  async adopt(groupId: number): Promise<ControlledGroup> {
    let group: TabGroup;
    try {
      group = await this.#groups.get(groupId);
    } catch {
      throw new TabctlError('E_NO_GROUP', `No tab group with id ${groupId}.`, {
        hint: 'List adoptable groups with `tabctl group list --all`.',
      });
    }
    if (!this.#model.has(groupId)) {
      const tabs = await this.api.tabs.query({ groupId });
      this.#model.addGroup(toRecord(group, Date.now()), tabs.map(idOf));
    }
    return this.#view(groupId);
  }

  async adoptByTitle(title: string): Promise<ControlledGroup> {
    const groups = await this.#groups.query({});
    const group = groups.find((g) => sameTitle(g.title ?? '', title));
    if (!group) {
      throw new TabctlError('E_NO_GROUP', `No tab group titled "${title}".`, {
        hint: 'List adoptable groups with `tabctl group list --all`.',
      });
    }
    return this.adopt(group.id);
  }

  async release(groupId: number): Promise<void> {
    this.#require(groupId);
    this.#model.removeGroup(groupId);
  }

  async close(groupId: number): Promise<number> {
    const tabIds = this.#require(groupId).tabIds;
    this.#model.removeGroup(groupId);
    if (tabIds.length > 0) await this.api.tabs.remove(tabIds);
    return tabIds.length;
  }

  async update(groupId: number, patch: GroupPatch): Promise<ControlledGroup> {
    this.#require(groupId);
    const group = (await this.#groups.update(groupId, patch)) ?? (await this.#groups.get(groupId));
    this.#model.updateGroup(groupId, {
      title: group.title ?? '',
      color: group.color,
      collapsed: group.collapsed,
      windowId: group.windowId,
    });
    return this.#view(groupId);
  }

  async addTab(tabId: number, groupId: number): Promise<void> {
    this.#require(groupId);
    await this.#group({ groupId, tabIds: [tabId] });
    this.#model.addTab(tabId, groupId);
  }

  async removeTab(tabId: number): Promise<void> {
    if (this.#model.groupOf(tabId) === undefined) return;
    this.#model.removeTab(tabId);
    await this.#ungroup(tabId);
  }

  groupOf(tabId: number): number | undefined {
    return this.#model.groupOf(tabId);
  }

  defaultGroupId(): number | undefined {
    return this.#model.defaultGroupId();
  }

  currentTab(groupId: number): number | undefined {
    return this.#model.currentTab(groupId);
  }

  touch(tabId: number): void {
    this.#model.touch(tabId);
  }

  onEvent(listener: (event: GroupEvent) => void): () => void {
    return this.#model.onEvent(listener);
  }

  flush(): Promise<void> {
    return this.#model.flush();
  }

  dispose(): void {
    const { tabs } = this.api;
    tabs.onCreated.removeListener(this.#onTabCreated);
    tabs.onUpdated.removeListener(this.#onTabUpdated);
    tabs.onRemoved.removeListener(this.#onTabRemoved);
    tabs.onReplaced?.removeListener(this.#onTabReplaced);
    this.#groups.onUpdated.removeListener(this.#onGroupUpdated);
    this.#groups.onRemoved.removeListener(this.#onGroupRemoved);
  }

  #subscribe(): void {
    const { tabs } = this.api;
    tabs.onCreated.addListener(this.#onTabCreated);
    tabs.onUpdated.addListener(this.#onTabUpdated);
    tabs.onRemoved.addListener(this.#onTabRemoved);
    tabs.onReplaced?.addListener(this.#onTabReplaced);
    this.#groups.onUpdated.addListener(this.#onGroupUpdated);
    this.#groups.onRemoved.addListener(this.#onGroupRemoved);
  }

  readonly #onTabCreated = (tab: Tab): void => {
    if (tab.id !== undefined && tab.groupId !== undefined && this.#model.has(tab.groupId)) {
      this.#model.addTab(tab.id, tab.groupId);
    }
  };

  readonly #onTabUpdated = (tabId: number, change: TabChangeInfo): void => {
    if (change.groupId === undefined) return;
    const previous = this.#model.groupOf(tabId);
    if (previous === change.groupId) return;
    if (previous !== undefined) this.#model.removeTab(tabId);
    if (this.#model.has(change.groupId)) this.#model.addTab(tabId, change.groupId);
  };

  readonly #onTabRemoved = (tabId: number): void => {
    this.#model.removeTab(tabId);
  };

  readonly #onTabReplaced = (added: number, removed: number): void => {
    this.#model.replaceTab(removed, added);
  };

  readonly #onGroupUpdated = (group: TabGroup): void => {
    this.#model.updateGroup(group.id, {
      title: group.title ?? '',
      color: group.color,
      collapsed: group.collapsed,
      windowId: group.windowId,
    });
  };

  readonly #onGroupRemoved = (group: TabGroup): void => {
    this.#model.removeGroup(group.id);
  };

  #require(groupId: number): ControlledGroup {
    const group = this.#model.view(groupId);
    if (!group) {
      throw new TabctlError('E_NO_GROUP', `Group ${groupId} is not an agent group.`, {
        hint: 'See `tabctl group list` for controlled groups.',
      });
    }
    return group;
  }

  #view(groupId: number): ControlledGroup {
    return this.#require(groupId);
  }

  async #persistRecords(): Promise<void> {
    const out: Record<string, StoredRecord> = {};
    for (const r of this.#model.records()) {
      out[String(r.groupId)] = {
        title: r.title,
        color: r.color,
        windowId: r.windowId,
        createdAt: r.createdAt,
      };
    }
    await this.api.storage.local.set({ [NATIVE_GROUPS_KEY]: out });
  }
}
