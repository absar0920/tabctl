import { describe, expect, it } from 'vitest';
import { collectSignals, detectBrowser, detectCapabilities } from '../src/background/env/detect.js';
import {
  defaultLabel,
  INSTANCE_ID_KEY,
  StaticEnvironment,
  StoredInstanceInfo,
} from '../src/background/env/instance.js';
import { FakeBrowser } from './fakes/fake-browser.js';
import { settingsFor } from './fakes/helpers.js';

const CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.7000.1 Safari/537.36';
const brands = (...names: [string, string][]) => names.map(([brand, version]) => ({ brand, version }));

describe('detectBrowser', () => {
  it.each([
    [
      'Chrome',
      {
        userAgent: CHROME_UA,
        brands: brands(['Not A;Brand', '99'], ['Chromium', '156'], ['Google Chrome', '156']),
      },
      '156',
    ],
    ['Chromium', { userAgent: CHROME_UA, brands: brands(['Chromium', '156'], ['Not=A?Brand', '24']) }, '156'],
    [
      'Edge',
      {
        userAgent: `${CHROME_UA} Edg/156.0.1.2`,
        brands: brands(['Chromium', '156'], ['Microsoft Edge', '156']),
      },
      '156',
    ],
    [
      'Opera',
      { userAgent: `${CHROME_UA} OPR/120.0.0.0`, brands: brands(['Chromium', '136'], ['Opera', '120']) },
      '120',
    ],
    [
      'Brave',
      { userAgent: CHROME_UA, brands: brands(['Chromium', '156'], ['Brave', '156']), isBrave: true },
      '156',
    ],
    [
      'Vivaldi',
      {
        userAgent: CHROME_UA,
        brands: brands(['Chromium', '156'], ['Google Chrome', '156']),
        isVivaldi: true,
      },
      '156.0.7000.1',
    ],
    ['Edge', { userAgent: `${CHROME_UA} Edg/155.0.1.2` }, '155.0.1.2'],
    ['Opera', { userAgent: `${CHROME_UA} OPR/119.0.0.1` }, '119.0.0.1'],
    ['Vivaldi', { userAgent: `${CHROME_UA} Vivaldi/7.5.1` }, '7.5.1'],
    ['Chrome', { userAgent: CHROME_UA }, '156.0.7000.1'],
    [
      'Firefox',
      { userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0' },
      '140.0',
    ],
    [
      'LibreWolf',
      { userAgent: 'Firefox/140.0', firefoxInfo: { name: 'LibreWolf', version: '140.0.1' } },
      '140.0.1',
    ],
  ])('detects %s', (name, signals, version) => {
    const id = detectBrowser(signals);
    expect(id.name).toBe(name);
    expect(id.version).toBe(version);
    expect(id.engine).toBe(name === 'Firefox' || name === 'LibreWolf' ? 'gecko' : 'chromium');
  });

  it('prefers full versions from high-entropy hints', () => {
    const id = detectBrowser({
      userAgent: CHROME_UA,
      brands: brands(['Google Chrome', '156']),
      fullVersionList: brands(['Google Chrome', '156.0.7000.55']),
    });
    expect(id).toEqual({ name: 'Chrome', version: '156.0.7000.55', engine: 'chromium' });
  });

  it('collects signals from a fake environment', async () => {
    const browser = new FakeBrowser();
    browser.createWindow();
    const tab = browser.createTab({});
    (browser.tabs.get(tab.id as number) as { vivExtData?: string }).vivExtData = '{}';
    const signals = await collectSignals(browser.api, {
      userAgent: CHROME_UA,
      userAgentData: {
        brands: brands(['Chromium', '156']),
        getHighEntropyValues: async () => ({ fullVersionList: brands(['Chromium', '156.0.1']) }),
      },
      brave: { isBrave: async () => false },
    });
    expect(signals).toMatchObject({ isVivaldi: true, fullVersionList: brands(['Chromium', '156.0.1']) });
    expect(signals.isBrave).toBeUndefined();
    expect(detectBrowser(signals).name).toBe('Vivaldi');
  });
});

describe('detectCapabilities', () => {
  it('reports what the API surface provides', () => {
    expect(detectCapabilities(new FakeBrowser().api)).toEqual([
      'debugger',
      'tabGroups',
      'scripting',
      'webNavigation',
    ]);
    expect(
      detectCapabilities(new FakeBrowser({ nativeGroups: false, debugger: false, webNavigation: false }).api),
    ).toEqual(['scripting']);
  });
});

describe('StoredInstanceInfo', () => {
  it('persists a generated instance id and derives the label', async () => {
    const browser = new FakeBrowser();
    const env = new StaticEnvironment(
      { name: 'Chrome', version: '156', engine: 'chromium' },
      ['tabGroups'],
      '0.1.0',
    );
    const settings = await settingsFor(browser);
    const info = await new StoredInstanceInfo(browser.api, env, settings, () => 'abcd1234-0000').get();
    expect(info).toEqual({
      instanceId: 'abcd1234-0000',
      label: 'chrome-abcd',
      browser: { name: 'Chrome', version: '156', engine: 'chromium' },
      extensionVersion: '0.1.0',
      capabilities: ['tabGroups'],
    });
    expect(browser.local.data.get(INSTANCE_ID_KEY)).toBe('abcd1234-0000');
    await settings.update({ label: 'work' });
    const again = await new StoredInstanceInfo(browser.api, env, settings, () => 'other').get();
    expect(again).toMatchObject({ instanceId: 'abcd1234-0000', label: 'work' });
    expect(defaultLabel('Opera GX', 'ffee')).toBe('opera-gx-ffee');
    expect(env.has('tabGroups')).toBe(true);
    expect(env.has('debugger')).toBe(false);
  });
});
