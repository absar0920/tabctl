import type { Logger } from '../../shared/logger.js';
import type { BrowserApi, TabChangeInfo, WebNavigationDetails } from '../browser/api.js';
import type { GroupProvider } from '../groups/provider.js';

/**
 * Per-tab scripts that must live in every document of a tab (main-world hooks for console capture,
 * dialog policies, init scripts without the debugger). `install` runs immediately and again whenever the
 * tab's top frame commits a new document, until the entry is removed or the tab leaves agent control.
 */
export interface DocumentScripts {
  /**
   * Registers `install` for future documents; also runs it in the current one unless `now` is false.
   * When that immediate install fails the entry is removed again and the error propagates.
   */
  set(tabId: number, key: string, install: () => Promise<void>, now?: boolean): Promise<void>;
  delete(tabId: number, key: string): void;
  has(tabId: number, key: string): boolean;
}

export class NavigationDocumentScripts implements DocumentScripts {
  readonly #byTab = new Map<number, Map<string, () => Promise<void>>>();

  constructor(
    private readonly api: BrowserApi,
    groups: GroupProvider,
    private readonly logger: Logger,
  ) {
    if (api.webNavigation) api.webNavigation.onCommitted.addListener(this.#onCommitted);
    else api.tabs.onUpdated.addListener(this.#onUpdated);
    groups.onEvent((event) => {
      if (event.type === 'tab.removed') this.#byTab.delete(event.tabId);
    });
  }

  async set(tabId: number, key: string, install: () => Promise<void>, now = true): Promise<void> {
    let scripts = this.#byTab.get(tabId);
    if (!scripts) {
      scripts = new Map();
      this.#byTab.set(tabId, scripts);
    }
    scripts.set(key, install);
    if (!now) return;
    try {
      await install();
    } catch (error) {
      if (scripts.get(key) === install) this.delete(tabId, key);
      throw error;
    }
  }

  delete(tabId: number, key: string): void {
    const scripts = this.#byTab.get(tabId);
    scripts?.delete(key);
    if (scripts?.size === 0) this.#byTab.delete(tabId);
  }

  has(tabId: number, key: string): boolean {
    return this.#byTab.get(tabId)?.has(key) ?? false;
  }

  dispose(): void {
    this.api.webNavigation?.onCommitted.removeListener(this.#onCommitted);
    this.api.tabs.onUpdated.removeListener(this.#onUpdated);
    this.#byTab.clear();
  }

  #reinstall(tabId: number): void {
    const scripts = this.#byTab.get(tabId);
    if (!scripts) return;
    for (const [key, install] of scripts) {
      install().catch((error: unknown) =>
        this.logger.debug(`re-installing ${key} in tab ${tabId} failed`, error),
      );
    }
  }

  readonly #onCommitted = (details: WebNavigationDetails): void => {
    if (details.frameId === 0) this.#reinstall(details.tabId);
  };

  readonly #onUpdated = (tabId: number, change: TabChangeInfo): void => {
    if (change.status === 'loading') this.#reinstall(tabId);
  };
}
