import { TabctlError } from '@tabctl/protocol';
import type { BrowserApi, Tab } from '../browser/api.js';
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

export const VIRTUAL_GROUPS_KEY = 'groups.virtual';
export const VIRTUAL_SESSION_KEY = 'groups.virtual.session';
/**
 * Browser-session marker in `storage.session`, which survives service-worker/event-page restarts but
 * not a browser restart. Without it the stored tab ids are from an earlier browser session.
 */
export const VIRTUAL_ALIVE_KEY = 'groups.virtual.alive';
/** Badge shown on the toolbar icon for tabs inside a virtual agent group. */
export const VIRTUAL_BADGE = 'AI';

interface StoredVirtualGroup extends Omit<GroupRecord, 'groupId'> {
  tabIds: number[];
}

interface StoredVirtualState {
  nextId: number;
  groups: Record<string, StoredVirtualGroup>;
}

const unsupported = () =>
  new TabctlError('E_UNSUPPORTED', 'This browser has no native tab groups, so there is nothing to adopt.', {
    hint: 'Use `tabctl group create`; tabs in virtual agent groups are marked with an "AI" badge.',
  });

/**
 * Fallback for browsers without `tabGroups`: the extension tracks group membership itself and marks
 * member tabs with a toolbar badge. Membership lasts for one browser session only: tab ids are reused
 * after a browser restart (they restart from small integers), so stored ids would then name unrelated,
 * often restored user tabs. A marker in `storage.session` ({@link VIRTUAL_ALIVE_KEY}) tells a service
 * worker restart (membership restored, pruned to tabs that still exist) from a browser restart (stored
 * groups dropped; only `nextId` is kept so group ids are never reused). Empty groups are dropped, like
 * native groups.
 */
export class VirtualGroupProvider implements GroupProvider {
  readonly native = false;
  readonly #model: GroupModel;
  #nextId = 1;
  #initialized: Promise<void> | undefined;

  constructor(private readonly api: BrowserApi) {
    const session = api.storage.session ?? api.storage.local;
    this.#model = new GroupModel(false, session, VIRTUAL_SESSION_KEY, () => this.#persist());
    this.#model.onEvent(this.#badge);
  }

  init(): Promise<void> {
    this.#initialized ??= this.#init();
    return this.#initialized;
  }

