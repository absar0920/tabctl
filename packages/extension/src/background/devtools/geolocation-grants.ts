import type { BrowserApi } from '../browser/api.js';

export const GEOLOCATION_GRANTS_KEY = 'emulation.geolocationGrants';

/**
 * Browser-wide `location` permissions granted for `emulate.geolocation` (CDP tab debuggers cannot use
 * `Browser.grantPermissions`). A content setting applies to the origin in *every* tab of the profile,
 * so a grant lives only as long as an agent tab with a geolocation override needs it: it is revoked on
 * `emulate.reset`, when the debugger detaches (override gone), when the tab leaves agent control and on
 * pause. Revoking clears the extension's own `location` rules, which restores whatever the user had
 * (extension rules take precedence over the user's), then re-grants the patterns still in use. The set
 * of granted patterns is persisted in `storage.local` (content settings outlive the service worker and
 * the browser session): grants found there at startup belong to nobody any more and are cleared.
 */
export class GeolocationGrants {
  /** Origin pattern → agent tabs that need it. */
  readonly #byPattern = new Map<string, Set<number>>();
  #recovered: Promise<void> | undefined;
  /** Serializes changes (clear + re-set must not interleave). */
  #queue: Promise<void> = Promise.resolve();

  constructor(private readonly api: Pick<BrowserApi, 'contentSettings' | 'storage'>) {}

  /** Clears grants left over by an earlier service worker or browser session. Idempotent. */
  recover(): Promise<void> {
    this.#recovered ??= this.#serialize(async () => {
      const stored = (await this.api.storage.local.get(GEOLOCATION_GRANTS_KEY))[GEOLOCATION_GRANTS_KEY];
      if (!Array.isArray(stored) || stored.length === 0) return;
      await this.api.contentSettings?.location?.clear({ scope: 'regular' });
      await this.#persist();
    }).catch(() => undefined);
    return this.#recovered;
  }

  /** Allows `location` for the pattern on behalf of a tab. False when content settings are unavailable. */
  async grant(tabId: number, pattern: string): Promise<boolean> {
    await this.recover();
    const location = this.api.contentSettings?.location;
    if (!location) return false;
    await this.#serialize(async () => {
      let tabs = this.#byPattern.get(pattern);
      if (!tabs) {
        tabs = new Set();
        this.#byPattern.set(pattern, tabs);
      }
      tabs.add(tabId);
      await this.#persist(); // recorded first: a crash in between is cleaned up by recover()
      await location.set({ primaryPattern: pattern, setting: 'allow' });
    });
    return true;
  }

  /** Drops the tab's grants; patterns nobody needs any more go back to the user's own setting. */
  async revoke(tabId: number): Promise<void> {
    await this.recover();
    await this.#serialize(async () => {
      let changed = false;
      for (const [pattern, tabs] of this.#byPattern) {
        if (!tabs.delete(tabId)) continue;
        changed = true;
        if (tabs.size === 0) this.#byPattern.delete(pattern);
      }
      if (!changed) return;
      const location = this.api.contentSettings?.location;
      if (location) {
        await location.clear({ scope: 'regular' });
        for (const pattern of this.#byPattern.keys())
          await location.set({ primaryPattern: pattern, setting: 'allow' });
      }
      await this.#persist();
    });
  }

  patterns(): string[] {
    return [...this.#byPattern.keys()];
  }

  #serialize(task: () => Promise<void>): Promise<void> {
    const run = this.#queue.then(task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #persist(): Promise<void> {
    await this.api.storage.local.set({ [GEOLOCATION_GRANTS_KEY]: this.patterns() });
  }
}
