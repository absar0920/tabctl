import { describe, expect, it } from 'vitest';
import { settle } from './fakes/fake-browser.js';
import { bootBackground } from './fakes/helpers.js';

/** Page-level steps re-check agent control: tabs that left their group are never touched again. */
describe('agent control is re-checked at every page step', () => {
  it('cleanup of a CDP init script after the tab left the group does not re-attach', async () => {
    const h = await bootBackground();
    const tab = await h.ok<{ id: number }>('tab.open', { url: 'https://a.test' });
    expect(await h.ok('js.inject', { code: 'window.x = 1' })).toMatchObject({ driver: 'cdp' });
    expect(h.browser.attached.has(tab.id)).toBe(true);
    await h.container.resolve(h.TOKENS.groups).removeTab(tab.id);
    await settle(10);
    expect(h.browser.attached.has(tab.id)).toBe(false);
    const sent = h.browser.sentCommands.length;
    await settle(10);
    expect(h.browser.attached.has(tab.id)).toBe(false);
    expect(h.browser.sentCommands.length).toBe(sent);
  });

  it('page scripts and the page agent refuse tabs outside agent groups (cleanup excepted)', async () => {
    const h = await bootBackground();
    const outside = h.browser.createTab({ url: 'https://user.test' }).id as number;
    const scripts = h.container.resolve(h.TOKENS.pageScripts);
    await expect(scripts.run(outside, () => 1, [])).rejects.toMatchObject({ code: 'E_TAB_NOT_CONTROLLED' });
    expect(await scripts.run(outside, () => 2, [], { cleanup: true })).toBe(2);
    await expect(
      h.container.resolve(h.TOKENS.pageAgent).call(outside, 'info', {} as never),
    ).rejects.toMatchObject({ code: 'E_TAB_NOT_CONTROLLED' });
    expect(h.browser.injectedFiles).toEqual([]);
  });
});

describe('pausing agent control (kill switch)', () => {
  it('stops a running command at once and sends nothing more to the page', async () => {
    const h = await bootBackground();
    await h.ok('tab.open', { url: 'https://a.test' });
    h.browser.cdpHandler = (method) =>
      method === 'Runtime.evaluate' ? { result: { type: 'boolean', value: false } } : {};
    const started = Date.now();
    const running = h.call(
      'wait.function',
      { expression: 'window.ready', pollMs: 20, timeoutMs: 5000 },
      8000,
    );
    await settle(100);
    const polls = () => h.browser.sentCommands.filter((c) => c.method === 'Runtime.evaluate').length;
    expect(polls()).toBeGreaterThan(1);
    await h.container.resolve(h.TOKENS.control).setPaused(true);
    expect(await running).toMatchObject({ ok: false, error: { code: 'E_PERMISSION' } });
    expect(Date.now() - started).toBeLessThan(1000);
    const after = polls();
    await settle(100);
    expect(polls()).toBe(after);
  });

  it('tears down injected scripts, dialog policies, captures and the debugger', async () => {
    const h = await bootBackground({
      caps: ['debugger', 'tabGroups', 'scripting', 'webNavigation', 'declarativeNetRequest'],
    });
    const tab = await h.ok<{ id: number }>('tab.open', { url: 'https://a.test' });
    h.browser.cdpHandler = (method) =>
      method === 'Page.addScriptToEvaluateOnNewDocument' ? { identifier: '9' } : {};
    await h.ok('js.inject', { code: 'window.x = 1' });
    await h.ok('dialog.policy', { action: 'accept' });
    await h.ok('console.start');
    await h.ok('network.start');
    await h.ok('emulate.viewport', { width: 400, height: 300 });
    let rules: { id: number; action: { type: string }; condition: { tabIds?: number[] } }[] = [];
    h.browser.api.declarativeNetRequest = {
      getSessionRules: async () => rules as never,
      updateSessionRules: async ({ addRules = [], removeRuleIds = [] }) => {
        rules = [...rules.filter((r) => !removeRuleIds.includes(r.id)), ...(addRules as never[])];
      },
    };
    await h.ok('network.block', { patterns: ['*.mp4'] });
    expect(rules).toHaveLength(1);
    expect(h.browser.attached.has(tab.id)).toBe(true);

    await h.container.resolve(h.TOKENS.control).setPaused(true);
    await h.container.resolve(h.TOKENS.pauseTeardown).teardown();
    const methods = h.browser.sentCommands.map((c) => c.method);
    expect(methods).toContain('Page.removeScriptToEvaluateOnNewDocument');
    expect(h.browser.attached.has(tab.id)).toBe(false);
    expect(rules).toEqual([]);

    // A dialog opening now is not auto-accepted, and nothing re-attaches.
    const sent = h.browser.sentCommands.length;
    h.browser.events.cdpEvent.emit({ tabId: tab.id }, 'Page.javascriptDialogOpening', {
      type: 'confirm',
      message: 'Delete account?',
    });
    await settle(10);
    expect(h.browser.sentCommands.length).toBe(sent);
    expect(h.browser.attached.has(tab.id)).toBe(false);

    // Resuming does not bring the effects back.
    await h.container.resolve(h.TOKENS.control).setPaused(false);
    expect(await h.ok('js.uninject')).toEqual({ removed: 0 });
    expect(await h.ok('console.read')).toMatchObject({ messages: [] });
  });

  it('without the debugger: main-world init scripts and dialog hooks stop being re-installed', async () => {
    const h = await bootBackground();
    await h.container.resolve(h.TOKENS.settings).update({ debugger: 'never' });
    const tab = await h.ok<{ id: number }>('tab.open', { url: 'https://a.test' });
    const ran: string[] = [];
    h.browser.scriptHandler = (func) => {
      ran.push(func.name);
      return func.name === 'drainDialogs' ? [] : undefined;
    };
    expect(await h.ok('js.inject', { code: 'window.x = 1' })).toMatchObject({ driver: 'scripting' });
    expect(await h.ok('dialog.policy', { action: 'accept' })).toMatchObject({ driver: 'scripting' });
    const documents = h.container.resolve(h.TOKENS.documentScripts);
    expect(documents.has(tab.id, 'dialogs')).toBe(true);

    await h.container.resolve(h.TOKENS.control).setPaused(true);
    await h.container.resolve(h.TOKENS.pauseTeardown).teardown();
    expect(documents.has(tab.id, 'dialogs')).toBe(false);
    // The dialog functions were restored (cleanup runs even while paused).
    expect(ran.at(-1)).toBe('installDialogPolicy');
    ran.length = 0;
    h.browser.navigate(tab.id, 'https://a.test/next');
    await settle(10);
    expect(ran).toEqual([]);
  });
});
