import { TabctlError } from '@tabctl/protocol';
import type { ConfigStore } from './config-store.js';
import type { ExtensionSession } from './connection.js';

export interface InstanceRegistry {
  /** Adds a connected instance; returns the session it replaces (same instanceId), if any. */
  add(session: ExtensionSession): ExtensionSession | undefined;
  /** Removes the session if it is still the registered one for its instanceId. */
  remove(session: ExtensionSession): boolean;
  list(): ExtensionSession[];
  readonly size: number;
  /**
   * Resolves a selector (instance id, label, browser name, or id prefix) or, without one, the pinned
   * default / the only connected instance. Throws E_NO_BROWSER or E_AMBIGUOUS_BROWSER.
   */
  select(selector?: string): ExtensionSession;
  /** The instance used when no selector is given, or undefined if that would fail. */
  defaultInstance(): ExtensionSession | undefined;
  /** Pinned default selector (persisted). */
  pinned(): string | undefined;
  /** Pins (or with `undefined`, clears) the default selector. */
  pin(selector: string | undefined): Promise<void>;
  /** Calls `listener` after every {@link add}; returns the unsubscribe function. */
  onAdded(listener: (session: ExtensionSession) => void): () => void;
}

const describe = (s: ExtensionSession) => ({
  instanceId: s.info.instanceId,
  label: s.info.label,
  browser: s.info.browser.name,
  profile: s.info.profile,
});

/** Minimum length of an instance-id prefix accepted as selector. */
const MIN_PREFIX = 4;

export class DefaultInstanceRegistry implements InstanceRegistry {
  readonly #byId = new Map<string, ExtensionSession>();
  readonly #config: ConfigStore;
  readonly #addedListeners = new Set<(session: ExtensionSession) => void>();

  constructor(config: ConfigStore) {
    this.#config = config;
  }

  get size(): number {
    return this.#byId.size;
  }

  add(session: ExtensionSession): ExtensionSession | undefined {
    const previous = this.#byId.get(session.info.instanceId);
    this.#byId.set(session.info.instanceId, session);
    for (const listener of [...this.#addedListeners]) listener(session);
    return previous === session ? undefined : previous;
  }

  remove(session: ExtensionSession): boolean {
    if (this.#byId.get(session.info.instanceId) !== session) return false;
    this.#byId.delete(session.info.instanceId);
    return true;
  }

  list(): ExtensionSession[] {
    return [...this.#byId.values()];
  }

  select(selector?: string): ExtensionSession {
    if (selector !== undefined && selector !== '' && selector !== 'auto') return this.#match(selector);
    const pinned = this.pinned();
    if (pinned !== undefined) {
      try {
        return this.#match(pinned);
      } catch (error) {
        const e = error as TabctlError;
        throw new TabctlError(e.code, `Pinned default browser "${pinned}": ${e.message}`, {
          hint: 'Pass --browser <selector>, or clear the pin with `tabctl browser use auto`.',
          data: e.data,
        });
      }
    }
    if (this.#byId.size === 1) return this.#byId.values().next().value as ExtensionSession;
    if (this.#byId.size === 0) throw new TabctlError('E_NO_BROWSER', 'No browser instance is connected');
    throw new TabctlError('E_AMBIGUOUS_BROWSER', `${this.#byId.size} browser instances are connected`, {
      data: { candidates: this.list().map(describe) },
    });
  }

  defaultInstance(): ExtensionSession | undefined {
    try {
      return this.select();
    } catch {
      return undefined;
    }
  }

  pinned(): string | undefined {
    const value = this.#config.get().defaultInstance;
    return typeof value === 'string' && value !== '' ? value : undefined;
  }

  async pin(selector: string | undefined): Promise<void> {
    await this.#config.update({ defaultInstance: selector });
  }

  onAdded(listener: (session: ExtensionSession) => void): () => void {
    this.#addedListeners.add(listener);
    return () => this.#addedListeners.delete(listener);
  }

  #match(selector: string): ExtensionSession {
    const exact = this.#byId.get(selector);
    if (exact) return exact;
    const wanted = selector.toLowerCase();
    const all = this.list();
    const tiers: ((s: ExtensionSession) => boolean)[] = [
      (s) => s.info.label.toLowerCase() === wanted,
      (s) => s.info.browser.name.toLowerCase() === wanted,
      (s) => s.info.profile?.toLowerCase() === wanted,
      (s) => wanted.length >= MIN_PREFIX && s.info.instanceId.toLowerCase().startsWith(wanted),
    ];
    for (const test of tiers) {
      const found = all.filter(test);
      if (found.length === 1) return found[0] as ExtensionSession;
      if (found.length > 1) {
        throw new TabctlError(
          'E_AMBIGUOUS_BROWSER',
          `"${selector}" matches ${found.length} browser instances`,
          {
            hint: 'Use the instanceId (see `tabctl browsers`) or give each extension a unique label.',
            data: { candidates: found.map(describe) },
          },
        );
      }
    }
    throw new TabctlError(
      'E_NO_BROWSER',
      all.length === 0
        ? `No browser instance is connected (wanted "${selector}")`
        : `No connected browser instance matches "${selector}"`,
      all.length === 0
        ? { data: { candidates: [] } }
        : {
            hint: `Connected: ${all.map((s) => `"${s.info.label}" (${s.info.browser.name}, ${s.info.instanceId})`).join(', ')}. Select one by instanceId, label, browser name or an id prefix of 4+ characters.`,
            data: { candidates: all.map(describe) },
          },
    );
  }
}
