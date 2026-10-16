import { Emitter } from '../../shared/emitter.js';
import type { StorageArea } from '../browser/api.js';
import type { ControlledGroup, GroupEvent, GroupRecord } from './provider.js';

/** Per-browser-session navigation state, kept in `storage.session` so it survives worker restarts. */
interface SessionState {
  current: Record<string, number>;
  mru: number[];
}

/** How many previously current tabs a group remembers (fallbacks when the current tab closes). */
const CURRENT_HISTORY = 16;

const isSessionState = (v: unknown): v is SessionState =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as SessionState).current === 'object' &&
  Array.isArray((v as SessionState).mru);

/**
 * In-memory index shared by both group providers: records, membership (both directions), current tab
 * per group and most-recently-used order. Emits {@link GroupEvent}s and persists the session state
 * (coalesced into one write per tick).
 */
export class GroupModel {
  readonly #records = new Map<number, GroupRecord>();
  readonly #members = new Map<number, Set<number>>();
  readonly #tabGroup = new Map<number, number>();
  /** Per group: recently current tabs, oldest first; the last one is the current tab. */
  readonly #current = new Map<number, number[]>();
  /** Group ids, least recently used first. */
  #mru: number[] = [];
  readonly #events = new Emitter<GroupEvent>();
  /** Serialized chain of storage writes. */
  #writes: Promise<void> = Promise.resolve();
  #persistScheduled = false;
  #recordsDirty = false;

  constructor(
    readonly native: boolean,
    private readonly sessionArea: StorageArea,
    private readonly sessionKey: string,
    /** Called (coalesced) after records or membership change; providers persist ownership there. */
    private readonly onRecordsChanged: () => Promise<void>,
  ) {}

  onEvent(listener: (event: GroupEvent) => void): () => void {
    return this.#events.on(listener);
  }

