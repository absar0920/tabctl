import type { Logger } from '../../shared/logger.js';
import type { StorageArea } from '../browser/api.js';
import type { GroupProvider } from '../groups/provider.js';

/** Which service owns a persisted document script (and rebuilds it after a restart). */
export type DocumentScriptKind = 'inject' | 'dialog' | 'console';

/** A scripting-mode document script, in a form that survives a background restart. */
export interface DocumentScriptRecord {
  tabId: number;
  /** The {@link DocumentScripts} key. */
  key: string;
  kind: DocumentScriptKind;
  /** What the owner needs to rebuild the install function (JSON). */
  params: Record<string, unknown>;
}

/** A service that registers persisted document scripts and can rebuild them. */
export interface DocumentScriptOwner {
  readonly scriptKind: DocumentScriptKind;
  /** Re-registers the record's script for future documents (not re-run in the current one). */
  restore(record: DocumentScriptRecord): Promise<void>;
}

interface Stored {
  records: DocumentScriptRecord[];
  counters: Record<string, number>;
}

const STORAGE_KEY = 'documentScripts';

/**
 * Persists scripting-mode document scripts (dialog policies, `js.inject` scripts, the console hook) in
 * `storage.session`. Without the debugger nothing keeps the service worker / event page alive while the
 * daemon is away, and a restarted background starts with empty maps: the hooks stay in the current
 * document but would not come back on the next navigation. {@link restoreDocumentScripts} rebuilds them.
 * Writes are serialized (read-modify-write of one key).
 */
export class DocumentScriptStore {
  #queue: Promise<unknown> = Promise.resolve();
  /** Used when the browser has no `storage.session` (nothing survives a restart then). */
  readonly #local: Stored = { records: [], counters: {} };

  constructor(
    private readonly area: StorageArea | undefined,
    groups: GroupProvider,
    private readonly logger: Logger,
  ) {
    groups.onEvent((event) => {
      if (event.type === 'tab.removed') void this.removeTab(event.tabId);
    });
  }

  async all(): Promise<DocumentScriptRecord[]> {
    return (await this.#read()).records;
  }

  put(record: DocumentScriptRecord): Promise<void> {
    return this.#update((s) => {
      s.records = s.records.filter((r) => !(r.tabId === record.tabId && r.key === record.key));
      s.records.push(record);
    });
  }

  remove(tabId: number, key: string): Promise<void> {
    return this.#update((s) => {
      s.records = s.records.filter((r) => !(r.tabId === tabId && r.key === key));
    });
  }

  removeTab(tabId: number): Promise<void> {
    return this.#update((s) => {
      s.records = s.records.filter((r) => r.tabId !== tabId);
    });
  }

  /**
   * Next value of a persisted counter (1, 2, …), so ids handed out before a restart are never reused.
   * Falls back to a process-local count when storage is unavailable.
   */
  async next(counter: string): Promise<number> {
    let value = 0;
    await this.#update((s) => {
      value = (s.counters[counter] ?? 0) + 1;
      s.counters[counter] = value;
    });
    return value;
  }

  async #read(): Promise<Stored> {
    if (!this.area) return { records: [...this.#local.records], counters: { ...this.#local.counters } };
    try {
      const raw = (await this.area?.get(STORAGE_KEY))?.[STORAGE_KEY] as Partial<Stored> | undefined;
      return {
        records: Array.isArray(raw?.records) ? raw.records : [],
        counters: raw?.counters && typeof raw.counters === 'object' ? { ...raw.counters } : {},
      };
    } catch (error) {
      this.logger.debug('reading document scripts failed', error);
      return { records: [], counters: {} };
    }
  }

  #update(change: (stored: Stored) => void): Promise<void> {
    const run = this.#queue.then(async () => {
      const stored = await this.#read();
      change(stored);
      if (this.area) await this.area.set({ [STORAGE_KEY]: stored });
      else Object.assign(this.#local, stored);
    });
    this.#queue = run.catch((error: unknown) => this.logger.debug('saving document scripts failed', error));
    return run.catch(() => undefined);
  }
}

/**
 * Start-up: hands every persisted record of a still-controlled tab to its owner; records of tabs that
 * left agent control meanwhile are dropped.
 */
export async function restoreDocumentScripts(
  store: DocumentScriptStore,
  groups: GroupProvider,
  owners: readonly DocumentScriptOwner[],
  logger: Logger,
): Promise<void> {
  for (const record of await store.all()) {
    const owner = owners.find((o) => o.scriptKind === record.kind);
    if (!owner || groups.groupOf(record.tabId) === undefined) {
      await store.remove(record.tabId, record.key);
      continue;
    }
    try {
      await owner.restore(record);
    } catch (error) {
      logger.debug(`restoring ${record.key} in tab ${record.tabId} failed`, error);
      await store.remove(record.tabId, record.key);
    }
  }
}
