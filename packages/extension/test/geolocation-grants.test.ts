import { describe, expect, it } from 'vitest';
import type { ContentSetting } from '../src/background/browser/api.js';
import { GEOLOCATION_GRANTS_KEY } from '../src/background/devtools/geolocation-grants.js';
import { FakeBrowser, settle } from './fakes/fake-browser.js';
import { bootBackground } from './fakes/helpers.js';

/** Chromium's model: extension rules win over the user's; `clear` removes only the extension's rules. */
function fakeLocation() {
  const extension = new Map<string, string>();
  const user = new Map<string, string>();
  const api: ContentSetting = {
    set: async ({ primaryPattern, setting }) => {
      extension.set(primaryPattern, setting);
    },
    clear: async () => {
      extension.clear();
    },
  };
  const effective = (pattern: string) => extension.get(pattern) ?? user.get(pattern) ?? 'ask';
  return { api, extension, user, effective };
}

async function setup(browser?: FakeBrowser) {
  const location = fakeLocation();
  const b = browser ?? new FakeBrowser();
  b.api.contentSettings = { location: location.api };
  const h = await bootBackground({ browser: b });
  const tab = await h.ok<{ id: number }>('tab.open', { url: 'https://maps.test/' });
  return { ...h, location, tabId: tab.id };
}

const PATTERN = 'https://maps.test/*';

describe('emulate.geolocation grants are never left behind', () => {
  it('reset restores the user own setting (a block stays a block)', async () => {
    const h = await setup();
    h.location.user.set(PATTERN, 'block');
    await h.ok('emulate.geolocation', { latitude: 1, longitude: 2 });
    expect(h.location.effective(PATTERN)).toBe('allow');
    await h.ok('emulate.reset');
    expect(h.location.effective(PATTERN)).toBe('block');
    expect(h.browser.local.data.get(GEOLOCATION_GRANTS_KEY)).toEqual([]);
  });

  it('is revoked when the debugger detaches (user cancelled the infobar)', async () => {
    const h = await setup();
    await h.ok('emulate.geolocation', { latitude: 1, longitude: 2 });
    expect(h.location.effective(PATTERN)).toBe('allow');
    h.browser.attached.delete(h.tabId);
    h.browser.events.cdpDetach.emit({ tabId: h.tabId }, 'canceled_by_user');
    await settle(10);
    expect(h.location.effective(PATTERN)).toBe('ask');
  });

  it('is revoked when the tab leaves agent control', async () => {
    const h = await setup();
    await h.ok('emulate.geolocation', { latitude: 1, longitude: 2 });
    await h.container.resolve(h.TOKENS.groups).removeTab(h.tabId);
    await settle(10);
    expect(h.location.effective(PATTERN)).toBe('ask');
    expect(h.container.resolve(h.TOKENS.geolocationGrants).patterns()).toEqual([]);
  });

  it('is revoked on pause', async () => {
    const h = await setup();
    await h.ok('emulate.geolocation', { latitude: 1, longitude: 2 });
    await h.container.resolve(h.TOKENS.control).setPaused(true);
    await h.container.resolve(h.TOKENS.pauseTeardown).teardown();
    expect(h.location.effective(PATTERN)).toBe('ask');
  });

  it('stays while another agent tab of the same origin still needs it', async () => {
    const h = await setup();
    const other = await h.ok<{ id: number }>('tab.open', { url: 'https://maps.test/other' });
    await h.ok('emulate.geolocation', { latitude: 1, longitude: 2, tab: h.tabId });
    await h.ok('emulate.geolocation', { latitude: 3, longitude: 4, tab: other.id });
    await h.ok('emulate.reset', { tab: h.tabId });
    expect(h.location.effective(PATTERN)).toBe('allow');
    await h.ok('emulate.reset', { tab: other.id });
    expect(h.location.effective(PATTERN)).toBe('ask');
  });

  it('grants left by an earlier service worker are cleared at startup', async () => {
    const browser = new FakeBrowser();
    browser.local.data.set(GEOLOCATION_GRANTS_KEY, [PATTERN]);
    const location = fakeLocation();
    location.extension.set(PATTERN, 'allow');
    browser.api.contentSettings = { location: location.api };
    await bootBackground({ browser });
    await settle(10);
    expect(location.effective(PATTERN)).toBe('ask');
    expect(browser.local.data.get(GEOLOCATION_GRANTS_KEY)).toEqual([]);
  });
});