  async #init(): Promise<void> {
    const [stored, tabs] = await Promise.all([
      this.api.storage.local.get(VIRTUAL_GROUPS_KEY),
      this.api.tabs.query({}),
    ]);
    const state = stored[VIRTUAL_GROUPS_KEY] as StoredVirtualState | undefined;
    const alive = new Set(tabs.map((t) => t.id));
    const session = this.api.storage.session;
    // No session storage: the browser session cannot be told apart, so stored ids are never trusted.
    const sameBrowserSession =
      session !== undefined && (await session.get(VIRTUAL_ALIVE_KEY))[VIRTUAL_ALIVE_KEY] === true;
    await session?.set({ [VIRTUAL_ALIVE_KEY]: true });
    if (state) {
      this.#nextId = state.nextId;
      for (const [id, g] of Object.entries(sameBrowserSession ? state.groups : {})) {
        const tabIds = g.tabIds.filter((t) => alive.has(t));
        if (tabIds.length === 0) continue;
        const { tabIds: _, ...rest } = g;
        this.#model.addGroup({ ...rest, groupId: Number(id) }, tabIds, true);
      }
    }
    await this.#model.restoreSession();
    this.api.tabs.onCreated.addListener(this.#onTabCreated);
    this.api.tabs.onRemoved.addListener(this.#onTabRemoved);
    this.api.tabs.onReplaced?.addListener(this.#onTabReplaced);
    await this.#persist();
  }

  list(): ControlledGroup[] {
    return this.#model.list();
  }

  get(groupId: number): ControlledGroup | undefined {
    return this.#model.view(groupId);
  }

  async listUncontrolled(): Promise<UncontrolledGroup[]> {
    return [];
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
    const previous = this.#model.groupOf(tabId);
    const groupId = this.#nextId++;
    this.#model.addGroup(
      {
        groupId,
        title: options.title,
        color: options.color,
        windowId: tab.windowId,
        collapsed: false,
        createdAt: Date.now(),
      },
      [tabId],
    );
    if (previous !== undefined) this.#dropIfEmpty(previous);
    this.#model.touch(tabId);
    return { group: this.#require(groupId), tabId };
  }

  adopt(): Promise<ControlledGroup> {
    return Promise.reject(unsupported());
  }

  adoptByTitle(): Promise<ControlledGroup> {
    return Promise.reject(unsupported());
  }

  async release(groupId: number): Promise<void> {
    this.#require(groupId);
    this.#model.removeGroup(groupId);
  }

  async close(groupId: number): Promise<number> {
    const { tabIds } = this.#require(groupId);
    this.#model.removeGroup(groupId);
    if (tabIds.length > 0) await this.api.tabs.remove(tabIds);
    return tabIds.length;
  }

  async update(groupId: number, patch: GroupPatch): Promise<ControlledGroup> {
    this.#require(groupId);
    this.#model.updateGroup(groupId, patch);
    return this.#require(groupId);
  }

  async addTab(tabId: number, groupId: number): Promise<void> {
    this.#require(groupId);
    await this.api.tabs.get(tabId); // throws for unknown tabs
    const previous = this.#model.groupOf(tabId);
    this.#model.addTab(tabId, groupId);
    if (previous !== undefined) this.#dropIfEmpty(previous);
  }

  async removeTab(tabId: number): Promise<void> {
    const groupId = this.#model.removeTab(tabId);
    if (groupId !== undefined) this.#dropIfEmpty(groupId);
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
    this.api.tabs.onCreated.removeListener(this.#onTabCreated);
    this.api.tabs.onRemoved.removeListener(this.#onTabRemoved);
    this.api.tabs.onReplaced?.removeListener(this.#onTabReplaced);
  }

  /** Tabs opened from a controlled tab (links with target=_blank, window.open) join its group. */
  readonly #onTabCreated = (tab: Tab): void => {
    if (tab.id === undefined || tab.openerTabId === undefined) return;
    const groupId = this.#model.groupOf(tab.openerTabId);
    if (groupId !== undefined) this.#model.addTab(tab.id, groupId);
  };

  readonly #onTabRemoved = (tabId: number): void => {
    void this.removeTab(tabId);
  };

  readonly #onTabReplaced = (added: number, removed: number): void => {
    this.#model.replaceTab(removed, added);
  };

  readonly #badge = (event: GroupEvent): void => {
    const action = this.api.action;
    if (!action || (event.type !== 'tab.added' && event.type !== 'tab.removed')) return;
    const text = event.type === 'tab.added' ? VIRTUAL_BADGE : '';
    action.setBadgeText({ tabId: event.tabId, text }).catch(() => {
      // The tab may already be gone.
    });
  };

  #dropIfEmpty(groupId: number): void {
    if (this.#model.has(groupId) && this.#model.tabsOf(groupId).length === 0)
      this.#model.removeGroup(groupId);
  }

  #require(groupId: number): ControlledGroup {
    const group = this.#model.view(groupId);
    if (!group) {
      throw new TabctlError('E_NO_GROUP', `Group ${groupId} is not an agent group.`, {
        hint: 'See `tabctl group list` for controlled groups.',
      });
    }
    return group;
  }

  async #persist(): Promise<void> {
    const groups: Record<string, StoredVirtualGroup> = {};
    for (const r of this.#model.records()) {
      const { groupId, ...rest } = r;
      groups[String(groupId)] = { ...rest, tabIds: this.#model.tabsOf(groupId) };
    }
    const state: StoredVirtualState = { nextId: this.#nextId, groups };
    await this.api.storage.local.set({ [VIRTUAL_GROUPS_KEY]: state });
  }
}
