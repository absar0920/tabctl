import { describe, expect, it, vi } from 'vitest';
import { applyBootstrap, PackagedBootstrap, parseBootstrap } from '../src/background/bootstrap.js';
import type { Logger } from '../src/shared/logger.js';
import { SETTINGS_KEY } from '../src/shared/settings.js';
import { StorageSettingsStore } from '../src/shared/settings-store.js';
import { FakeBrowser } from './fakes/fake-browser.js';

const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const runtime = { getURL: (p: string) => `chrome-extension://abc/${p}` };

describe('bootstrap.json', () => {
  it('parses only the known string keys', () => {
    expect(parseBootstrap({ daemonUrl: 'ws://h:1/ext', token: 't', label: 'l', debugger: 'never' })).toEqual({
      daemonUrl: 'ws://h:1/ext',
      token: 't',
      label: 'l',
    });
    expect(parseBootstrap({ label: 3 })).toEqual({});
    expect(parseBootstrap([1])).toBeUndefined();
    expect(parseBootstrap(null)).toBeUndefined();
  });

  it('reads the packaged file and treats a missing or broken one as absent', async () => {
    const fetcher = vi.fn(async (url: string) => ({ ok: true, json: async () => ({ label: url }) }));
    expect(await new PackagedBootstrap(runtime, fetcher, logger).read()).toEqual({
      label: 'chrome-extension://abc/bootstrap.json',
    });
    const missing = new PackagedBootstrap(
      runtime,
      async () => {
        throw new TypeError('Failed to fetch');
      },
      logger,
    );
    expect(await missing.read()).toBeUndefined();
    const notOk = new PackagedBootstrap(runtime, async () => ({ ok: false, json: async () => ({}) }), logger);
    expect(await notOk.read()).toBeUndefined();
    const garbage = new PackagedBootstrap(runtime, async () => ({ ok: true, json: async () => 'x' }), logger);
    expect(await garbage.read()).toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('applies present keys over stored settings and persists them', async () => {
    const browser = new FakeBrowser();
    browser.local.data.set(SETTINGS_KEY, { label: 'old', groupTitle: 'Mine' });
    const store = new StorageSettingsStore(browser.api.storage);
    await applyBootstrap(
      { read: async () => ({ daemonUrl: 'ws://127.0.0.1:5555/ext', label: 'e2e' }) },
      store,
    );
    expect(store.get()).toMatchObject({
      daemonUrl: 'ws://127.0.0.1:5555/ext',
      label: 'e2e',
      groupTitle: 'Mine',
    });
    expect(browser.local.data.get(SETTINGS_KEY)).toMatchObject({ label: 'e2e' });
  });

  it('does not write when nothing changes or there is no file', async () => {
    const browser = new FakeBrowser();
    const store = new StorageSettingsStore(browser.api.storage);
    const update = vi.spyOn(store, 'update');
    await applyBootstrap({ read: async () => undefined }, store);
    await applyBootstrap({ read: async () => ({ label: '' }) }, store);
    expect(update).not.toHaveBeenCalled();
  });
});
