import { describe, expect, it, vi } from 'vitest';
import { StoredControlState } from '../src/background/control.js';
import {
  DEFAULT_SETTINGS,
  isValidDaemonUrl,
  normalizeSettings,
  SETTINGS_KEY,
} from '../src/shared/settings.js';
import { StorageSettingsStore } from '../src/shared/settings-store.js';
import { FakeBrowser } from './fakes/fake-browser.js';

describe('settings', () => {
  it('normalizes partial and invalid input to defaults', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(
      normalizeSettings({
        daemonUrl: 'http://x',
        groupColor: 'black',
        debugger: 'sometimes',
        groupTitle: '  ',
        label: ' me ',
      }),
    ).toEqual({ ...DEFAULT_SETTINGS, label: 'me' });
    expect(
      normalizeSettings({
        daemonUrl: 'wss://h:1/ext',
        autoCreateGroup: false,
        debugger: 'never',
        allowJsEvaluation: false,
      }),
    ).toMatchObject({
      daemonUrl: 'wss://h:1/ext',
      autoCreateGroup: false,
      debugger: 'never',
      allowJsEvaluation: false,
    });
    expect(DEFAULT_SETTINGS.allowJsEvaluation).toBe(true);
    expect(normalizeSettings({ allowJsEvaluation: 'no' }).allowJsEvaluation).toBe(true);
    expect(isValidDaemonUrl('ws://127.0.0.1:47321/ext')).toBe(true);
    expect(isValidDaemonUrl('nope')).toBe(false);
  });

  it('store loads, updates and observes changes made by other pages', async () => {
    const browser = new FakeBrowser();
    browser.local.data.set(SETTINGS_KEY, { label: 'stored' });
    const store = new StorageSettingsStore(browser.api.storage);
    expect((await store.load()).label).toBe('stored');
    const listener = vi.fn();
    store.onChange(listener);
    await store.update({ token: 't' });
    expect(store.get().token).toBe('t');
    expect(listener).toHaveBeenCalledTimes(1);
    // another extension page writes storage directly
    await browser.local.set({ [SETTINGS_KEY]: { ...store.get(), label: 'from-options' } });
    expect(store.get().label).toBe('from-options');
    expect(listener).toHaveBeenCalledTimes(2);
    // no-op writes do not notify
    await browser.local.set({ [SETTINGS_KEY]: store.get() });
    expect(listener).toHaveBeenCalledTimes(2);
    expect((await store.load()).label).toBe('from-options');
    store.dispose();
  });

  it('a change arriving while loading wins over the initial read', async () => {
    const browser = new FakeBrowser();
    const store = new StorageSettingsStore(browser.api.storage);
    const loading = store.load();
    browser.events.storageChanged.emit({ [SETTINGS_KEY]: { newValue: { label: 'fresh' } } }, 'local');
    expect((await loading).label).toBe('fresh');
  });
});

describe('StoredControlState', () => {
  it('persists the pause switch and notifies', async () => {
    const browser = new FakeBrowser();
    const control = new StoredControlState(browser.local);
    await control.load();
    const seen: boolean[] = [];
    control.onChange((p) => seen.push(p));
    await control.setPaused(true);
    await control.setPaused(true);
    const reloaded = new StoredControlState(browser.local);
    await reloaded.load();
    expect(reloaded.isPaused()).toBe(true);
    expect(seen).toEqual([true]);
  });
});
