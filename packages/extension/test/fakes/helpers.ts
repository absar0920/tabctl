import type { Capability } from '@tabctl/protocol';
import { createBackgroundContainer, startBackground } from '../../src/background/container.js';
import { StaticEnvironment } from '../../src/background/env/instance.js';
import type { TabAccess } from '../../src/background/tabs/access.js';
import { TOKENS } from '../../src/background/tokens.js';
import type { Logger } from '../../src/shared/logger.js';
import { StorageSettingsStore } from '../../src/shared/settings-store.js';
import { FakeBrowser } from './fake-browser.js';

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };

/** Tab access for unit tests of page-level services that run outside agent groups. */
export const allowAllTabs: TabAccess = { assert() {}, assertControlled() {} };

export const chromeEnv = (
  caps: Capability[] = ['debugger', 'tabGroups', 'scripting', 'webNavigation', 'cookies'],
) => new StaticEnvironment({ name: 'Chrome', version: '156.0.0.0', engine: 'chromium' }, caps, '0.1.0');

export async function settingsFor(browser: FakeBrowser) {
  const store = new StorageSettingsStore(browser.api.storage);
  await store.load();
  return store;
}

/** Boots the whole background (composition root) on a fake browser; `call` goes through the dispatcher. */
export async function bootBackground(
  options: { nativeGroups?: boolean; debugger?: boolean; caps?: Capability[]; browser?: FakeBrowser } = {},
) {
  const browser =
    options.browser ??
    new FakeBrowser({
      ...(options.nativeGroups !== undefined ? { nativeGroups: options.nativeGroups } : {}),
      ...(options.debugger !== undefined ? { debugger: options.debugger } : {}),
    });
  if (browser.windows.size === 0) browser.createWindow();
  const caps =
    options.caps ??
    (options.nativeGroups === false ? (['scripting', 'webNavigation'] as Capability[]) : undefined);
  const container = createBackgroundContainer({
    api: browser.api,
    environment: chromeEnv(caps),
    logger: silentLogger,
    socketFactory: () => ({
      readyState: 0,
      send() {},
      close() {},
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
    }),
  });
  await startBackground(container);
  const dispatcher = container.resolve(TOKENS.dispatcher);
  let n = 0;
  const call = (method: string, params: Record<string, unknown> = {}, timeoutMs = 2000) =>
    dispatcher.handle({ t: 'req', id: `r${++n}`, method, params, timeoutMs });
  const ok = async <T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}) => {
    const res = await call(method, params);
    if (!res.ok) throw new Error(`${method}: ${res.error.code} ${res.error.message}`);
    return res.result as T;
  };
  return { browser, container, call, ok, TOKENS };
}
