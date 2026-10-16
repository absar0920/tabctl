import { beforeEach, describe, expect, it } from 'vitest';
import { VIRTUAL_BADGE, VIRTUAL_GROUPS_KEY, VirtualGroupProvider } from '../src/background/groups/virtual.js';
import { FakeBrowser, settle } from './fakes/fake-browser.js';

async function provider(browser: FakeBrowser) {
  const p = new VirtualGroupProvider(browser.api);
  await p.init();
  return p;
}

describe('VirtualGroupProvider', () => {
  let browser: FakeBrowser;
  beforeEach(() => {
    browser = new FakeBrowser({ nativeGroups: false });
    browser.createWindow();
  });

  it('creates extension-tracked groups and badges member tabs', async () => {
    const p = await provider(browser);
    expect(p.native).toBe(false);
    const { group, tabId } = await p.create({ title: 'Agent', color: 'purple', url: 'https://a.test/' });
    expect(group).toMatchObject({ groupId: 1, native: false, tabIds: [tabId], currentTabId: tabId });
    expect(browser.badges.get(tabId)).toBe(VIRTUAL_BADGE);
    const second = await p.create({ title: 'Two', color: 'blue' });
    expect(second.group.groupId).toBe(2);
    expect(p.defaultGroupId()).toBe(2);
  });

  it('adds tabs opened from controlled tabs and drops empty groups', async () => {
    const p = await provider(browser);
    const { group, tabId } = await p.create({ title: 'Agent', color: 'purple' });
    const child = browser.createTab({ openerTabId: tabId });
    expect(p.groupOf(child.id as number)).toBe(group.groupId);
    const unrelated = browser.createTab({});
    expect(p.groupOf(unrelated.id as number)).toBeUndefined();
    await p.removeTab(child.id as number);
    expect(browser.badges.get(child.id as number)).toBe('');
    browser.removeTab(tabId);
    expect(p.list()).toEqual([]);
  });

  it('moves a tab between groups and removes the group it emptied', async () => {
    const p = await provider(browser);
    const a = await p.create({ title: 'A', color: 'purple' });
    const b = await p.create({ title: 'B', color: 'blue' });
    await p.addTab(a.tabId, b.group.groupId);
    expect(p.get(a.group.groupId)).toBeUndefined();
    expect(p.get(b.group.groupId)?.tabIds).toEqual([b.tabId, a.tabId]);
    await expect(p.addTab(424242, b.group.groupId)).rejects.toThrow(/No tab/);
  });

  it('persists groups and prunes closed tabs on restart', async () => {
    const p1 = await provider(browser);
    const { group, tabId } = await p1.create({ title: 'A', color: 'purple' });
    const extra = browser.createTab({});
    await p1.addTab(extra.id as number, group.groupId);
    await p1.flush();
    p1.dispose();
    browser.tabs.delete(extra.id as number); // closed while the extension was not running
    const p2 = await provider(browser);
    expect(p2.get(group.groupId)?.tabIds).toEqual([tabId]);
    const next = await p2.create({ title: 'B', color: 'blue' });
    expect(next.group.groupId).toBe(group.groupId + 1);
    await p2.flush();
    expect((browser.local.data.get(VIRTUAL_GROUPS_KEY) as { nextId: number }).nextId).toBe(group.groupId + 2);
  });

  it('drops stored membership after a browser restart: reused tab ids are not adopted', async () => {
    const p1 = await provider(browser);
    const { group, tabId } = await p1.create({ title: 'A', color: 'purple' });
    const extra = browser.createTab({});
    const agentIds = [tabId, extra.id as number];
    await p1.addTab(agentIds[1] as number, group.groupId);
    await p1.flush();
    p1.dispose();
    // Browser restart: session storage is gone, the agent tabs are gone, and session restore gives the
    // user's own tabs the same (small) ids.
    browser.session.data.clear();
    for (const id of agentIds) {
      browser.tabs.delete(id);
      browser.badges.delete(id); // per-tab badges die with the tab
    }
    for (const id of agentIds) {
      const userTab = browser.createTab({ url: 'https://bank.test/' });
      browser.tabs.delete(userTab.id as number);
      browser.tabs.set(id, { ...userTab, id });
    }
    const p2 = await provider(browser);
    expect(p2.list()).toEqual([]);
    for (const id of agentIds) {
      expect(p2.groupOf(id)).toBeUndefined();
      expect(browser.badges.get(id) ?? '').not.toBe(VIRTUAL_BADGE);
    }
    // Group ids keep counting up.
    const next = await p2.create({ title: 'B', color: 'blue' });
    expect(next.group.groupId).toBe(group.groupId + 1);
    await p2.flush();
    expect(Object.keys((browser.local.data.get(VIRTUAL_GROUPS_KEY) as { groups: object }).groups)).toEqual([
      String(next.group.groupId),
    ]);
  });

  it('cannot adopt (there are no native groups) and lists no candidates', async () => {
    const p = await provider(browser);
    await expect(p.adopt()).rejects.toMatchObject({ code: 'E_UNSUPPORTED' });
    await expect(p.adoptByTitle()).rejects.toMatchObject({ code: 'E_UNSUPPORTED' });
    expect(await p.listUncontrolled()).toEqual([]);
  });

  it('updates, releases and closes', async () => {
    const p = await provider(browser);
    const { group, tabId } = await p.create({ title: 'A', color: 'purple' });
    expect(await p.update(group.groupId, { title: 'Z', collapsed: true })).toMatchObject({
      title: 'Z',
      collapsed: true,
    });
    await p.release(group.groupId);
    expect(p.groupOf(tabId)).toBeUndefined();
    expect(browser.tabs.has(tabId)).toBe(true);
    const b = await p.create({ title: 'B', color: 'blue' });
    expect(await p.close(b.group.groupId)).toBe(1);
    await settle();
    expect(browser.tabs.has(b.tabId)).toBe(false);
    await expect(p.release(999)).rejects.toMatchObject({ code: 'E_NO_GROUP' });
  });
});
