import type { BrowserEngine, Capability } from '@tabctl/protocol';
import type { BrowserApi } from '../browser/api.js';

export interface BrowserIdentity {
  name: string;
  version: string;
  engine: BrowserEngine;
}

/** Raw signals gathered from the runtime; kept separate so detection is a pure, testable function. */
export interface BrowserSignals {
  userAgent: string;
  /** `navigator.userAgentData.brands` (low entropy, Chromium only). */
  brands?: readonly { brand: string; version: string }[];
  /** `navigator.userAgentData.getHighEntropyValues(['fullVersionList'])`. */
  fullVersionList?: readonly { brand: string; version: string }[];
  /** `navigator.brave.isBrave()` resolved. */
  isBrave?: boolean;
  /** Tabs carry a `vivExtData` property in Vivaldi. */
  isVivaldi?: boolean;
  /** `browser.runtime.getBrowserInfo()` (Firefox and forks). */
  firefoxInfo?: { name: string; version: string };
}

/** Brand names as advertised in userAgentData, most specific first. */
const BRANDS: readonly [needle: string, name: string][] = [
  ['Microsoft Edge', 'Edge'],
  ['Opera GX', 'Opera GX'],
  ['Opera', 'Opera'],
  ['Brave', 'Brave'],
  ['Vivaldi', 'Vivaldi'],
  ['YaBrowser', 'Yandex'],
  ['Google Chrome', 'Chrome'],
  ['Chromium', 'Chromium'],
];

/** User-agent tokens, most specific first (Chromium forks keep "Chrome/" in their UA). */
const UA_TOKENS: readonly [RegExp, string][] = [
  [/\bEdgA?\/([\d.]+)/, 'Edge'],
  [/\bOPR\/([\d.]+)/, 'Opera'],
  [/\bVivaldi\/([\d.]+)/, 'Vivaldi'],
  [/\bYaBrowser\/([\d.]+)/, 'Yandex'],
  [/\bChromium\/([\d.]+)/, 'Chromium'],
  [/\bChrome\/([\d.]+)/, 'Chrome'],
];

const chromeVersion = (ua: string): string => /\bChrome\/([\d.]+)/.exec(ua)?.[1] ?? '';

function brandVersion(signals: BrowserSignals, needle: string): string | undefined {
  for (const list of [signals.fullVersionList, signals.brands]) {
    const hit = list?.find((b) => b.brand.includes(needle));
    if (hit) return hit.version;
  }
  return undefined;
}

/**
 * Identifies the browser from runtime signals. Order of trust: Firefox's own getBrowserInfo, then
 * explicit probes (Brave, Vivaldi hide in their UA), then userAgentData brands, then UA tokens.
 */
export function detectBrowser(signals: BrowserSignals): BrowserIdentity {
  const ua = signals.userAgent;
  if (signals.firefoxInfo) {
    return { name: signals.firefoxInfo.name, version: signals.firefoxInfo.version, engine: 'gecko' };
  }
  const firefox = /\bFirefox\/([\d.]+)/.exec(ua);
  if (firefox && !/\bChrome\//.test(ua))
    return { name: 'Firefox', version: firefox[1] ?? '', engine: 'gecko' };

  if (signals.isBrave) {
    return {
      name: 'Brave',
      version: brandVersion(signals, 'Brave') ?? chromeVersion(ua),
      engine: 'chromium',
    };
  }
  if (signals.isVivaldi) {
    const version = /\bVivaldi\/([\d.]+)/.exec(ua)?.[1] ?? chromeVersion(ua);
    return { name: 'Vivaldi', version, engine: 'chromium' };
  }
  const brands = signals.fullVersionList ?? signals.brands;
  if (brands) {
    for (const [needle, name] of BRANDS) {
      const hit = brands.find((b) => b.brand.includes(needle));
      if (hit) return { name, version: brandVersion(signals, needle) ?? hit.version, engine: 'chromium' };
    }
  }
  for (const [re, name] of UA_TOKENS) {
    const m = re.exec(ua);
    if (m) return { name, version: m[1] ?? '', engine: 'chromium' };
  }
  return { name: 'Unknown', version: '', engine: 'chromium' };
}

interface NavigatorLike {
  userAgent?: string;
  userAgentData?: {
    brands?: { brand: string; version: string }[];
    getHighEntropyValues?(
      hints: string[],
    ): Promise<{ fullVersionList?: { brand: string; version: string }[] }>;
  };
  brave?: { isBrave?(): Promise<boolean> };
}

const settle = async <T>(p: (() => Promise<T>) | undefined): Promise<T | undefined> => {
  try {
    return p ? await p() : undefined;
  } catch {
    return undefined;
  }
};

/** Collects {@link BrowserSignals} from the live environment. Every probe is optional and failure-tolerant. */
export async function collectSignals(api: BrowserApi, nav: NavigatorLike): Promise<BrowserSignals> {
  const uaData = nav.userAgentData;
  const highEntropy = uaData?.getHighEntropyValues?.bind(uaData);
  const [firefoxInfo, fullVersions, isBrave, sampleTabs] = await Promise.all([
    settle(api.runtime.getBrowserInfo?.bind(api.runtime)),
    settle(highEntropy && (() => highEntropy(['fullVersionList']))),
    settle(nav.brave?.isBrave?.bind(nav.brave)),
    settle(() => api.tabs.query({})),
  ]);
  const signals: BrowserSignals = { userAgent: nav.userAgent ?? '' };
  if (uaData?.brands) signals.brands = uaData.brands;
  if (fullVersions?.fullVersionList) signals.fullVersionList = fullVersions.fullVersionList;
  if (isBrave) signals.isBrave = true;
  if (sampleTabs?.some((t) => t.vivExtData !== undefined)) signals.isVivaldi = true;
  if (firefoxInfo) signals.firefoxInfo = { name: firefoxInfo.name, version: firefoxInfo.version };
  return signals;
}

/** Which tabctl capabilities the running browser (with the granted permissions) provides. */
export function detectCapabilities(api: BrowserApi): Capability[] {
  const caps: Capability[] = [];
  if (typeof api.debugger?.sendCommand === 'function') caps.push('debugger');
  if (typeof api.tabGroups?.query === 'function' && typeof api.tabs.group === 'function')
    caps.push('tabGroups');
  if (typeof api.scripting?.executeScript === 'function') caps.push('scripting');
  if (api.downloads) caps.push('downloads');
  if (api.cookies) caps.push('cookies');
  if (api.pageCapture) caps.push('pageCapture');
  if (api.declarativeNetRequest) caps.push('declarativeNetRequest');
  if (api.webNavigation) caps.push('webNavigation');
  return caps;
}
