import { beforeEach, describe, expect, it } from 'vitest';
import { NATIVE_GROUPS_KEY, NativeGroupProvider } from '../src/background/groups/native.js';
import type { GroupEvent } from '../src/background/groups/provider.js';
import { FakeBrowser, settle } from './fakes/fake-browser.js';
import { settingsFor } from './fakes/helpers.js';

async function provider(browser: FakeBrowser) {
  const p = new NativeGroupProvider(browser.api, await settingsFor(browser));
  await p.init();
  return p;
}

describe('NativeGroupProvider', () => {
  let browser: FakeBrowser;
  beforeEach(() => {
    browser = new FakeBrowser();
    browser.createWindow();
  });

  it('creates a native group with a new tab, persists ownership and emits events', async () => {
    const p = await provider(browser);
    const events: GroupEvent[] = [];
    p.onEvent((e) => events.push(e));
    const { group, tabId } = await p.create({ title: 'Agent', color: 'blue', url: 'https://a.test/' });
    expect(group).toMatchObject({
      title: 'Agent',
      color: 'blue',
      native: true,
      tabIds: [tabId],
      currentTabId: tabId,
    });
    expect(browser.groups.get(group.groupId)).toMatchObject({ title: 'Agent', color: 'blue' });
    expect(p.groupOf(tabId)).toBe(group.groupId);
    expect(p.defaultGroupId()).toBe(group.groupId);
    expect(events.map((e) => e.type)).toEqual(['group.created', 'tab.added']);
    await p.flush();
    const stored = browser.local.data.get(NATIVE_GROUPS_KEY) as Record<string, { title: string }>;
    expect(stored[String(group.groupId)]).toMatchObject({ title: 'Agent', color: 'blue' });
  });

  it('groups an existing tab (popup "from current tab")', async () => {
    const p = await provider(browser);
    const tab = browser.createTab({ url: 'https://x.test/' });
    const { group, tabId } = await p.create({ title: 'Agent', color: 'purple', tabId: tab.id as number });
    expect(tabId).toBe(tab.id);
    expect(browser.tabs.get(tabId)?.groupId).toBe(group.groupId);
  });

  it('tracks tabs joining and leaving through browser events', async () => {
    const p = await provider(browser);
    const { group, tabId } = await p.create({ title: 'Agent', color: 'blue' });
    const other = browser.createTab({ url: 'https://o.test/' });
    browser.setGroup(other.id as number, group.groupId); // user drags a tab in
    expect(p.groupOf(other.id as number)).toBe(group.groupId);
    browser.setGroup(other.id as number, -1); // and out again
    expect(p.groupOf(other.id as number)).toBeUndefined();
    // a tab opened from a grouped tab arrives already grouped
    const child = browser.createTab({ url: 'https://c.test/', groupId: group.groupId });
    expect(p.groupOf(child.id as number)).toBe(group.groupId);
    browser.removeTab(tabId);
    expect(p.groupOf(tabId)).toBeUndefined();
    expect(p.get(group.groupId)?.tabIds).toEqual([child.id]);
  });

  it('drops the group when its last tab closes', async () => {
    const p = await provider(browser);
    const { group, tabId } = await p.create({ title: 'Agent', color: 'blue' });
    const events: string[] = [];
    p.onEvent((e) => events.push(e.type));
    browser.removeTab(tabId);
    expect(p.list()).toEqual([]);
    expect(p.defaultGroupId()).toBeUndefined();
    expect(events).toContain('group.released');
    expect(p.get(group.groupId)).toBeUndefined();
  });

  it('release keeps tabs open but uncontrolled; close removes them', async () => {
    const p = await provider(browser);
    const a = await p.create({ title: 'A', color: 'blue' });
    await p.release(a.group.groupId);
    expect(browser.tabs.has(a.tabId)).toBe(true);
    expect(p.groupOf(a.tabId)).toBeUndefined();
    expect((await p.listUncontrolled()).map((g) => g.groupId)).toEqual([a.group.groupId]);

    const b = await p.create({ title: 'B', color: 'red' });
    const extra = browser.createTab({});
    await p.addTab(extra.id as number, b.group.groupId);
    expect(await p.close(b.group.groupId)).toBe(2);
    expect(browser.tabs.has(b.tabId)).toBe(false);
    expect(browser.tabs.has(extra.id as number)).toBe(false);
  });

  it('adopts groups by id and by case-insensitive title', async () => {
    const p = await provider(browser);
    const t1 = browser.createTab({});
    const t2 = browser.createTab({});
    const user = browser.userGroup('Shopping', [t1.id as number, t2.id as number]);
    const adopted = await p.adoptByTitle('shopping');
    expect(adopted).toMatchObject({ groupId: user.id, title: 'Shopping', tabIds: [t1.id, t2.id] });
    await p.release(user.id);
    await expect(p.adopt(user.id)).resolves.toMatchObject({ groupId: user.id });
    await expect(p.adopt(999)).rejects.toMatchObject({ code: 'E_NO_GROUP' });
    await expect(p.adoptByTitle('nope')).rejects.toMatchObject({ code: 'E_NO_GROUP' });
  });

  it('updates title/color/collapsed and follows user renames', async () => {
    const p = await provider(browser);
    const { group } = await p.create({ title: 'A', color: 'blue' });
    const updated = await p.update(group.groupId, { title: 'B', collapsed: true });
    expect(updated).toMatchObject({ title: 'B', color: 'blue', collapsed: true });
    await browser.api.tabGroups?.update(group.groupId, { color: 'green' });
    expect(p.get(group.groupId)?.color).toBe('green');
    await expect(p.update(12345, { title: 'x' })).rejects.toMatchObject({ code: 'E_NO_GROUP' });
  });

  it('removeTab ungroups the tab', async () => {
    const p = await provider(browser);
    const { tabId } = await p.create({ title: 'A', color: 'blue' });
    const second = browser.createTab({});
    const { group } = await p.create({ title: 'B', color: 'red', tabId: second.id as number });
    await p.removeTab(second.id as number);
    expect(browser.tabs.get(second.id as number)?.groupId).toBe(-1);
    expect(p.get(group.groupId)).toBeUndefined();
    expect(p.groupOf(tabId)).toBeDefined();
  });

  it('tracks the current tab and most recently used group', async () => {
    const p = await provider(browser);
    const a = await p.create({ title: 'A', color: 'blue' });
    const b = await p.create({ title: 'B', color: 'red' });
    expect(p.defaultGroupId()).toBe(b.group.groupId);
    const extra = browser.createTab({});
    await p.addTab(extra.id as number, a.group.groupId);
    p.touch(extra.id as number);
    expect(p.defaultGroupId()).toBe(a.group.groupId);
    expect(p.currentTab(a.group.groupId)).toBe(extra.id);
    browser.removeTab(extra.id as number);
    // The previously current tab takes over when the current one closes.
    expect(p.currentTab(a.group.groupId)).toBe(a.tabId);
    browser.removeTab(a.tabId);
    expect(p.currentTab(a.group.groupId)).toBeUndefined();
  });

  it('restores ownership and current tab after a service-worker restart', async () => {
    const p1 = await provider(browser);
    const { group, tabId } = await p1.create({ title: 'Agent', color: 'blue' });
    const extra = browser.createTab({});
    await p1.addTab(extra.id as number, group.groupId);
    p1.touch(extra.id as number);
    await p1.flush();
    p1.dispose();
    const p2 = await provider(browser);
    expect(p2.get(group.groupId)?.tabIds.sort()).toEqual([tabId, extra.id].sort());
    expect(p2.currentTab(group.groupId)).toBe(extra.id);
    expect(p2.defaultGroupId()).toBe(group.groupId);
  });

  it('recovers groups after a browser restart by title, never re-adopting released groups', async () => {
    // Persisted records from a previous session whose group ids no longer exist.
    browser.local.data.set(NATIVE_GROUPS_KEY, {
      '1': { title: 'Research', color: 'blue', windowId: 1, createdAt: 10 },
      '2': { title: '🤖 Agent', color: 'purple', windowId: 1, createdAt: 20 },
    });
    const t = (n: number) => Array.from({ length: n }, () => browser.createTab({}).id as number);
    const research = browser.userGroup('Research', t(1));
    const agent = browser.userGroup('🤖 Agent 2', t(1)); // renamed → prefix match
    const unrelated = browser.userGroup('🤖 Agent', t(1)); // only one prefix record left after the match above
    const p = await provider(browser);
    const ids = p.list().map((g) => g.groupId);
    expect(ids).toContain(research.id);
    expect(ids.length).toBe(2);
    expect(ids.includes(agent.id) !== ids.includes(unrelated.id)).toBe(true);
    expect(p.get(research.id)?.createdAt).toBe(10);
    await p.flush();
    // Stale ids were replaced by the live ones.
    expect(Object.keys(browser.local.data.get(NATIVE_GROUPS_KEY) as object).sort()).toEqual(
      ids.map(String).sort(),
    );

    // A released group is not in the records any more, so a restart does not re-adopt it.
    await p.release(research.id);
    await p.flush();
    p.dispose();
    const p2 = await provider(browser);
    expect(p2.get(research.id)).toBeUndefined();
  });

  it('follows tab replacement (prerender/discard swaps)', async () => {
    const p = await provider(browser);
    const { group, tabId } = await p.create({ title: 'A', color: 'blue' });
    browser.replaceTab(tabId, 9999);
    await settle();
    expect(p.groupOf(tabId)).toBeUndefined();
    expect(p.groupOf(9999)).toBe(group.groupId);
    expect(p.currentTab(group.groupId)).toBe(9999);
  });
});
