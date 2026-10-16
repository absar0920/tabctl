import type { StorageApi, StorageChange } from '../background/browser/api.js';
import { Emitter } from './emitter.js';
import { normalizeSettings, SETTINGS_KEY, type Settings } from './settings.js';

/** Reads, caches and writes {@link Settings}; notices edits made by other extension pages. */
export interface SettingsStore {
  /** Loads from storage (once); later calls return the cache. */
  load(): Promise<Settings>;
  /** Cached settings; call {@link load} first. */
  get(): Settings;
  update(patch: Partial<Settings>): Promise<Settings>;
  /** Fires with (next, previous) whenever settings change, from any extension page. */
  onChange(listener: (change: { next: Settings; previous: Settings }) => void): () => void;
}

export class StorageSettingsStore implements SettingsStore {
  #current: Settings = normalizeSettings(undefined);
  #loading: Promise<void> | undefined;
  /** Set once a value newer than storage's initial read was applied (change event during load). */
  #fresh = false;
  readonly #changes = new Emitter<{ next: Settings; previous: Settings }>();

  constructor(private readonly storage: StorageApi) {
    storage.onChanged.addListener(this.#onStorageChanged);
  }

  async load(): Promise<Settings> {
    this.#loading ??= this.storage.local.get(SETTINGS_KEY).then((items) => {
      if (!this.#fresh) this.#current = normalizeSettings(items[SETTINGS_KEY]);
    });
    await this.#loading;
    return this.#current;
  }

  get(): Settings {
    return this.#current;
  }

  async update(patch: Partial<Settings>): Promise<Settings> {
    await this.load();
    const next = normalizeSettings({ ...this.#current, ...patch });
    this.#apply(next);
    await this.storage.local.set({ [SETTINGS_KEY]: next });
    return next;
  }

  onChange(listener: (change: { next: Settings; previous: Settings }) => void): () => void {
    return this.#changes.on(listener);
  }

  dispose(): void {
    this.storage.onChanged.removeListener(this.#onStorageChanged);
    this.#changes.clear();
  }

  readonly #onStorageChanged = (changes: Record<string, StorageChange>, area: string): void => {
    const change = changes[SETTINGS_KEY];
    if (area === 'local' && change) this.#apply(normalizeSettings(change.newValue));
  };

  #apply(next: Settings): void {
    this.#fresh = true;
    const previous = this.#current;
    if (JSON.stringify(previous) === JSON.stringify(next)) return;
    this.#current = next;
    this.#changes.emit({ next, previous });
  }
}
