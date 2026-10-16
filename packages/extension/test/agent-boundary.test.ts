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