  async restoreSession(): Promise<void> {
    const raw = (await this.sessionArea.get(this.sessionKey))[this.sessionKey];
    if (!isSessionState(raw)) return;
    for (const [gid, tabId] of Object.entries(raw.current)) {
      const groupId = Number(gid);
      if (this.#members.get(groupId)?.has(tabId)) this.#current.set(groupId, [tabId]);
    }
    this.#mru = raw.mru.filter((id) => this.#records.has(id));
    for (const id of this.#records.keys()) if (!this.#mru.includes(id)) this.#mru.unshift(id);
  }

  has(groupId: number): boolean {
    return this.#records.has(groupId);
  }

  record(groupId: number): GroupRecord | undefined {
    return this.#records.get(groupId);
  }

  records(): GroupRecord[] {
    return [...this.#records.values()];
  }

  groupOf(tabId: number): number | undefined {
    return this.#tabGroup.get(tabId);
  }

  tabsOf(groupId: number): number[] {
    return [...(this.#members.get(groupId) ?? [])];
  }

  view(groupId: number): ControlledGroup | undefined {
    const record = this.#records.get(groupId);
    if (!record) return undefined;
    const group: ControlledGroup = { ...record, native: this.native, tabIds: this.tabsOf(groupId) };
    const current = this.currentTab(groupId);
    if (current !== undefined) group.currentTabId = current;
    return group;
  }

  list(): ControlledGroup[] {
    const out: ControlledGroup[] = [];
    for (const id of this.#records.keys()) out.push(this.view(id) as ControlledGroup);
    return out;
  }

  defaultGroupId(): number | undefined {
    return this.#mru[this.#mru.length - 1];
  }

  /**
   * The tab the agent acted on last in this group. When that tab leaves the group (closed, moved),
   * the previously current tab takes over.
   */
  currentTab(groupId: number): number | undefined {
    const stack = this.#current.get(groupId);
    return stack?.[stack.length - 1];
  }

  /** Adds (or replaces) a group with its member tabs. `silent` skips events (startup recovery). */
  addGroup(record: GroupRecord, tabIds: readonly number[], silent = false): void {
    const existed = this.#records.has(record.groupId);
    this.#records.set(record.groupId, record);
    if (!this.#members.has(record.groupId)) this.#members.set(record.groupId, new Set());
    this.#bump(record.groupId);
    if (!silent && !existed) this.#events.emit({ type: 'group.created', group: { ...record } });
    for (const tabId of tabIds) this.addTab(tabId, record.groupId, silent);
    this.#changed();
  }

  updateGroup(
    groupId: number,
    patch: Partial<Omit<GroupRecord, 'groupId' | 'createdAt'>>,
  ): GroupRecord | undefined {
    const record = this.#records.get(groupId);
    if (!record) return undefined;
    const next = { ...record, ...patch };
    if (JSON.stringify(next) === JSON.stringify(record)) return record;
    this.#records.set(groupId, next);
    this.#events.emit({ type: 'group.updated', group: { ...next } });
    this.#changed();
    return next;
  }

  removeGroup(groupId: number): void {
    if (!this.#records.has(groupId)) return;
    for (const tabId of this.tabsOf(groupId)) this.removeTab(tabId);
    this.#records.delete(groupId);
    this.#members.delete(groupId);
    this.#current.delete(groupId);
    this.#mru = this.#mru.filter((id) => id !== groupId);
    this.#events.emit({ type: 'group.released', groupId });
    this.#changed();
  }

  addTab(tabId: number, groupId: number, silent = false): void {
    const members = this.#members.get(groupId);
    if (!members) return;
    const previous = this.#tabGroup.get(tabId);
    if (previous === groupId) return;
    if (previous !== undefined) this.removeTab(tabId);
    members.add(tabId);
    this.#tabGroup.set(tabId, groupId);
    if (!silent) this.#events.emit({ type: 'tab.added', tabId, groupId });
    this.#changed();
  }

  /** Removes the tab from its group. Returns the group it left (if any). */
  removeTab(tabId: number): number | undefined {
    const groupId = this.#tabGroup.get(tabId);
    if (groupId === undefined) return undefined;
    this.#tabGroup.delete(tabId);
    this.#members.get(groupId)?.delete(tabId);
    this.#forget(groupId, tabId);
    this.#events.emit({ type: 'tab.removed', tabId, groupId });
    this.#changed();
    return groupId;
  }

  replaceTab(oldTabId: number, newTabId: number): void {
    const groupId = this.#tabGroup.get(oldTabId);
    if (groupId === undefined) return;
    const stack = this.#current.get(groupId) ?? [];
    const at = stack.indexOf(oldTabId);
    this.removeTab(oldTabId);
    this.addTab(newTabId, groupId);
    if (at !== -1) {
      const next = this.#current.get(groupId) ?? [];
      next.splice(Math.min(at, next.length), 0, newTabId);
      this.#current.set(groupId, next);
    }
  }

  touch(tabId: number): void {
    const groupId = this.#tabGroup.get(tabId);
    if (groupId === undefined) return;
    if (this.currentTab(groupId) === tabId && this.defaultGroupId() === groupId) return;
    const stack = (this.#current.get(groupId) ?? []).filter((id) => id !== tabId);
    stack.push(tabId);
    if (stack.length > CURRENT_HISTORY) stack.shift();
    this.#current.set(groupId, stack);
    this.#bump(groupId);
    this.#schedulePersist();
  }

  /** Resolves when pending writes are done (tests, shutdown). */
  flush(): Promise<void> {
    return this.#writes;
  }

  #forget(groupId: number, tabId: number): void {
    const stack = this.#current.get(groupId);
    if (!stack) return;
    const next = stack.filter((id) => id !== tabId);
    if (next.length > 0) this.#current.set(groupId, next);
    else this.#current.delete(groupId);
  }

  #bump(groupId: number): void {
    const i = this.#mru.indexOf(groupId);
    if (i !== -1) this.#mru.splice(i, 1);
    this.#mru.push(groupId);
  }

  #changed(): void {
    this.#recordsDirty = true;
    this.#schedulePersist();
  }

  #schedulePersist(): void {
    if (this.#persistScheduled) return;
    this.#persistScheduled = true;
    this.#writes = this.#writes.then(async () => {
      this.#persistScheduled = false;
      const recordsDirty = this.#recordsDirty;
      this.#recordsDirty = false;
      const current: Record<string, number> = {};
      for (const [groupId, stack] of this.#current) {
        const tabId = stack[stack.length - 1];
        if (tabId !== undefined) current[groupId] = tabId;
      }
      const state: SessionState = { current, mru: [...this.#mru] };
      try {
        await Promise.all([
          this.sessionArea.set({ [this.sessionKey]: state }),
          recordsDirty ? this.onRecordsChanged() : undefined,
        ]);
      } catch (error) {
        console.error('[tabctl] failed to persist group state', error);
      }
    });
  }
}
