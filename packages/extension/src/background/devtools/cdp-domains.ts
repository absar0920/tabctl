import { BASELINE_DOMAINS, type CdpSessions } from '../drivers/cdp-sessions.js';

/**
 * Reference-counted CDP domain enabling (`Network.enable`, `Page.enable`, ...). Several features share a
 * domain on the same tab (network capture, wait.idle, offline emulation all need `Network`); the domain
 * is disabled when the last user releases it. Each lease also holds the debugger session so it is not
 * detached for idleness while a feature depends on it.
 */
export interface CdpDomains {
  /** Enables a domain (once per tab) and returns the release function. */
  enable(tabId: number, domain: string, params?: object): Promise<() => Promise<void>>;
}

export class RefCountedDomains implements CdpDomains {
  /** tabId → domain → number of active leases. */
  readonly #counts = new Map<number, Map<string, number>>();

  constructor(private readonly sessions: CdpSessions) {
    sessions.onDetach(({ tabId }) => this.#counts.delete(tabId));
  }

  async enable(tabId: number, domain: string, params?: object): Promise<() => Promise<void>> {
    const releaseHold = await this.sessions.hold(tabId);
    let domains = this.#counts.get(tabId);
    if (!domains) {
      domains = new Map();
      this.#counts.set(tabId, domains);
    }
    const count = domains.get(domain) ?? 0;
    domains.set(domain, count + 1);
    // Baseline domains are enabled by the session itself (a lease only holds the session).
    if (count === 0 && !BASELINE_DOMAINS.has(domain)) {
      try {
        await this.sessions.send(tabId, `${domain}.enable`, params);
      } catch (error) {
        domains.set(domain, (domains.get(domain) ?? 1) - 1);
        releaseHold();
        throw error;
      }
    }
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      const current = this.#counts.get(tabId);
      const left = (current?.get(domain) ?? 0) - 1;
      if (current && left <= 0) {
        current.delete(domain);
        // Never re-attaches (the tab may have left agent control): a detached session has no domains.
        if (!BASELINE_DOMAINS.has(domain))
          await this.sessions.sendIfAttached(tabId, `${domain}.disable`).catch(() => undefined);
      } else current?.set(domain, left);
      releaseHold();
    };
  }
}
