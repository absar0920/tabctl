import { DEVICES, type DeviceName, TabctlError } from '@tabctl/protocol';
import type { BrowserApi } from '../browser/api.js';
import type { CdpSessions } from '../drivers/cdp-sessions.js';
import type { GroupProvider } from '../groups/provider.js';
import type { CdpDomains } from './cdp-domains.js';

/** True for IANA timezone ids known to the JS engine. */
export function isValidTimezone(timezoneId: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezoneId });
    return true;
  } catch {
    return false;
  }
}

/** Content-settings pattern of a page's origin (`http://127.0.0.1:8080/*`), or undefined (about:, file:). */
export function originPattern(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) ? `${parsed.protocol}//${parsed.host}/*` : undefined;
  } catch {
    return undefined;
  }
}

interface TabEmulation {
  releaseHold: () => void;
  /** Origin patterns granted the geolocation permission for this tab (reverted on reset). */
  geolocationGrants?: Set<string>;
  originalUserAgent?: string;
  releaseNetwork?: () => Promise<void>;
}

export interface MediaOverrides {
  colorScheme?: string;
  media?: string;
  reducedMotion?: string;
}

/**
 * Device emulation through CDP `Emulation.*` (SPEC emulate.*). Overrides only live as long as the
 * debugger session, so the session is held while any override is active; `reset` clears every
 * override and lets the debugger detach again.
 */
export class EmulationService {
  readonly #tabs = new Map<number, TabEmulation>();

