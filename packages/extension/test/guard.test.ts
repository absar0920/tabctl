import { beforeEach, describe, expect, it } from 'vitest';
import { NativeGroupProvider } from '../src/background/groups/native.js';
import { GroupTabGuard } from '../src/background/tabs/guard.js';
import { FakeBrowser } from './fakes/fake-browser.js';
import { settingsFor } from './fakes/helpers.js';

describe('GroupTabGuard', () => {
  let browser: FakeBrowser;
  let groups: NativeGroupProvider;
  let guard: GroupTabGuard;

  beforeEach(async () => {
    browser = new FakeBrowser();
    browser.createWindow();
    groups = new NativeGroupProvider(browser.api, await settingsFor(browser));
    await groups.init();
    guard = new GroupTabGuard(browser.api, groups);
  });

  it('fails with E_NO_GROUP when there is no agent group', async () => {
    await expect(guard.resolve()).rejects.toMatchObject({ code: 'E_NO_GROUP' });
    expect(() => guard.group()).toThrow(expect.objectContaining({ code: 'E_NO_GROUP' }));
  });

  it('rejects uncontrolled and unknown tabs', async () => {
    await groups.create({ title: 'A', color: 'blue' });
    const outside = browser.createTab({});
    await expect(guard.resolve(outside.id)).rejects.toMatchObject({ code: 'E_TAB_NOT_CONTROLLED' });
    await expect(guard.resolve(55555)).rejects.toMatchObject({ code: 'E_TAB_NOT_FOUND' });
  });

  it('resolves explicit controlled tabs and makes them current', async () => {
    const { group, tabId } = await groups.create({ title: 'A', color: 'blue' });
    const second = browser.createTab({});
    await groups.addTab(second.id as number, group.groupId);
    expect(await guard.resolve()).toBe(tabId);
    expect(await guard.resolve(second.id)).toBe(second.id);
    expect(await guard.resolve()).toBe(second.id);
  });

  it('falls back to the active tab of the group, then its last tab', async () => {
    const { group, tabId } = await groups.create({ title: 'A', color: 'blue' });
    const second = browser.createTab({});
    await groups.addTab(second.id as number, group.groupId);
    browser.removeTab(tabId); // current tab gone
    const third = browser.createTab({});
    await groups.addTab(third.id as number, group.groupId);
    browser.activate(second.id as number);
    expect(await guard.resolve()).toBe(second.id);
    browser.removeTab(second.id as number);
    expect(await guard.resolve()).toBe(third.id);
  });

  it('validates explicit group ids', async () => {
    const { group } = await groups.create({ title: 'A', color: 'blue' });
    expect(guard.group(group.groupId)).toBe(group.groupId);
    expect(() => guard.group(1)).toThrow(expect.objectContaining({ code: 'E_NO_GROUP' }));
  });
});
