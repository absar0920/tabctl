import { COMMANDS, type RequestFrame, type ResponseFrame } from '@tabctl/protocol';
import { beforeEach, describe, expect, it } from 'vitest';
import type { WebRequestDetails } from '../src/background/browser/api.js';
import type { SocketLike } from '../src/background/connection/connection.js';
import { createBackgroundContainer, startBackground } from '../src/background/container.js';
import { HISTORY_START_GRACE_MS } from '../src/background/handlers/tabs.js';
import { TOKENS } from '../src/background/tokens.js';
import { FakeBrowser, FakeEvent, settle } from './fakes/fake-browser.js';
import { chromeEnv, silentLogger } from './fakes/helpers.js';

const idleSocket = (): SocketLike => ({
  readyState: 0,
  send() {},
  close() {},
  onopen: null,
  onmessage: null,
  onclose: null,
  onerror: null,
});

async function boot(options: { nativeGroups?: boolean } = {}) {
  const browser = new FakeBrowser(options);
  browser.createWindow();
  const env = chromeEnv(options.nativeGroups === false ? ['scripting', 'webNavigation'] : undefined);
  const container = createBackgroundContainer({
    api: browser.api,
    environment: env,
    logger: silentLogger,
    socketFactory: idleSocket,
  });
  await startBackground(container);
  const dispatcher = container.resolve(TOKENS.dispatcher);
  let n = 0;
  const call = async (
    method: string,
    params: Record<string, unknown> = {},
    group?: string,
  ): Promise<ResponseFrame> => {
    const req: RequestFrame = {
      t: 'req',
      id: `r${++n}`,
      method,
      params,
      timeoutMs: 2000,
      ...(group ? { group } : {}),
    };
    return dispatcher.handle(req);
  };
  const ok = async <T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    group?: string,
  ) => {
    const res = await call(method, params, group);
    if (!res.ok) throw new Error(`${method}: ${res.error.code} ${res.error.message}`);
    return res.result as T;
  };
  return { browser, container, call, ok };
}

type TabInfo = {
  id: number;
  groupId: number | null;
  current: boolean;
  url: string;
  status: string;
  pinned: boolean;
  muted: boolean;
  active: boolean;
};