  constructor(
    private readonly api: Pick<BrowserApi, 'tabs' | 'contentSettings'>,
    private readonly sessions: CdpSessions,
    private readonly domains: CdpDomains,
    groups: GroupProvider,
  ) {
    sessions.onDetach(({ tabId }) => this.#tabs.delete(tabId));
    groups.onEvent((event) => {
      if (event.type === 'tab.removed') this.#tabs.get(event.tabId)?.releaseHold();
    });
  }

  async viewport(
    tabId: number,
    p: { width: number; height: number; deviceScaleFactor: number; mobile: boolean },
  ) {
    await this.#send(tabId, 'Emulation.setDeviceMetricsOverride', {
      width: p.width,
      height: p.height,
      deviceScaleFactor: p.deviceScaleFactor,
      mobile: p.mobile,
    });
    return { width: p.width, height: p.height, deviceScaleFactor: p.deviceScaleFactor, mobile: p.mobile };
  }

  async userAgent(tabId: number, ua: string) {
    const state = await this.#state(tabId);
    if (state.originalUserAgent === undefined) {
      const { result } = await this.sessions.send<{ result: { value?: string } }>(tabId, 'Runtime.evaluate', {
        expression: 'navigator.userAgent',
        returnByValue: true,
      });
      state.originalUserAgent = result.value ?? '';
    }
    await this.#send(tabId, 'Emulation.setUserAgentOverride', { userAgent: ua });
    return { ua };
  }

  async device(tabId: number, name: DeviceName) {
    const preset = DEVICES[name];
    await this.viewport(tabId, preset);
    await this.userAgent(tabId, preset.userAgent);
    await this.#send(tabId, 'Emulation.setTouchEmulationEnabled', {
      enabled: preset.touch,
      ...(preset.touch ? { maxTouchPoints: 5 } : {}),
    });
    return { name, ...preset };
  }

  async media(tabId: number, p: MediaOverrides) {
    const features = [
      { name: 'prefers-color-scheme', value: p.colorScheme ?? '' },
      { name: 'prefers-reduced-motion', value: p.reducedMotion ?? '' },
    ];
    await this.#send(tabId, 'Emulation.setEmulatedMedia', { media: p.media ?? '', features });
    const result: MediaOverrides = {};
    if (p.colorScheme) result.colorScheme = p.colorScheme;
    if (p.media) result.media = p.media;
    if (p.reducedMotion) result.reducedMotion = p.reducedMotion;
    return result;
  }

  async geolocation(tabId: number, p: { latitude: number; longitude: number; accuracy: number }) {
    await this.#send(tabId, 'Emulation.setGeolocationOverride', p);
    // Grant the permission for the tab's origin so the page gets the position instead of a prompt
    // (headless browsers deny prompts). Tab debuggers cannot use CDP Browser.grantPermissions.
    const location = this.api.contentSettings?.location;
    const pattern = originPattern((await this.api.tabs.get(tabId)).url);
    if (location && pattern) {
      await location.set({ primaryPattern: pattern, setting: 'allow' });
      const state = await this.#state(tabId);
      state.geolocationGrants ??= new Set();
      state.geolocationGrants.add(pattern);
    }
    return { latitude: p.latitude, longitude: p.longitude, accuracy: p.accuracy };
  }

  async timezone(tabId: number, timezoneId: string) {
    const invalid = () =>
      new TabctlError('E_INVALID_PARAMS', `Invalid timezone "${timezoneId}".`, {
        hint: 'Use an IANA id such as Europe/Paris or America/New_York.',
      });
    // Chromium silently ignores unknown ids, so validate with the engine's own ICU data first.
    if (!isValidTimezone(timezoneId)) throw invalid();
    try {
      await this.#send(tabId, 'Emulation.setTimezoneOverride', { timezoneId });
    } catch (error) {
      if (/invalid timezone/i.test((error as Error).message)) throw invalid();
      throw error;
    }
    return { timezoneId };
  }

  async offline(tabId: number, offline: boolean) {
    const state = await this.#state(tabId);
    if (offline && !state.releaseNetwork) state.releaseNetwork = await this.domains.enable(tabId, 'Network');
    await this.sessions.send(tabId, 'Network.emulateNetworkConditions', {
      offline,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    if (!offline && state.releaseNetwork) {
      await state.releaseNetwork();
      delete state.releaseNetwork;
    }
    return { offline };
  }

  async reset(tabId: number) {
    const state = this.#tabs.get(tabId);
    if (!state) return { reset: true as const };
    const send = (method: string, params?: object) =>
      this.sessions.send(tabId, method, params).catch(() => undefined);
    await Promise.all([
      send('Emulation.clearDeviceMetricsOverride'),
      send('Emulation.setTouchEmulationEnabled', { enabled: false }),
      send('Emulation.setEmulatedMedia', { media: '', features: [] }),
      send('Emulation.clearGeolocationOverride'),
      send('Emulation.setTimezoneOverride', { timezoneId: '' }),
      state.originalUserAgent !== undefined
        ? send('Emulation.setUserAgentOverride', { userAgent: state.originalUserAgent })
        : undefined,
    ]);
    if (state.releaseNetwork) {
      await send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
    }
    await this.#release(tabId, state);
    return { reset: true as const };
  }

  /**
   * Drops every override's bookkeeping without CDP commands (pause: the debugger is detached next,
   * which clears the overrides) and reverts the browser-wide geolocation grants.
   */
  async releaseAll(): Promise<void> {
    await Promise.all([...this.#tabs].map(([tabId, state]) => this.#release(tabId, state)));
  }

  async #release(tabId: number, state: TabEmulation): Promise<void> {
    if (this.#tabs.get(tabId) === state) this.#tabs.delete(tabId);
    await state.releaseNetwork?.().catch(() => undefined);
    delete state.releaseNetwork;
    for (const pattern of state.geolocationGrants ?? []) {
      await this.api.contentSettings?.location
        ?.set({ primaryPattern: pattern, setting: 'ask' })
        .catch(() => undefined);
    }
    state.geolocationGrants?.clear();
    state.releaseHold();
  }

  async #state(tabId: number): Promise<TabEmulation> {
    let state = this.#tabs.get(tabId);
    if (!state) {
      state = { releaseHold: await this.sessions.hold(tabId) };
      this.#tabs.set(tabId, state);
    }
    return state;
  }

  async #send(tabId: number, method: string, params: object): Promise<void> {
    await this.#state(tabId);
    await this.sessions.send(tabId, method, params);
  }
}
