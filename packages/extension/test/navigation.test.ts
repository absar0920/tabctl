import { describe, expect, it } from 'vitest';
import { ScriptingPageScripts } from '../src/background/drivers/scripts.js';
import {
  BrowserNavigationWaiter,
  describeNavigationError,
  domReadyTimeout,
  isAbortedNavigation,
} from '../src/background/tabs/navigation.js';
import { FakeBrowser, settle } from './fakes/fake-browser.js';
import { allowAllTabs } from './fakes/helpers.js';

function setup(options: { webNavigation?: boolean } = {}) {
  const browser = new FakeBrowser({ autoLoad: false, ...options });
  browser.createWindow();
  const tab = browser.createTab({ url: 'https://a.test/' });
  const waiter = new BrowserNavigationWaiter(
    browser.api,
    new ScriptingPageScripts(browser.api, allowAllTabs),
  );
  return { browser, tabId: tab.id as number, waiter };
}

describe('BrowserNavigationWaiter', () => {
  for (const webNavigation of [true, false]) {
    it(`expect() resolves on the new document's load (webNavigation=${webNavigation})`, async () => {
      const { browser, tabId, waiter } = setup({ webNavigation });
      const pending = waiter.expect(tabId, 'load', 1000);
      let done = false;
      void pending.done.then(() => {
        done = true;
      });
      // A 'complete' for the old document (before the navigation started) is ignored.
      browser.events.tabUpdated.emit(tabId, { status: 'complete' }, browser.query({})[0] as never);
      await settle();
      expect(done).toBe(false);
      browser.navigate(tabId, 'https://b.test/');
      await settle();
      expect(done).toBe(false);
      browser.finishLoad(tabId);
      await pending.done;
    });
  }

  it('resolves domcontentloaded before load', async () => {
    const { browser, tabId, waiter } = setup();
    const pending = waiter.expect(tabId, 'domcontentloaded', 1000);
    browser.navigate(tabId, 'https://b.test/');
    browser.events.navDcl.emit({ tabId, frameId: 0, url: 'https://b.test/', timeStamp: 0 });
    await pending.done;
  });

  it('resolves same-document navigations immediately', async () => {
    const { browser, tabId, waiter } = setup();
    const pending = waiter.expect(tabId, 'load', 1000);
    browser.events.navFragment.emit({ tabId, frameId: 0, url: 'https://a.test/#x', timeStamp: 0 });
    await pending.done;
  });

  it('rejects with E_NAVIGATION on network errors (ignoring subframes)', async () => {
    const { browser, tabId, waiter } = setup();
    const pending = waiter.expect(tabId, 'load', 1000);
    browser.events.navError.emit({
      tabId,
      frameId: 3,
      url: 'https://ads.test/',
      timeStamp: 0,
      error: 'net::ERR_FAILED',
    });
    browser.events.navError.emit({
      tabId,
      frameId: 0,
      url: 'https://nx.test/',
      timeStamp: 0,
      error: 'net::ERR_NAME_NOT_RESOLVED',
    });
    await expect(pending.done).rejects.toMatchObject({
      code: 'E_NAVIGATION',
      message: expect.stringMatching(/ERR_NAME_NOT_RESOLVED/),
    });
  });

  it('treats an aborted navigation that left a loaded page as done', async () => {
    const { browser, tabId, waiter } = setup();
    const pending = waiter.expect(tabId, 'load', 1000);
    browser.events.navError.emit({
      tabId,
      frameId: 0,
      url: 'https://file.test/x.zip',
      timeStamp: 0,
      error: 'net::ERR_ABORTED',
    });
    await pending.done;
  });

  it("ignores Gecko's NS_BINDING_ABORTED of a load restarted in another process", async () => {
    const { browser, tabId, waiter } = setup();
    const pending = waiter.expect(tabId, 'load', 1000);
    let done = false;
    pending.done.then(
      () => {
        done = true;
      },
      () => {
        done = true;
      },
    );
    browser.navigate(tabId, 'https://b.test/');
    browser.events.navError.emit({
      tabId,
      frameId: 0,
      url: 'https://b.test/',
      timeStamp: 0,
      error: 'Error code 2152398850',
    });
    await settle();
    expect(done).toBe(false);
    browser.finishLoad(tabId);
    await pending.done;
    expect(isAbortedNavigation('net::ERR_ABORTED')).toBe(true);
    expect(isAbortedNavigation('Error code 2152398850')).toBe(true);
    expect(isAbortedNavigation('Error code 2147500036')).toBe(true); // NS_ERROR_ABORT (a redirect)
    expect(isAbortedNavigation('Error code 2152398861')).toBe(false);
    expect(isAbortedNavigation(undefined)).toBe(false);
  });

  it('names Gecko error codes in navigation errors', async () => {
    expect(describeNavigationError('Error code 2152398878')).toBe(
      'NS_ERROR_UNKNOWN_HOST (DNS lookup failed), Error code 2152398878',
    );
    expect(describeNavigationError('Error code 1234')).toBe('Error code 1234');
    expect(describeNavigationError('net::ERR_NAME_NOT_RESOLVED')).toBe('net::ERR_NAME_NOT_RESOLVED');
    const { browser, tabId, waiter } = setup();
    const pending = waiter.expect(tabId, 'load', 1000);
    browser.events.navError.emit({
      tabId,
      frameId: 0,
      url: 'https://nx.test/',
      timeStamp: 0,
      error: 'Error code 2152398861',
    });
    await expect(pending.done).rejects.toMatchObject({
      code: 'E_NAVIGATION',
      message: expect.stringMatching(/NS_ERROR_CONNECTION_REFUSED/),
    });
  });

  it('a load timeout says how far the page got (DOM ready counts for navigation commands)', async () => {
    const { browser, tabId, waiter } = setup();
    const pending = waiter.expect(tabId, 'load', 80);
    browser.navigate(tabId, 'https://heavy.test/');
    browser.events.navCommitted.emit({ tabId, frameId: 0, url: 'https://heavy.test/', timeStamp: 0 });
    expect(pending.reached()).toBe('committed');
    browser.events.navDcl.emit({ tabId, frameId: 0, url: 'https://heavy.test/', timeStamp: 0 });
    expect(pending.reached()).toBe('domcontentloaded');
    const error = await pending.done.catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'E_TIMEOUT', data: { reached: 'domcontentloaded' } });
    expect(domReadyTimeout(error)).toEqual({
      reached: 'domcontentloaded',
      warning: expect.stringMatching(/reached "domcontentloaded"/),
    });
    // A page that never got its DOM is a real timeout.
    const dead = waiter.expect(tabId, 'load', 40);
    browser.navigate(tabId, 'https://dead.test/');
    const deadError = await dead.done.catch((e: unknown) => e);
    expect(domReadyTimeout(deadError)).toBeUndefined();
  });

  it('times out with E_TIMEOUT and rejects when the tab closes', async () => {
    const { browser, tabId, waiter } = setup();
    await expect(waiter.expect(tabId, 'load', 20).done).rejects.toMatchObject({ code: 'E_TIMEOUT' });
    const pending = waiter.expect(tabId, 'load', 1000);
    browser.removeTab(tabId);
    await expect(pending.done).rejects.toMatchObject({ code: 'E_TAB_NOT_FOUND' });
  });

  it('cancel() detaches every listener', async () => {
    const { browser, tabId, waiter } = setup();
    const before = browser.events.tabUpdated.listeners.size + browser.events.navCompleted.listeners.size;
    const pending = waiter.expect(tabId, 'load', 50);
    pending.cancel();
    expect(browser.events.tabUpdated.listeners.size + browser.events.navCompleted.listeners.size).toBe(
      before,
    );
    await settle(80); // the timeout must not fire an unhandled rejection
  });

  it('waitForState resolves at once for loaded tabs and waits for loading ones', async () => {
    const { browser, tabId, waiter } = setup();
    await waiter.waitForState(tabId, 'load', 100);
    browser.navigate(tabId, 'https://c.test/');
    const waiting = waiter.waitForState(tabId, 'load', 1000);
    browser.finishLoad(tabId);
    await waiting;
    await expect(waiter.waitForState(4242, 'load', 100)).rejects.toMatchObject({ code: 'E_TAB_NOT_FOUND' });
  });

  it('ignores a late "complete" of the initial about:blank while the real URL is pending', async () => {
    const { browser, tabId, waiter } = setup();
    const tab = browser.tabs.get(tabId) as { status?: string; pendingUrl?: string };
    tab.status = 'loading';
    tab.pendingUrl = 'https://target.test/';
    let done = false;
    const waiting = waiter.waitForState(tabId, 'load', 1000).then(() => {
      done = true;
    });
    browser.events.tabUpdated.emit(tabId, { status: 'complete' }, { ...browser.query({})[0] } as never);
    await settle();
    expect(done).toBe(false);
    delete tab.pendingUrl;
    browser.finishLoad(tabId);
    await waiting;
  });

  it('networkidle polls the in-page activity tracker after load', async () => {
    const { browser, tabId, waiter } = setup();
    const probes: unknown[][] = [];
    const quietSince = Date.now() - 600;
    browser.scriptHandler = (_f, args) => {
      probes.push(args);
      return { last: quietSince, now: Date.now() };
    };
    await waiter.waitForState(tabId, 'networkidle', 1000);
    expect(probes).toEqual([['__tabctlNetworkActivity']]);
    // Busy for good: E_TIMEOUT once the budget is spent.
    browser.scriptHandler = () => ({ last: Date.now(), now: Date.now() });
    await expect(waiter.waitForState(tabId, 'networkidle', 300)).rejects.toMatchObject({
      code: 'E_TIMEOUT',
    });
  });

  it('networkidle waits in the service worker: it ends at the deadline whatever the page does', async () => {
    const { browser, tabId, waiter } = setup();
    // The page answers late (throttled timers do not matter: the page only reports timestamps) …
    let probes = 0;
    browser.scriptHandler = () => {
      probes++;
      return { last: Date.now(), now: Date.now() };
    };
    let started = Date.now();
    expect(await waiter.networkIdle(tabId, 500, 250)).toBe(false);
    expect(Date.now() - started).toBeLessThan(400);
    expect(probes).toBeGreaterThan(1);
    // … or not at all (a hung page call, e.g. under a dialog).
    browser.scriptHandler = () => new Promise(() => undefined);
    started = Date.now();
    expect(await waiter.networkIdle(tabId, 500, 250)).toBe(false);
    expect(Date.now() - started).toBeLessThan(400);
    // Activity that stops: idle once the page has been quiet for idleMs.
    const busyUntil = Date.now() + 150;
    browser.scriptHandler = () => ({ last: Math.min(Date.now(), busyUntil), now: Date.now() });
    started = Date.now();
    expect(await waiter.networkIdle(tabId, 100, 2000)).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(240);
  });

  it('networkidle retries a probe that hit a navigation', async () => {
    const { browser, tabId, waiter } = setup();
    browser.scriptHandler = () => ({ last: 0, now: Date.now() });
    const scripting = browser.api.scripting as NonNullable<typeof browser.api.scripting>;
    const run = scripting.executeScript.bind(scripting);
    let calls = 0;
    // The first probe finds no frame (the document was replaced): E_NAVIGATION, retried.
    scripting.executeScript = ((options: never) =>
      ++calls === 1 ? Promise.resolve([]) : run(options)) as never;
    expect(await waiter.networkIdle(tabId, 100, 1000)).toBe(true);
    expect(calls).toBe(2);
  });

  it('waitForUrl matches the current or a future URL', async () => {
    const { browser, tabId, waiter } = setup();
    expect(await waiter.waitForUrl(tabId, 'a.test', 100)).toBe('https://a.test/');
    const later = waiter.waitForUrl(tabId, '*/done', 1000);
    browser.navigate(tabId, 'https://a.test/done');
    expect(await later).toBe('https://a.test/done');
    await expect(waiter.waitForUrl(tabId, '/zzz/', 20)).rejects.toMatchObject({ code: 'E_TIMEOUT' });
  });
});
