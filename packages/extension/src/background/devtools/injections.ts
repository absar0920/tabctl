import type { CdpSessions } from '../drivers/cdp-sessions.js';
import type { DriverKind } from '../drivers/driver.js';
import type { PageScripts } from '../drivers/scripts.js';
import type { DriverSelector } from '../drivers/selector.js';
import type { GroupProvider } from '../groups/provider.js';
import type { CdpDomains } from './cdp-domains.js';
import type {
  DocumentScriptOwner,
  DocumentScriptRecord,
  DocumentScriptStore,
} from './document-script-store.js';
import type { DocumentScripts } from './document-scripts.js';

/** Runs an init script in the main world (scripting fallback; blocked by strict page CSPs). */
function runInitScript(code: string): void {
  try {
    new Function(code)();
  } catch (error) {
    console.error('[tabctl] init script failed:', error);
  }
}

interface Injection {
  driver: DriverKind;
  remove(): Promise<void>;
}

/**
 * Persistent init scripts per tab (SPEC js.inject): CDP `Page.addScriptToEvaluateOnNewDocument`
 * (runs before any page script, CSP-proof) while the debugger is held, else a main-world
 * `executeScript` at every navigation commit. Scripting-mode scripts are persisted
 * ({@link DocumentScriptStore}) and survive a background restart; so does the id counter.
 */
export class InjectionService implements DocumentScriptOwner {
  readonly scriptKind = 'inject' as const;
  readonly #tabs = new Map<number, Map<string, Injection>>();

  constructor(
    private readonly drivers: DriverSelector,
    private readonly sessions: CdpSessions | undefined,
    private readonly domains: CdpDomains | undefined,
    private readonly scripts: PageScripts,
    private readonly documents: DocumentScripts,
    groups: GroupProvider,
    private readonly store: DocumentScriptStore,
  ) {
    groups.onEvent((event) => {
      if (event.type === 'tab.removed') void this.uninject(event.tabId);
    });
    sessions?.onDetach(({ tabId }) => {
      const injections = this.#tabs.get(tabId);
      if (!injections) return;
      for (const [id, injection] of injections) if (injection.driver === 'cdp') injections.delete(id);
    });
  }

  async inject(tabId: number, code: string, runNow: boolean): Promise<{ id: string; driver: DriverKind }> {
    const id = `inj-${await this.store.next('inject')}`;
    const driver = this.drivers.select('preferred', tabId);
    let injection: Injection;
    if (driver.kind === 'cdp' && this.sessions && this.domains) {
      const sessions = this.sessions;
      const release = await this.domains.enable(tabId, 'Page');
      let identifier: string | undefined;
      const remove = async () => {
        // Cleanup never re-attaches: a detached session took its init scripts with it.
        if (identifier !== undefined) {
          await sessions
            .sendIfAttached(tabId, 'Page.removeScriptToEvaluateOnNewDocument', { identifier })
            .catch(() => undefined);
        }
        await release();
      };
      try {
        ({ identifier } = await sessions.send<{ identifier: string }>(
          tabId,
          'Page.addScriptToEvaluateOnNewDocument',
          { source: code },
        ));
        if (runNow)
          await driver.evaluate(tabId, {
            expression: `(() => {\n${code}\n})()`,
            world: 'main',
            awaitPromise: false,
          });
      } catch (error) {
        // A failed inject (the script threw with runAt=now, or registering failed) must leave nothing
        // behind: no init script running on later navigations, no debugger hold.
        await remove();
        throw error;
      }
      injection = { driver: 'cdp', remove };
    } else {
      const key = `inject:${id}`;
      // DocumentScripts.set forgets the entry again when the immediate install fails.
      await this.documents.set(tabId, key, this.#install(tabId, code), runNow);
      await this.store.put({ tabId, key, kind: 'inject', params: { id, code } });
      injection = this.#scripted(tabId, key);
    }
    this.#add(tabId, id, injection);
    return { id, driver: injection.driver };
  }

  /** Re-registers a persisted scripting-mode init script after a background restart. */
  async restore(record: DocumentScriptRecord): Promise<void> {
    const { id, code } = record.params as { id: string; code: string };
    await this.documents.set(record.tabId, record.key, this.#install(record.tabId, code), false);
    this.#add(record.tabId, id, this.#scripted(record.tabId, record.key));
  }

  #install(tabId: number, code: string): () => Promise<void> {
    return () => this.scripts.run(tabId, runInitScript, [code], { world: 'MAIN', injectImmediately: true });
  }

  #scripted(tabId: number, key: string): Injection {
    return {
      driver: 'scripting',
      remove: async () => {
        this.documents.delete(tabId, key);
        await this.store.remove(tabId, key);
      },
    };
  }

  #add(tabId: number, id: string, injection: Injection): void {
    let injections = this.#tabs.get(tabId);
    if (!injections) {
      injections = new Map();
      this.#tabs.set(tabId, injections);
    }
    injections.set(id, injection);
  }

  /** Removes every init script of every tab (pause: the agent's scripts must stop running). */
  async releaseAll(): Promise<void> {
    await Promise.all([...this.#tabs.keys()].map((tabId) => this.uninject(tabId).catch(() => undefined)));
  }

  async uninject(tabId: number, id?: string): Promise<{ removed: number }> {
    const injections = this.#tabs.get(tabId);
    if (!injections) return { removed: 0 };
    const ids = id === undefined ? [...injections.keys()] : injections.has(id) ? [id] : [];
    for (const key of ids) {
      await injections.get(key)?.remove();
      injections.delete(key);
    }
    if (injections.size === 0) this.#tabs.delete(tabId);
    return { removed: ids.length };
  }
}
