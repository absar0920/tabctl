import type { Logger } from '../shared/logger.js';
import type { Settings } from '../shared/settings.js';
import type { SettingsStore } from '../shared/settings-store.js';

/** Name of the optional file that `tabctl launch` drops into a per-profile copy of the extension. */
export const BOOTSTRAP_FILE = 'bootstrap.json';

/** Settings a packaged bootstrap file may preset (SPEC §4). */
export type BootstrapSettings = Partial<Pick<Settings, 'daemonUrl' | 'token' | 'label'>>;

const BOOTSTRAP_KEYS = ['daemonUrl', 'token', 'label'] as const;

/** Source of packaged start-up settings. */
export interface BootstrapSource {
  /** The present keys of the bootstrap file; `undefined` when there is none (or it is unreadable). */
  read(): Promise<BootstrapSettings | undefined>;
}

export type Fetcher = (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** Reads `bootstrap.json` from the extension package with `fetch(runtime.getURL(…))`. */
export class PackagedBootstrap implements BootstrapSource {
  constructor(
    private readonly runtime: { getURL(path: string): string },
    private readonly fetcher: Fetcher,
    private readonly logger: Logger,
  ) {}

  async read(): Promise<BootstrapSettings | undefined> {
    let raw: unknown;
    try {
      const res = await this.fetcher(this.runtime.getURL(BOOTSTRAP_FILE));
      if (!res.ok) return undefined;
      raw = await res.json();
    } catch {
      return undefined; // missing file: fetch of an absent package resource rejects
    }
    const parsed = parseBootstrap(raw);
    if (!parsed) this.logger.warn(`[tabctl] ignoring malformed ${BOOTSTRAP_FILE}`);
    return parsed;
  }
}

/** Keeps the known string keys of a bootstrap document; `undefined` when it is not an object. */
export function parseBootstrap(raw: unknown): BootstrapSettings | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const out: BootstrapSettings = {};
  for (const key of BOOTSTRAP_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

/** Applies the bootstrap file over the stored settings (persisting them) when it changes anything. */
export async function applyBootstrap(source: BootstrapSource, settings: SettingsStore): Promise<void> {
  const patch = await source.read();
  if (!patch) return;
  const current = await settings.load();
  const changed = (Object.keys(patch) as (keyof BootstrapSettings)[]).some((k) => current[k] !== patch[k]);
  if (changed) await settings.update(patch);
}
