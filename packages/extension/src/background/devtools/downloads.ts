import { TabctlError } from '@tabctl/protocol';
import type {
  BrowserApi,
  DownloadDelta,
  DownloadItem,
  DownloadsApi,
  WebNavigationDetails,
} from '../browser/api.js';
import type { EventSink } from '../connection/connection.js';
import type { GroupProvider } from '../groups/provider.js';

const TRACKED_KEY = 'trackedDownloads';
const MAX_TRACKED = 500;
/** How long a navigation URL of a controlled tab may turn into a download and still be attributed. */
const NAVIGATION_WINDOW_MS = 60_000;

export interface DownloadSummary {
  id: number;
  url: string;
  filename: string;
  state: string;
  bytesReceived: number;
  totalBytes: number;
  error?: string;
  startedAt: string;
}

export const summarizeDownload = (d: DownloadItem): DownloadSummary => ({
  id: d.id,
  url: d.finalUrl || d.url,
  filename: d.filename,
  state: d.state,
  bytesReceived: d.bytesReceived,
  totalBytes: d.totalBytes,
  ...(d.error ? { error: d.error } : {}),
  startedAt: d.startTime,
});

/**
 * Downloads attributed to the agent (SPEC download.*): those started by `download.url` and those
 * initiated from controlled tabs. Browsers do not report the source tab of a download, so attribution
 * uses the referrer (a page open in a controlled tab) or a recent navigation of a controlled tab to the
 * download URL (links that turn into downloads). Tracked ids persist in `storage.session`.
 */
export class DownloadTracker {
  #tracked: Set<number> | undefined;
  /** Recent top-frame navigation URLs of controlled tabs → timestamp. */
  readonly #navigations = new Map<string, number>();
  readonly #waiters = new Map<number, Set<(item: DownloadItem) => void>>();

  constructor(
    private readonly api: BrowserApi,
    private readonly groups: GroupProvider,
    private readonly sink: EventSink,
  ) {
    api.downloads?.onCreated.addListener(this.#onCreated);
    api.downloads?.onChanged.addListener(this.#onChanged);
    api.webNavigation?.onBeforeNavigate.addListener(this.#onBeforeNavigate);
  }

  #downloads(): DownloadsApi {
    const downloads = this.api.downloads;
    if (!downloads)
      throw new TabctlError('E_UNSUPPORTED', 'The downloads API is unavailable in this browser.');
    return downloads;
  }

  async download(p: { url: string; filename?: string; wait: boolean }, timeoutMs: number) {
    const downloads = this.#downloads();
    let id: number;
    try {
      id = await downloads.download({
        url: p.url,
        ...(p.filename ? { filename: p.filename } : {}),
        saveAs: false,
        conflictAction: 'uniquify',
      });
    } catch (error) {
      throw new TabctlError('E_INVALID_PARAMS', `Download failed to start: ${(error as Error).message}`);
    }
    await this.#track(id);
    let item = await this.#item(id);
    if (p.wait && item?.state === 'in_progress') item = await this.#waitDone(id, timeoutMs);
    return {
      id,
      state: item?.state ?? 'in_progress',
      ...(item?.filename ? { filename: item.filename } : {}),
      ...(item ? { bytes: item.bytesReceived } : {}),
      ...(item?.error ? { error: item.error } : {}),
    };
  }

  async list(limit: number): Promise<{ downloads: DownloadSummary[] }> {
    const tracked = await this.#trackedIds();
    if (tracked.size === 0) return { downloads: [] };
    const items = await this.#downloads().search({ orderBy: ['-startTime'], limit: 1000 });
    return {
      downloads: items
        .filter((d) => tracked.has(d.id))
        .slice(0, limit)
        .map(summarizeDownload),
    };
  }

  async #item(id: number): Promise<DownloadItem | undefined> {
    return (await this.#downloads().search({ id }))[0];
  }

  #waitDone(id: number, timeoutMs: number): Promise<DownloadItem> {
    return new Promise((resolve, reject) => {
      let set = this.#waiters.get(id);
      if (!set) {
        set = new Set();
        this.#waiters.set(id, set);
      }
      const waiters = set;
      const done = (item: DownloadItem) => {
        clearTimeout(timer);
        waiters.delete(done);
        resolve(item);
      };
      const timer = setTimeout(() => {
        waiters.delete(done);
        reject(
          new TabctlError('E_TIMEOUT', `Download ${id} did not finish within ${timeoutMs} ms.`, {
            hint: 'It continues in the background; check `tabctl downloads`.',
          }),
        );
      }, timeoutMs);
      waiters.add(done);
      // It may have finished between the search and the subscription.
      void this.#item(id).then((item) => {
        if (item && item.state !== 'in_progress') done(item);
      });
    });
  }

  async #trackedIds(): Promise<Set<number>> {
    if (!this.#tracked) {
      const stored = (await this.api.storage.session?.get(TRACKED_KEY))?.[TRACKED_KEY];
      this.#tracked = new Set(Array.isArray(stored) ? (stored as number[]) : []);
    }
    return this.#tracked;
  }

  async #track(id: number): Promise<boolean> {
    const tracked = await this.#trackedIds();
    if (tracked.has(id)) return false;
    tracked.add(id);
    if (tracked.size > MAX_TRACKED) tracked.delete(tracked.values().next().value as number);
    await this.api.storage.session?.set({ [TRACKED_KEY]: [...tracked] });
    return true;
  }

  /** True when the download comes from a page or navigation of a controlled tab. */
  async #fromControlledTab(item: DownloadItem): Promise<boolean> {
    const now = Date.now();
    for (const [url, ts] of this.#navigations)
      if (now - ts > NAVIGATION_WINDOW_MS) this.#navigations.delete(url);
    if (this.#navigations.has(item.url) || (item.finalUrl && this.#navigations.has(item.finalUrl)))
      return true;
    if (!item.referrer) return false;
    const tabs = await this.api.tabs.query({});
    return tabs.some(
      (t) =>
        t.id !== undefined &&
        this.groups.groupOf(t.id) !== undefined &&
        (t.url === item.referrer || t.pendingUrl === item.referrer),
    );
  }

  readonly #onCreated = (item: DownloadItem): void => {
    void (async () => {
      const ours = (await this.#trackedIds()).has(item.id) || (await this.#fromControlledTab(item));
      if (!ours) return;
      await this.#track(item.id);
      this.sink.emit('download.created', {
        id: item.id,
        url: item.finalUrl || item.url,
        filename: item.filename,
      });
    })();
  };

  readonly #onChanged = (delta: DownloadDelta): void => {
    void (async () => {
      if (!(await this.#trackedIds()).has(delta.id)) return;
      if (!delta.state?.current && !delta.filename?.current && !delta.error?.current) return;
      const item = await this.#item(delta.id);
      if (!item) return;
      this.sink.emit('download.changed', {
        id: item.id,
        state: item.state,
        filename: item.filename,
        ...(item.error ? { error: item.error } : {}),
      });
      if (item.state !== 'in_progress')
        for (const waiter of [...(this.#waiters.get(item.id) ?? [])]) waiter(item);
    })();
  };

  readonly #onBeforeNavigate = (details: WebNavigationDetails): void => {
    if (details.frameId === 0 && this.groups.groupOf(details.tabId) !== undefined) {
      this.#navigations.set(details.url, Date.now());
    }
  };
}
