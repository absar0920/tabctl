import type { Capability } from '@tabctl/protocol';
import { StaticEnvironment } from '../../src/background/env/instance.js';
import type { Logger } from '../../src/shared/logger.js';
import { StorageSettingsStore } from '../../src/shared/settings-store.js';
import type { FakeBrowser } from './fake-browser.js';

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };

export const chromeEnv = (
  caps: Capability[] = ['debugger', 'tabGroups', 'scripting', 'webNavigation', 'cookies'],
) => new StaticEnvironment({ name: 'Chrome', version: '156.0.0.0', engine: 'chromium' }, caps, '0.1.0');

export async function settingsFor(browser: FakeBrowser) {
  const store = new StorageSettingsStore(browser.api.storage);
  await store.load();
  return store;
}
