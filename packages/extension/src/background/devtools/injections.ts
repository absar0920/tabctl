import type { CdpSessions } from '../drivers/cdp-sessions.js';
import type { DriverKind } from '../drivers/driver.js';
import type { PageScripts } from '../drivers/scripts.js';
import type { DriverSelector } from '../drivers/selector.js';
import type { GroupProvider } from '../groups/provider.js';
import type { CdpDomains } from './cdp-domains.js';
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
 * `executeScript` at every navigation commit.
 */
export class InjectionService {
  readonly #tabs = new Map<number, Map<string, Injection>>();
  #next = 1;

  constructor(
    private readonly drivers: DriverSelector,
    private readonly sessions: CdpSessions | undefined,
    private readonly domains: CdpDomains | undefined,
    private readonly scripts: PageScripts,
    private readonly documents: DocumentScripts,
    groups: GroupProvider,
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
    const id = `inj-${this.#next++}`;
    const driver = this.drivers.select('preferred');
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
      await this.documents.set(
        tabId,
        key,
        () => this.scripts.run(tabId, runInitScript, [code], { world: 'MAIN', injectImmediately: true }),
        runNow,
      );
      injection = { driver: 'scripting', remove: async () => this.documents.delete(tabId, key) };
    }
    let injections = this.#tabs.get(tabId);
    if (!injections) {
      injections = new Map();
      this.#tabs.set(tabId, injections);
    }
    injections.set(id, injection);
    return { id, driver: injection.driver };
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
