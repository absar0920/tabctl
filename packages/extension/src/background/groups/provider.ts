/** Persisted ownership record of a controlled group (SPEC §4). */
export interface GroupRecord {
  groupId: number;
  title: string;
  color: string;
  windowId: number;
  collapsed: boolean;
  createdAt: number;
}

export interface ControlledGroup extends GroupRecord {
  native: boolean;
  /** Member tab ids in the order they joined. */
  tabIds: number[];
  currentTabId?: number;
}

/** A browser tab group the agent does not control (adoption candidate). */
export interface UncontrolledGroup {
  groupId: number;
  title: string;
  color: string;
  windowId: number;
}

export type GroupEvent =
  | { type: 'group.created'; group: GroupRecord }
  | { type: 'group.updated'; group: GroupRecord }
  | { type: 'group.released'; groupId: number }
  | { type: 'tab.added'; tabId: number; groupId: number }
  | { type: 'tab.removed'; tabId: number; groupId: number };

export interface CreateGroupOptions {
  title: string;
  color: string;
  windowId?: number;
  url?: string;
  /** Put this existing tab into the new group instead of opening a new one (popup action). */
  tabId?: number;
  /** Focus the new tab (default false). */
  active?: boolean;
}

export interface GroupPatch {
  title?: string;
  color?: string;
  collapsed?: boolean;
}

/**
 * Owns the set of controlled groups and their membership. Two implementations: native tab groups and a
 * virtual (extension-tracked) fallback. Membership lookups are synchronous and O(1) so that every
 * command's tab guard is cheap; mutations go to the browser and update the in-memory index eagerly.
 */
export interface GroupProvider {
  readonly native: boolean;
  /** Loads persisted ownership, recovers groups after a browser restart, subscribes to browser events. */
  init(): Promise<void>;
  list(): ControlledGroup[];
  get(groupId: number): ControlledGroup | undefined;
  listUncontrolled(): Promise<UncontrolledGroup[]>;
  create(options: CreateGroupOptions): Promise<{ group: ControlledGroup; tabId: number }>;
  adopt(groupId: number): Promise<ControlledGroup>;
  adoptByTitle(title: string): Promise<ControlledGroup>;
  /** Stops controlling the group; tabs stay open. */
  release(groupId: number): Promise<void>;
  /** Closes every tab of the group. Returns the number of tabs closed. */
  close(groupId: number): Promise<number>;
  update(groupId: number, patch: GroupPatch): Promise<ControlledGroup>;
  /** Moves an existing tab into a controlled group. */
  addTab(tabId: number, groupId: number): Promise<void>;
  /** Takes a tab out of agent control (ungroups it). */
  removeTab(tabId: number): Promise<void>;
  /** Controlled group of a tab, or undefined when the tab is not controlled. */
  groupOf(tabId: number): number | undefined;
  /** Most recently used controlled group. */
  defaultGroupId(): number | undefined;
  /** The group's current tab (last tab acted on), if it is still a member. */
  currentTab(groupId: number): number | undefined;
  /** Marks a controlled tab as its group's current tab and its group as most recently used. */
  touch(tabId: number): void;
  onEvent(listener: (event: GroupEvent) => void): () => void;
}
