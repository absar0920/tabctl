import { describe, expect, it } from 'vitest';
import type { SocketLike } from '../src/background/connection/connection.js';
import { createBackgroundContainer, startBackground } from '../src/background/container.js';
import { TOKENS } from '../src/background/tokens.js';
import type { UiStatus } from '../src/shared/messages.js';
import { sendUi } from '../src/shared/ui-client.js';
import { FakeBrowser } from './fakes/fake-browser.js';
import { chromeEnv, silentLogger } from './fakes/helpers.js';

async function boot() {
  const browser = new FakeBrowser();
  browser.createWindow();
  const socket: SocketLike = {
    readyState: 0,
    send() {},
    close() {},
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  const container = createBackgroundContainer({
    api: browser.api,
    environment: chromeEnv(),
    logger: silentLogger,
    socketFactory: () => socket,
  });
  await startBackground(container);
  const ui = container.resolve(TOKENS.ui);
  browser.api.runtime.onMessage.addListener((m, s, r) => ui.receive(m, s, r));
  return { browser, container };
}

describe('UiBridge (popup/options ↔ background)', () => {
  it('reports status and runs popup actions', async () => {
    const { browser, container } = await boot();
    const tab = browser.createTab({ url: 'https://user.test' });
    const tabId = tab.id as number;
    let status = await sendUi<UiStatus>(browser.api, { type: 'status', tabId });
    expect(status).toMatchObject({
      paused: false,
      nativeGroups: true,
      groups: [],
      tab: { tabId, groupId: null },
      connection: { state: 'connecting', url: 'ws://127.0.0.1:47321/ext' },
      instance: { browser: { name: 'Chrome' }, extensionVersion: '0.1.0' },
    });

    const created = await sendUi<{ groupId: number }>(browser.api, { type: 'createGroup', tabId });
    status = await sendUi<UiStatus>(browser.api, { type: 'status', tabId });
    expect(status.tab?.groupId).toBe(created.groupId);
    expect(status.groups).toEqual([
      { groupId: created.groupId, title: '🤖 Agent', color: 'purple', tabCount: 1, native: true },
    ]);

    const other = browser.createTab({});
    await sendUi(browser.api, { type: 'addTab', tabId: other.id as number });
    expect(container.resolve(TOKENS.groups).groupOf(other.id as number)).toBe(created.groupId);
    await sendUi(browser.api, { type: 'removeTab', tabId: other.id as number });
    expect(container.resolve(TOKENS.groups).groupOf(other.id as number)).toBeUndefined();

    await sendUi(browser.api, { type: 'setPaused', paused: true });
    expect((await sendUi<UiStatus>(browser.api, { type: 'status' })).paused).toBe(true);
    const res = await container.resolve(TOKENS.dispatcher).handle({ t: 'req', id: '1', method: 'tab.list' });
    expect(res).toMatchObject({ ok: false, error: { code: 'E_PERMISSION' } });
    await sendUi(browser.api, { type: 'setPaused', paused: false });

    await sendUi(browser.api, { type: 'releaseGroup' });
    expect((await sendUi<UiStatus>(browser.api, { type: 'status' })).groups).toEqual([]);
    await expect(sendUi(browser.api, { type: 'releaseGroup' })).rejects.toThrow(/no agent group/);

    // "Add this tab" without any group creates one from the tab
    const added = await sendUi<{ groupId: number }>(browser.api, { type: 'addTab', tabId });
    expect(container.resolve(TOKENS.groups).groupOf(tabId)).toBe(added.groupId);
    const newGroup = await sendUi<{ groupId: number; tabId: number }>(browser.api, { type: 'createGroup' });
    expect(browser.tabs.get(newGroup.tabId)?.active).toBe(true);
    expect(await sendUi(browser.api, { type: 'reconnect' })).toMatchObject({ state: 'connecting' });
  });

  it('ignores foreign messages and rejects content scripts', async () => {
    const { container } = await boot();
    const ui = container.resolve(TOKENS.ui);
    expect(ui.receive({ hello: 1 }, { id: 'fake-extension-id' }, () => {})).toBeUndefined();
    let answer: unknown;
    ui.receive(
      { tag: 'tabctl-ui', request: { type: 'status' } },
      { id: 'fake-extension-id', url: 'https://evil.test/', tab: { id: 1 } as never },
      (r) => {
        answer = r;
      },
    );
    expect(answer).toEqual({ ok: false, error: 'forbidden' });
  });
});
