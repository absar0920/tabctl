import { describe, expect, it } from 'vitest';
import type { BrowserApi } from '../src/background/browser/api.js';
import type { CdpDomains } from '../src/background/devtools/cdp-domains.js';
import { ConsoleService } from '../src/background/devtools/console.js';
import { NetworkService } from '../src/background/devtools/network.js';
import type { CdpEventListener, CdpSessions } from '../src/background/drivers/cdp-sessions.js';
import type { DriverSelector } from '../src/background/drivers/selector.js';

/** A debugger whose domain enables wait until the test lets them through. */
function fakeCdp() {
  const listeners = new Map<string, Set<CdpEventListener>>();
  const pending: (() => void)[] = [];
  const leases = new Map<string, number>();
  const sessions = {
    on(_tabId: number, method: string, listener: CdpEventListener) {
      const set = listeners.get(method) ?? new Set();
      set.add(listener);
      listeners.set(method, set);
      return () => set.delete(listener);
    },
    onDetach: () => () => undefined,
  } as unknown as CdpSessions;
  const domains: CdpDomains = {
    enable: (_tabId, domain) =>
      new Promise((resolve) => {
        pending.push(() => {
          leases.set(domain, (leases.get(domain) ?? 0) + 1);
          resolve(async () => {
            leases.set(domain, (leases.get(domain) ?? 0) - 1);
          });
        });
      }),
  };
  /** Lets every enable waiting now (and those that queue up meanwhile) resolve. */
  const release = async () => {
    for (let i = 0; i < 10; i++) {
      for (const go of pending.splice(0)) go();
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  const fire = (method: string, params: unknown) => {
    for (const l of listeners.get(method) ?? []) l(params, method);
  };
  const listening = () => [...listeners.values()].reduce((n, s) => n + s.size, 0);
  return { sessions, domains, release, fire, leases, listening };
}

const cdpDriver = { select: () => ({ kind: 'cdp' }), cdpAvailable: () => true } as unknown as DriverSelector;
const groups = { onEvent: () => () => undefined } as never;

describe('capture started and stopped concurrently', () => {
  it('console: a stop during start releases the capture once it started', async () => {
    const cdp = fakeCdp();
    const events: unknown[] = [];
    const service = new ConsoleService(
      {} as BrowserApi,
      cdpDriver,
      cdp.sessions,
      cdp.domains,
      {} as never,
      {} as never,
      { emit: (event: string, data: unknown) => events.push({ event, data }) },
      groups,
      {} as never,
    );
    const starting = service.start(7);
    await new Promise((r) => setTimeout(r, 0));
    await service.stop(7);
    await cdp.release();
    await starting;
    expect(Object.fromEntries(cdp.leases)).toEqual({ Runtime: 0, Log: 0 });
    expect(cdp.listening()).toBe(0);
    cdp.fire('Log.entryAdded', { entry: { level: 'info', text: 'late', timestamp: Date.now() + 1000 } });
    expect(events).toEqual([]);
  });

  it('console: a capture that is not stopped keeps its leases', async () => {
    const cdp = fakeCdp();
    const service = new ConsoleService(
      {} as BrowserApi,
      cdpDriver,
      cdp.sessions,
      cdp.domains,
      {} as never,
      {} as never,
      { emit: () => undefined },
      groups,
      {} as never,
    );
    const starting = service.start(7);
    await cdp.release();
    await starting;
    expect(Object.fromEntries(cdp.leases)).toEqual({ Runtime: 1, Log: 1 });
    await service.stop(7);
    expect(Object.fromEntries(cdp.leases)).toEqual({ Runtime: 0, Log: 0 });
  });

  it('network: a stop during start releases the recording once it started', async () => {
    const cdp = fakeCdp();
    const service = new NetworkService(
      {} as BrowserApi,
      cdpDriver,
      cdp.sessions,
      cdp.domains,
      { emit: () => undefined },
      groups,
    );
    const starting = service.start(7, false);
    await new Promise((r) => setTimeout(r, 0));
    await service.stop(7);
    await cdp.release();
    await starting;
    expect(cdp.leases.get('Network')).toBe(0);
    expect(cdp.listening()).toBe(0);
    // A new recording starts from scratch (the old state is gone for good).
    const again = service.start(7, false);
    await cdp.release();
    await again;
    expect(cdp.leases.get('Network')).toBe(1);
    await service.stop(7);
    expect(cdp.leases.get('Network')).toBe(0);
  });
});
