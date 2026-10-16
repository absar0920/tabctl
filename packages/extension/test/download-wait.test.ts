import { describe, expect, it } from 'vitest';
import type { DownloadDelta, DownloadItem } from '../src/background/browser/api.js';
import { DOWNLOAD_WAIT_LOOKBACK_MS, DownloadTracker } from '../src/background/devtools/downloads.js';
import { VirtualGroupProvider } from '../src/background/groups/virtual.js';
import { FakeBrowser, FakeEvent, settle } from './fakes/fake-browser.js';

/** A tracker over a scripted downloads API; downloads "from" the controlled tab carry its URL as referrer. */
async function setup() {
  const browser = new FakeBrowser();
  browser.createWindow();
  const groups = new VirtualGroupProvider(browser.api);
  await groups.init();
  const { tabId } = await groups.create({ title: 'A', color: 'blue', url: 'https://shop.test/orders' });
  const page = (await browser.api.tabs.get(tabId)).url as string;
  const onCreated = new FakeEvent<(item: DownloadItem) => void>();
  const onChanged = new FakeEvent<(delta: DownloadDelta) => void>();
  const items = new Map<number, DownloadItem>();
  let nextId = 1;
  browser.api.downloads = {
    download: async ({ url }) => start({ url, referrer: undefined }).id,
    search: async ({ id }) =>
      [...items.values()]
        .filter((d) => id === undefined || d.id === id)
        .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime)),
    onCreated,
    onChanged,
  };
  const start = (over: Partial<DownloadItem> = {}): DownloadItem => {
    const item: DownloadItem = {
      id: nextId++,
      url: 'https://shop.test/export.csv',
      referrer: page,
      filename: '',
      state: 'in_progress',
      bytesReceived: 0,
      totalBytes: 100,
      startTime: new Date().toISOString(),
      ...over,
    };
    items.set(item.id, item);
    onCreated.emit({ ...item });
    return item;
  };
  const finish = (item: DownloadItem, state: 'complete' | 'interrupted' = 'complete') => {
    Object.assign(item, { state, bytesReceived: 100, filename: `/dl/export-${item.id}.csv` });
    onChanged.emit({ id: item.id, state: { current: state } });
  };
  const events: { event: string; data: unknown }[] = [];
  const tracker = new DownloadTracker(browser.api, groups, {
    emit: (event, data) => events.push({ event, data }),
  });
  return { tracker, start, finish, browser, tabId, page, events };
}

describe('download.wait (DownloadTracker.waitFor)', () => {
  it('returns a download a click started just before the call, once it completes', async () => {
    const { tracker, start, finish } = await setup();
    const item = start();
    await settle(5); // attribution runs asynchronously
    const waiting = tracker.waitFor({}, 1000);
    setTimeout(() => finish(item), 20);
    await expect(waiting).resolves.toMatchObject({
      id: item.id,
      state: 'complete',
      filename: `/dl/export-${item.id}.csv`,
    });
  });

  it('waits for the next download to start when none is recent, and never returns one twice', async () => {
    const { tracker, start, finish } = await setup();
    const waiting = tracker.waitFor({}, 1000);
    await settle(20);
    const item = start();
    setTimeout(() => finish(item), 10);
    expect(await waiting).toMatchObject({ id: item.id, state: 'complete' });
    await expect(tracker.waitFor({}, 50)).rejects.toMatchObject({ code: 'E_TIMEOUT' });
    // By id it can still be read again.
    expect(await tracker.waitFor({ id: item.id }, 50)).toMatchObject({ id: item.id, state: 'complete' });
  });

  it('skips download.url downloads (the agent has their id), older ones and foreign ones', async () => {
    const { tracker, start, finish } = await setup();
    const old = start({ startTime: new Date(Date.now() - DOWNLOAD_WAIT_LOOKBACK_MS - 5000).toISOString() });
    start({ referrer: 'https://elsewhere.test/' }); // not from a controlled tab
    const viaUrl = await tracker.download({ url: 'https://shop.test/a.zip', wait: false }, 100);
    await settle(5);
    await expect(tracker.waitFor({}, 50)).rejects.toMatchObject({ code: 'E_TIMEOUT' });
    // An explicit since reaches further back.
    const since = new Date(Date.parse(old.startTime) - 1).toISOString();
    finish(old, 'interrupted');
    expect(await tracker.waitFor({ since }, 100)).toMatchObject({ id: old.id, state: 'interrupted' });
    expect(viaUrl.id).not.toBe(old.id);
  });

  it('rejects unknown ids and bad timestamps', async () => {
    const { tracker } = await setup();
    await expect(tracker.waitFor({ id: 999 }, 50)).rejects.toMatchObject({ code: 'E_BAD_REQUEST' });
    await expect(tracker.waitFor({ since: 'yesterday' }, 50)).rejects.toMatchObject({
      code: 'E_INVALID_PARAMS',
    });
  });

  it('times out while the download is still running', async () => {
    const { tracker, start } = await setup();
    start();
    await settle(5);
    await expect(tracker.waitFor({}, 60)).rejects.toMatchObject({ code: 'E_TIMEOUT' });
  });
});

describe('download attribution', () => {
  it("does not take the user's download from a page the agent also has open", async () => {
    const { tracker, start, browser, page, events } = await setup();
    // The user's own tab (outside the agent group) on the same page.
    browser.createTab({ url: page });
    const item = start({ url: 'https://shop.test/statement.pdf' });
    await settle(5);
    expect(events).toEqual([]);
    expect((await tracker.list(10)).downloads).toEqual([]);
    await expect(tracker.waitFor({ id: item.id }, 50)).rejects.toMatchObject({ code: 'E_BAD_REQUEST' });
  });

  it('takes a download whose referrer only a controlled tab has open', async () => {
    const { tracker, start, events } = await setup();
    const item = start();
    await settle(5);
    expect(events).toEqual([{ event: 'download.created', data: expect.objectContaining({ id: item.id }) }]);
    expect((await tracker.list(10)).downloads.map((d) => d.id)).toEqual([item.id]);
  });

  it('attributes a navigation-started download only when no user tab went to that URL too', async () => {
    const { tracker, start, browser, tabId, events } = await setup();
    const url = 'https://files.test/export.csv';
    browser.navigate(tabId, url); // the agent's link click turns into a download
    const ours = start({ url, referrer: undefined });
    await settle(5);
    expect(events.map((e) => e.event)).toEqual(['download.created']);
    // The user opens the same URL in their own tab: from now on such downloads are ambiguous.
    const user = browser.createTab({ url: 'https://news.test/' });
    browser.navigate(user.id as number, url);
    const theirs = start({ url, referrer: undefined });
    await settle(5);
    expect(events).toHaveLength(1);
    expect((await tracker.list(10)).downloads.map((d) => d.id)).toEqual([ours.id]);
    expect(theirs.id).not.toBe(ours.id);
  });
});