describe('group and tab handlers (wired through the composition root)', () => {
  let h: Awaited<ReturnType<typeof boot>>;
  beforeEach(async () => {
    h = await boot();
  });

  it('registers a handler for every extension-executed command of the registry', () => {
    const registry = h.container.resolve(TOKENS.handlerRegistry);
    const wanted = COMMANDS.filter((c) => c.executor === 'extension').map((c) => c.method);
    expect(registry.methods().sort()).toEqual(wanted.sort());
  });

  it('tab.open auto-creates the agent group, waits for load and becomes current', async () => {
    const tab = await h.ok<TabInfo>('tab.open', { url: 'example.com' });
    expect(tab).toMatchObject({ url: 'https://example.com', status: 'complete', current: true });
    expect(tab.groupId).not.toBeNull();
    const { groups } = await h.ok<{ groups: { title: string; tabs: TabInfo[]; native: boolean }[] }>(
      'group.list',
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ title: '🤖 Agent', native: true });
    const second = await h.ok<TabInfo>('tab.open', { url: 'localhost:3000', wait: 'none' });
    expect(second).toMatchObject({ groupId: tab.groupId, url: 'http://localhost:3000' });
    const info = await h.ok<TabInfo>('tab.info');
    expect(info.id).toBe(second.id);
  });

  it('tab.open fails with E_NO_GROUP when auto-create is off', async () => {
    await h.container.resolve(TOKENS.settings).update({ autoCreateGroup: false });
    expect(await h.call('tab.open', { url: 'https://a.test' })).toMatchObject({
      ok: false,
      error: { code: 'E_NO_GROUP' },
    });
  });

  it('keeps named groups (--group) apart: own group, own current tab, own tab list', async () => {
    const shop = await h.ok<TabInfo>('tab.open', { url: 'https://shop.test' }, 'shop');
    const zap = await h.ok<TabInfo>('tab.open', { url: 'https://zap.test' }, 'zap');
    expect(shop.groupId).not.toBe(zap.groupId);
    const { groups } = await h.ok<{ groups: { title: string }[] }>('group.list');
    expect(groups.map((g) => g.title).sort()).toEqual(['🤖 Agent · shop', '🤖 Agent · zap']);
    // "zap" acted last, yet "shop" still gets its own tab.
    expect((await h.ok<TabInfo>('tab.info', {}, 'shop')).id).toBe(shop.id);
    expect((await h.ok<TabInfo>('tab.info', {}, 'zap')).id).toBe(zap.id);
    const second = await h.ok<TabInfo>('tab.open', { url: 'https://shop.test/2' }, 'shop');
    expect(second.groupId).toBe(shop.groupId);
    const { tabs } = await h.ok<{ tabs: TabInfo[] }>('tab.list', {}, 'shop');
    expect(tabs.map((t) => t.id).sort()).toEqual([shop.id, second.id].sort());
    expect(await h.ok('tab.list', {}, 'nobody')).toEqual({ tabs: [] });
    expect(await h.call('tab.info', {}, 'nobody')).toMatchObject({
      ok: false,
      error: { code: 'E_NO_GROUP' },
    });
    expect(await h.call('tab.info', { tab: zap.id }, 'shop')).toMatchObject({
      ok: false,
      error: { code: 'E_TAB_NOT_CONTROLLED' },
    });
    expect(await h.call('group.create', {}, 'shop')).toMatchObject({
      ok: false,
      error: { code: 'E_INVALID_PARAMS' },
    });
    expect(await h.ok('group.create', {}, 'new')).toMatchObject({ title: '🤖 Agent · new' });
    expect(await h.ok('group.close', {}, 'zap')).toMatchObject({ closed: zap.groupId });
  });

  it('only lists controlled tabs and filters by group', async () => {
    const a = await h.ok<TabInfo>('tab.open', { url: 'https://a.test' });
    h.browser.createTab({ url: 'https://outside.test' });
    const g2 = await h.ok<{ groupId: number; tabId: number }>('group.create', {
      title: 'Two',
      url: 'https://b.test',
    });
    expect((await h.ok<{ tabs: TabInfo[] }>('tab.list')).tabs.map((t) => t.id).sort()).toEqual(
      [a.id, g2.tabId].sort(),
    );
    expect(
      (await h.ok<{ tabs: TabInfo[] }>('tab.list', { groupId: g2.groupId })).tabs.map((t) => t.id),
    ).toEqual([g2.tabId]);
    expect(await h.call('tab.list', { groupId: 31337 })).toMatchObject({
      ok: false,
      error: { code: 'E_NO_GROUP' },
    });
  });

  it('navigates, reloads, selects, activates, mutes, zooms, duplicates and closes', async () => {
    const a = await h.ok<TabInfo>('tab.open', { url: 'https://a.test' });
    const b = await h.ok<TabInfo>('tab.open', { url: 'https://b.test' });
    expect(await h.ok('tab.navigate', { url: 'https://c.test/x' })).toEqual({
      tabId: b.id,
      url: 'https://c.test/x',
      title: 'https://c.test/x',
      status: 'complete',
      navigated: true,
    });
    expect(await h.ok('tab.reload', { hard: true })).toMatchObject({
      tabId: b.id,
      url: 'https://c.test/x',
      status: 'complete',
      navigated: true,
    });
    expect(await h.ok<TabInfo>('tab.select', { tab: a.id })).toMatchObject({ id: a.id, current: true });
    expect(await h.ok<TabInfo>('tab.activate')).toMatchObject({ id: a.id, active: true });
    expect(await h.ok<TabInfo>('tab.mute')).toMatchObject({ muted: true });
    expect(await h.ok('tab.zoom', { factor: 2 })).toEqual({ factor: 2 });
    const dup = await h.ok<TabInfo>('tab.duplicate');
    expect(dup).toMatchObject({ groupId: a.groupId, current: true });
    expect(await h.ok('tab.close', { tab: dup.id })).toEqual({ closed: dup.id });
    expect(await h.ok('tab.close', { tab: b.id })).toEqual({ closed: b.id });
    expect((await h.ok<{ tabs: TabInfo[] }>('tab.list')).tabs.map((t) => t.id)).toEqual([a.id]);
  });

  it('back/forward are no-ops without history (and do not hang)', async () => {
    await h.ok('tab.open', { url: 'https://a.test' });
    h.browser.scriptHandler = () => false; // page reports no history entry
    expect(await h.ok('tab.back')).toMatchObject({ url: 'https://a.test', navigated: false });
    expect(await h.ok('tab.forward', { wait: 'none' })).toMatchObject({
      url: 'https://a.test',
      navigated: false,
    });
  });

  it('navigation results carry the HTTP status of the top-frame document when one was seen', async () => {
    await h.ok('tab.open', { url: 'https://a.test' });
    const headers = new FakeEvent<(d: WebRequestDetails) => void>();
    const none = () => new FakeEvent<(d: WebRequestDetails) => void>();
    h.browser.api.webRequest = {
      onBeforeRequest: none(),
      onCompleted: none(),
      onErrorOccurred: none(),
      onHeadersReceived: headers,
    };
    let status = 404;
    h.browser.events.navBefore.addListener((d) => {
      if (d.frameId !== 0) return;
      const base = { requestId: 'r', url: d.url, method: 'GET', tabId: d.tabId, timeStamp: Date.now() };
      // A redirect first: the final document's status wins. Subresources do not count.
      headers.emit({ ...base, type: 'main_frame', statusCode: 302 });
      headers.emit({ ...base, type: 'main_frame', statusCode: status });
      headers.emit({ ...base, type: 'image', statusCode: 500 });
    });
    expect(await h.ok('tab.navigate', { url: 'https://a.test/item/999' })).toMatchObject({
      url: 'https://a.test/item/999',
      navigated: true,
      httpStatus: 404,
    });
    status = 200;
    expect(await h.ok('tab.reload')).toMatchObject({ navigated: true, httpStatus: 200 });
    // Without a wait there is no waiter to see the response.
    expect(await h.ok('tab.navigate', { url: 'https://a.test/b', wait: 'none' })).not.toHaveProperty(
      'httpStatus',
    );
    expect(headers.listeners.size).toBe(0);
  });

  it('a page whose DOM is ready but never fires load is returned with a warning, not E_TIMEOUT', async () => {
    const { id } = await h.ok<{ id: number }>('tab.open', { url: 'https://a.test' });
    const finish = h.browser.finishLoad.bind(h.browser);
    // A heavy app: its DOM is parsed, but some resource keeps the load event from ever firing.
    h.browser.finishLoad = (tabId: number, title?: string) => {
      const tab = h.browser.query({}).find((t) => t.id === tabId);
      if (!tab?.url?.includes('heavy')) return finish(tabId, title);
      const nav = { tabId, frameId: 0, url: tab.url, timeStamp: Date.now() };
      h.browser.events.navCommitted.emit(nav);
      h.browser.events.navDcl.emit(nav);
    };
    const result = await h.ok('tab.navigate', { tab: id, url: 'https://heavy.test/' });
    expect(result).toMatchObject({
      url: 'https://heavy.test/',
      navigated: true,
      warning: expect.stringMatching(/reached "domcontentloaded"/),
    });
    // With nothing parsed by the deadline it is still a timeout.
    h.browser.finishLoad = () => {};
    const dead = await h.call('tab.navigate', { tab: id, url: 'https://dead.test/' });
    expect(dead.ok ? undefined : dead.error).toMatchObject({
      code: 'E_TIMEOUT',
      hint: expect.stringMatching(/--wait domcontentloaded/),
    });
  });

  it("back/forward return when the browser's goBack is a silent no-op (Firefox without an entry)", async () => {
    await h.ok('tab.open', { url: 'https://a.test' });
    h.browser.api.tabs.goBack = async () => {};
    h.browser.api.tabs.goForward = async () => {};
    const started = Date.now();
    expect(await h.ok('tab.back')).toMatchObject({ url: 'https://a.test', navigated: false });
    expect(Date.now() - started).toBeLessThan(HISTORY_START_GRACE_MS + 1_000);
    // A traversal that does start is awaited to its load as usual.
    h.browser.api.tabs.goForward = async (id) => {
      h.browser.navigate(id, 'https://a.test/next');
    };
    expect(await h.ok('tab.forward')).toMatchObject({ url: 'https://a.test/next', navigated: true });
    // Also without waiting for the load: navigated tells a traversal from a no-op.
    h.browser.api.tabs.goBack = async (id) => {
      h.browser.navigate(id, 'https://a.test');
    };
    expect(await h.ok('tab.back', { wait: 'none' })).toMatchObject({ navigated: true });
  });

  it('tab.wait checks url pattern and load state', async () => {
    await h.ok('tab.open', { url: 'https://a.test/dashboard' });
    const res = await h.ok<{ url: string; waitedMs: number }>('tab.wait', { url: '*/dashboard' });
    expect(res.url).toBe('https://a.test/dashboard');
    expect(await h.call('tab.wait', { url: 'nomatch', timeoutMs: 10 })).toMatchObject({
      ok: false,
      error: { code: 'E_TIMEOUT' },
    });
  });

  it('refuses to pin tabs of native groups but unpins', async () => {
    await h.ok('tab.open', { url: 'https://a.test' });
    expect(await h.call('tab.pin')).toMatchObject({ ok: false, error: { code: 'E_UNSUPPORTED' } });
    expect(await h.ok<TabInfo>('tab.pin', { pinned: false })).toMatchObject({ pinned: false });
  });

  it('group.update / release / adopt / close', async () => {
    const created = await h.ok<{ groupId: number; tabId: number; native: boolean }>('group.create', {
      title: 'Work',
      color: 'green',
    });
    expect(created.native).toBe(true);
    expect(await h.ok('group.update', { title: 'Work 2', collapsed: true })).toEqual({
      groupId: created.groupId,
      title: 'Work 2',
      color: 'green',
      collapsed: true,
    });
    expect(await h.ok('group.release')).toEqual({ released: created.groupId });
    expect(await h.call('tab.info', { tab: created.tabId })).toMatchObject({
      ok: false,
      error: { code: 'E_TAB_NOT_CONTROLLED' },
    });
    const { uncontrolled } = await h.ok<{ uncontrolled: { groupId: number }[] }>('group.list', { all: true });
    expect(uncontrolled.map((g) => g.groupId)).toEqual([created.groupId]);
    expect(await h.ok('group.adoptByTitle', { title: 'WORK 2' })).toMatchObject({ groupId: created.groupId });
    expect(await h.ok('group.close')).toEqual({ closed: created.groupId, tabs: 1 });
    expect(await h.call('group.release')).toMatchObject({ ok: false, error: { code: 'E_NO_GROUP' } });
  });

  it('emits protocol events for controlled tabs through the connection', async () => {
    const sent: { event: string; data: unknown }[] = [];
    const conn = h.container.resolve(TOKENS.connection);
    // The forwarder calls sink.emit on the connection; capture it (the fake socket never connects).
    (conn as unknown as { emit: (event: string, data: unknown) => void }).emit = (event, data) =>
      sent.push({ event, data });
    const tab = await h.ok<TabInfo>('tab.open', { url: 'https://a.test' });
    await h.ok('tab.navigate', { url: 'https://b.test' });
    await settle();
    expect(sent.map((s) => s.event)).toEqual(
      expect.arrayContaining(['group.created', 'tab.created', 'tab.updated', 'tab.navigated']),
    );
    // Every tab event names its tab as `tabId` (tab info payloads keep `id` too).
    for (const s of sent.filter((e) => e.event.startsWith('tab.'))) {
      expect(s.data, s.event).toMatchObject({ tabId: tab.id });
    }
    await h.ok('tab.close', { tab: tab.id });
    expect(sent.map((s) => s.event)).toEqual(expect.arrayContaining(['tab.removed', 'group.released']));
    h.browser.createTab({ url: 'https://uncontrolled.test' });
    await settle();
    expect(sent.some((s) => JSON.stringify(s.data).includes('uncontrolled.test'))).toBe(false);
  });
});

describe('virtual groups end to end', () => {
  it('opens tabs in a virtual group on browsers without tab groups', async () => {
    const h = await boot({ nativeGroups: false });
    const tab = await h.ok<TabInfo>('tab.open', { url: 'https://a.test' });
    expect(tab.groupId).toBe(1);
    expect(h.browser.badges.get(tab.id)).toBe('AI');
    expect(await h.ok<TabInfo>('tab.pin')).toMatchObject({ pinned: true });
    expect(await h.call('group.adopt', { groupId: 1 })).toMatchObject({
      ok: false,
      error: { code: 'E_UNSUPPORTED' },
    });
  });
});
