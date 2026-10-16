import { describe, expect, it } from 'vitest';
import { FakeBrowser, settle } from './fakes/fake-browser.js';
import { bootBackground } from './fakes/helpers.js';

/**
 * Without the debugger nothing keeps the worker / event page alive while the daemon is away. A restarted
 * background must keep re-installing the scripting-mode hooks on navigation (SPEC js.inject: "re-applied
 * on navigation").
 */
describe('scripting-mode document scripts survive a background restart', () => {
  async function scriptingBackground(browser: FakeBrowser) {
    const h = await bootBackground({ browser });
    await h.container.resolve(h.TOKENS.settings).update({ debugger: 'never' });
    return h;
  }

  it('re-installs dialog policy, init scripts and console hook on the next navigation', async () => {
    const browser = new FakeBrowser();
    const installs: { func: string; tabId: number }[] = [];
    browser.scriptHandler = (func, _args, tabId) => {
      installs.push({ func: func.name, tabId });
      return func.name.startsWith('drain') ? [] : undefined;
    };
    const first = await scriptingBackground(browser);
    const tab = await first.ok<{ id: number }>('tab.open', { url: 'https://a.test' });
    expect(await first.ok('dialog.policy', { action: 'accept' })).toMatchObject({ driver: 'scripting' });
    expect(await first.ok('js.inject', { code: 'window.x = 1' })).toEqual({
      id: 'inj-1',
      driver: 'scripting',
    });
    expect(await first.ok('console.start')).toMatchObject({ driver: 'scripting' });
    await first.container.dispose(); // the worker is terminated

    const second = await scriptingBackground(browser);
    installs.length = 0;
    browser.events.navCommitted.emit({ tabId: tab.id, frameId: 0, url: 'https://b.test', timeStamp: 0 });
    await settle(10);
    expect(installs.map((i) => i.func).sort()).toEqual(
      ['installConsoleHook', 'installDialogPolicy', 'runInitScript'].sort(),
    );
    // The restored registrations are the services' own again: ids continue, removal works.
    expect(await second.ok('js.inject', { code: 'window.y = 1' })).toMatchObject({ id: 'inj-2' });
    expect(await second.ok('js.uninject', { id: 'inj-1' })).toEqual({ removed: 1 });
    expect(await second.ok('dialog.policy', { action: 'none' })).toEqual({ action: 'none' });
    expect(await second.ok('console.stop')).toEqual({ capturing: false });
    expect(await second.ok('js.uninject')).toEqual({ removed: 1 });
    await second.container.dispose();

    const third = await scriptingBackground(browser);
    installs.length = 0;
    browser.events.navCommitted.emit({ tabId: tab.id, frameId: 0, url: 'https://c.test', timeStamp: 0 });
    await settle(10);
    expect(installs).toEqual([]); // everything removed before the restart stays removed
    expect(await third.ok('js.uninject')).toEqual({ removed: 0 });
    await third.container.dispose();
  });

  it('drops persisted scripts of tabs that left agent control', async () => {
    const browser = new FakeBrowser();
    browser.scriptHandler = () => undefined;
    const first = await scriptingBackground(browser);
    const tab = await first.ok<{ id: number }>('tab.open', { url: 'https://a.test' });
    await first.ok('js.inject', { code: 'window.x = 1' });
    await first.container.dispose();
    await browser.api.tabs.ungroup?.(tab.id); // leaves the group while no background runs
    const installs: string[] = [];
    browser.scriptHandler = (func) => {
      installs.push(func.name);
      return undefined;
    };
    const second = await scriptingBackground(browser);
    expect(await second.container.resolve(second.TOKENS.documentScriptStore).all()).toEqual([]);
    browser.events.navCommitted.emit({ tabId: tab.id, frameId: 0, url: 'https://b.test', timeStamp: 0 });
    await settle(10);
    expect(installs).toEqual([]);
    await second.container.dispose();
  });
});
