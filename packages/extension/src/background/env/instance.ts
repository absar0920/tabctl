import type { Capability, InstanceInfo } from '@tabctl/protocol';
import type { SettingsStore } from '../../shared/settings-store.js';
import type { BrowserApi } from '../browser/api.js';
import type { BrowserIdentity } from './detect.js';

export const INSTANCE_ID_KEY = 'instanceId';

/** Facts about this extension install, computed once at startup. */
export interface Environment {
  readonly browser: BrowserIdentity;
  readonly capabilities: readonly Capability[];
  readonly extensionVersion: string;
  has(capability: Capability): boolean;
}

export class StaticEnvironment implements Environment {
  readonly #caps: ReadonlySet<Capability>;

  constructor(
    readonly browser: BrowserIdentity,
    readonly capabilities: readonly Capability[],
    readonly extensionVersion: string,
  ) {
    this.#caps = new Set(capabilities);
  }

  has(capability: Capability): boolean {
    return this.#caps.has(capability);
  }
}

/** Builds the {@link InstanceInfo} sent in `hello`. The instance id is generated once and persisted. */
export interface InstanceInfoProvider {
  get(): Promise<InstanceInfo>;
}

export class StoredInstanceInfo implements InstanceInfoProvider {
  #id: Promise<string> | undefined;

  constructor(
    private readonly api: BrowserApi,
    private readonly env: Environment,
    private readonly settings: SettingsStore,
    private readonly randomId: () => string = () => crypto.randomUUID(),
  ) {}

  async get(): Promise<InstanceInfo> {
    const [instanceId, settings] = await Promise.all([this.#instanceId(), this.settings.load()]);
    return {
      instanceId,
      label: settings.label || defaultLabel(this.env.browser.name, instanceId),
      browser: { ...this.env.browser },
      extensionVersion: this.env.extensionVersion,
      capabilities: [...this.env.capabilities],
    };
  }

  #instanceId(): Promise<string> {
    this.#id ??= (async () => {
      const stored = (await this.api.storage.local.get(INSTANCE_ID_KEY))[INSTANCE_ID_KEY];
      if (typeof stored === 'string' && stored) return stored;
      const id = this.randomId();
      await this.api.storage.local.set({ [INSTANCE_ID_KEY]: id });
      return id;
    })();
    return this.#id;
  }
}

/** `chrome-3f9a`: lower-cased browser name plus the first 4 chars of the instance id. */
export const defaultLabel = (browserName: string, instanceId: string): string =>
  `${browserName.toLowerCase().replace(/\s+/g, '-')}-${instanceId.replace(/-/g, '').slice(0, 4)}`;
