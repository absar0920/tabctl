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
/** `download.wait` without `since` also takes downloads that started this long before the call. */
export const DOWNLOAD_WAIT_LOOKBACK_MS = 10_000;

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

/** Last top-frame navigation to a URL, by the agent's tabs and by the user's (other) tabs. */
interface NavigationSeen {
  agent?: number;
  user?: number;
}

/**
 * Downloads attributed to the agent (SPEC download.*): those started by `download.url` and those
 * initiated from controlled tabs. Browsers do not report the source tab of a download, so attribution
 * uses the referrer (a page open in a controlled tab) or a recent navigation of a controlled tab to the
 * download URL (links that turn into downloads). Either only counts when no tab outside the agent
 * groups shares it: a user's download from the same page must not reach the agent (URL, local path).
 * Tracked ids persist in `storage.session`.
 */
export class DownloadTracker {
  #tracked: Set<number> | undefined;
  /** Recent top-frame navigation URLs (of every tab) → when the agent's / the user's tabs went there. */
  readonly #navigations = new Map<string, NavigationSeen>();
  readonly #waiters = new Map<number, Set<(item: DownloadItem) => void>>();
  /** `download.wait` calls waiting for the next attributed download to start. */
  readonly #nextWaiters = new Set<(item: DownloadItem) => void>();
  /** Downloads whose id the agent already has (download.url, an earlier download.wait). */
  readonly #delivered = new Set<number>();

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
    this.#delivered.add(id);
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

  /**
   * `download.wait`: waits until a download of the agent finishes. With `id`, that download. Without,
   * the oldest one started at or after `since` (default: {@link DOWNLOAD_WAIT_LOOKBACK_MS} before the
   * call, so a download a click started just before is not missed) that no earlier call returned, else
   * the next one to start.
   */
  async waitFor(p: { id?: number; since?: string }, timeoutMs: number) {
    this.#downloads();
    const started = Date.now();
    let id = p.id;
    if (id !== undefined) {
      if (!(await this.#trackedIds()).has(id)) {
        throw new TabctlError('E_BAD_REQUEST', `Download ${id} is not one of the agent's downloads.`, {
          hint: 'See `tabctl downloads` for the ids of downloads started from controlled tabs.',
        });
      }
    } else {
      const since = p.since === undefined ? started - DOWNLOAD_WAIT_LOOKBACK_MS : Date.parse(p.since);
      if (Number.isNaN(since))
        throw new TabctlError('E_INVALID_PARAMS', `since is not a date: "${p.since}"`, {
          hint: 'Pass an ISO timestamp, e.g. 2026-01-31T12:00:00Z.',
        });
      id = (await this.#nextDownload(since, timeoutMs)).id;
    }
    this.#delivered.add(id);
    let item = await this.#item(id);
    if (!item) throw new TabctlError('E_BAD_REQUEST', `Download ${id} was removed from the browser.`);
    if (item.state === 'in_progress')
      item = await this.#waitDone(id, Math.max(0, timeoutMs - (Date.now() - started)));
    return summarizeDownload(item);
  }

  /** The oldest undelivered agent download started since `since`, else the next one to be attributed. */
  #nextDownload(since: number, timeoutMs: number): Promise<DownloadItem> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error: unknown, item?: DownloadItem) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.#nextWaiters.delete(onNext);
        if (item) resolve(item);
        else reject(error);
      };
      // Subscribed before looking at existing downloads, so one attributed in between is not missed.
      const onNext = (item: DownloadItem) => {
        if (!this.#delivered.has(item.id)) finish(undefined, item);
      };
      this.#nextWaiters.add(onNext);
      const timer = setTimeout(
        () =>
          finish(
            new TabctlError('E_TIMEOUT', `No download of the agent started within ${timeoutMs} ms.`, {
              hint: 'Start it first (e.g. `tabctl click …`); only downloads from controlled tabs count. See `tabctl downloads`.',
            }),
          ),
        timeoutMs,
      );
      void this.#recent(since).then(
        (item) => item && finish(undefined, item),
        (error: unknown) => finish(error),
      );
    });
  }

  async #recent(since: number): Promise<DownloadItem | undefined> {
    const tracked = await this.#trackedIds();
    if (tracked.size === 0) return undefined;
    const items = await this.#downloads().search({ orderBy: ['startTime'], limit: 1000 });
    return items.find(
      (d) => tracked.has(d.id) && !this.#delivered.has(d.id) && Date.parse(d.startTime) >= since,
    );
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

  /**
   * True when the download comes from a page or navigation of a controlled tab, and from no tab
   * outside the agent groups (an ambiguous download is the user's).
   */
  async #fromControlledTab(item: DownloadItem): Promise<boolean> {
    const now = Date.now();
    const recent = (ts: number | undefined) => ts !== undefined && now - ts <= NAVIGATION_WINDOW_MS;
    this.#prune(now);
    const urls = [item.url, ...(item.finalUrl && item.finalUrl !== item.url ? [item.finalUrl] : [])];
    const seen = urls.map((url) => this.#navigations.get(url));
    if (seen.some((s) => recent(s?.user))) return false;
    if (seen.some((s) => recent(s?.agent))) return true;
    if (!item.referrer) return false;
    let agent = false;
    for (const t of await this.api.tabs.query({})) {
      if (t.id === undefined || (t.url !== item.referrer && t.pendingUrl !== item.referrer)) continue;
      if (this.groups.groupOf(t.id) === undefined) return false; // the user has that page open too
      agent = true;
    }
    return agent;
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
      for (const waiter of [...this.#nextWaiters]) waiter(item);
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

  /** Drops navigations older than the attribution window. */
  #prune(now: number): void {
    for (const [url, seen] of this.#navigations)
      if (Math.max(seen.agent ?? 0, seen.user ?? 0) < now - NAVIGATION_WINDOW_MS)
        this.#navigations.delete(url);
  }

  readonly #onBeforeNavigate = (details: WebNavigationDetails): void => {
    if (details.frameId !== 0) return;
    if (this.#navigations.size >= 1_000) this.#prune(Date.now());
    const seen = this.#navigations.get(details.url) ?? {};
    if (this.groups.groupOf(details.tabId) !== undefined) seen.agent = Date.now();
    else seen.user = Date.now();
    this.#navigations.set(details.url, seen);
  };
}
