import { RingBuffer } from './ring.js';

/**
 * Pure request log fed by CDP `Network.*` events or `webRequest` events (no browser access, so it is
 * unit-testable). Entries are kept in start order in a ring buffer; in-flight entries are also indexed
 * by request id.
 */

export const RESOURCE_TYPES = [
  'document',
  'stylesheet',
  'image',
  'media',
  'font',
  'script',
  'xhr',
  'fetch',
  'websocket',
  'other',
] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

/** CDP Network.ResourceTiming (ms offsets relative to `requestTime`, which is in seconds). */
export interface CdpTiming {
  requestTime: number;
  dnsStart: number;
  dnsEnd: number;
  connectStart: number;
  connectEnd: number;
  sslStart: number;
  sslEnd: number;
  sendStart: number;
  sendEnd: number;
  receiveHeadersEnd: number;
}

export interface NetworkEntry {
  id: string;
  url: string;
  method: string;
  status: number | null;
  type: ResourceType;
  mimeType: string;
  /** ms since epoch. */
  startedAt: number;
  durationMs: number | null;
  /** Encoded bytes received (0 when unknown). */
  size: number;
  failed: boolean;
  error?: string;
  finished: boolean;
  // CDP-only details (HAR export).
  statusText?: string;
  httpVersion?: string;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  postData?: string;
  remoteAddress?: string;
  timing?: CdpTiming;
  body?: { text: string; base64: boolean };
  /** Monotonic start (CDP seconds) for durations. */
  monotonicStart?: number;
}

/** Public shape of a log entry (network.read). */
export interface RequestSummary {
  id: string;
  url: string;
  method: string;
  status: number | null;
  type: ResourceType;
  mimeType: string;
  startedAt: number;
  durationMs: number | null;
  size: number;
  failed: boolean;
  error?: string;
}

export function summarize(e: NetworkEntry): RequestSummary {
  const s: RequestSummary = {
    id: e.id,
    url: e.url,
    method: e.method,
    status: e.status,
    type: e.type,
    mimeType: e.mimeType,
    startedAt: e.startedAt,
    durationMs: e.durationMs,
    size: e.size,
    failed: e.failed,
  };
  if (e.error) s.error = e.error;
  return s;
}

const CDP_TYPES: Readonly<Record<string, ResourceType>> = {
  Document: 'document',
  Stylesheet: 'stylesheet',
  Image: 'image',
  Media: 'media',
  Font: 'font',
  Script: 'script',
  XHR: 'xhr',
  Fetch: 'fetch',
  WebSocket: 'websocket',
};

const WEB_REQUEST_TYPES: Readonly<Record<string, ResourceType>> = {
  main_frame: 'document',
  sub_frame: 'document',
  stylesheet: 'stylesheet',
  script: 'script',
  image: 'image',
  imageset: 'image',
  font: 'font',
  xmlhttprequest: 'xhr',
  media: 'media',
  websocket: 'websocket',
};

export const cdpResourceType = (type: string | undefined): ResourceType =>
  (type && CDP_TYPES[type]) || 'other';
export const webRequestType = (type: string): ResourceType => WEB_REQUEST_TYPES[type] ?? 'other';

export interface ReadFilter {
  filter?: string;
  type?: ResourceType;
  failed: boolean;
  limit: number;
}

const round = (n: number): number => Math.round(n * 10) / 10;

export class NetworkLog {
  readonly #entries: RingBuffer<NetworkEntry>;
  readonly #inflight = new Map<string, NetworkEntry>();
  #redirects = 0;

  constructor(
    capacity: number,
    private readonly onFinished: (entry: NetworkEntry) => void = () => undefined,
  ) {
    this.#entries = new RingBuffer(capacity);
  }

  get dropped(): number {
    return this.#entries.dropped;
  }

  get inflight(): number {
    return this.#inflight.size;
  }

  inflightEntry(id: string): NetworkEntry | undefined {
    return this.#inflight.get(id);
  }

  clear(): void {
    this.#entries.clear();
    this.#inflight.clear();
  }

  entries(): NetworkEntry[] {
    return this.#entries.toArray();
  }

  /** The entry with this id (as `read` reports it), if it is still in the log. */
  get(id: string): NetworkEntry | undefined {
    return this.#inflight.get(id) ?? this.entries().find((e) => e.id === id);
  }

  read(f: ReadFilter): RequestSummary[] {
    const needle = f.filter?.toLowerCase();
    const matching = this.#entries
      .toArray()
      .filter(
        (e) =>
          (!needle || e.url.toLowerCase().includes(needle)) &&
          (!f.type || e.type === f.type) &&
          (!f.failed || e.failed),
      );
    return matching.slice(Math.max(0, matching.length - f.limit)).map(summarize);
  }

  // --- CDP events ------------------------------------------------------------------------------

  requestWillBeSent(p: {
    requestId: string;
    request: { url: string; method: string; headers?: Record<string, string>; postData?: string };
    timestamp: number;
    wallTime: number;
    type?: string;
    redirectResponse?: CdpResponse;
  }): void {
    const previous = this.#inflight.get(p.requestId);
    if (previous && p.redirectResponse) {
      // The same request id continues after a redirect: close the hop under its own id.
      this.#applyResponse(previous, p.redirectResponse);
      previous.id = `${p.requestId}.r${++this.#redirects}`;
      this.#finish(p.requestId, previous, p.timestamp, 0);
    }
    const entry: NetworkEntry = {
      id: p.requestId,
      url: p.request.url,
      method: p.request.method,
      status: null,
      type: cdpResourceType(p.type),
      mimeType: '',
      startedAt: Math.round(p.wallTime * 1000),
      durationMs: null,
      size: 0,
      failed: false,
      finished: false,
      monotonicStart: p.timestamp,
    };
    if (p.request.headers) entry.requestHeaders = p.request.headers;
    if (p.request.postData !== undefined) entry.postData = p.request.postData;
    this.#inflight.set(p.requestId, entry);
    this.#entries.push(entry);
  }

  responseReceived(p: { requestId: string; type?: string; response: CdpResponse }): void {
    const entry = this.#inflight.get(p.requestId);
    if (!entry) return;
    if (p.type) entry.type = cdpResourceType(p.type);
    this.#applyResponse(entry, p.response);
  }

  loadingFinished(p: {
    requestId: string;
    timestamp: number;
    encodedDataLength: number;
  }): NetworkEntry | undefined {
    const entry = this.#inflight.get(p.requestId);
    if (!entry) return undefined;
    this.#finish(p.requestId, entry, p.timestamp, p.encodedDataLength);
    return entry;
  }

  loadingFailed(p: {
    requestId: string;
    timestamp: number;
    errorText: string;
    canceled?: boolean;
    blockedReason?: string;
  }): void {
    const entry = this.#inflight.get(p.requestId);
    if (!entry) return;
    entry.failed = true;
    entry.error = p.blockedReason ? `blocked:${p.blockedReason}` : p.canceled ? 'canceled' : p.errorText;
    this.#finish(p.requestId, entry, p.timestamp, entry.size);
  }

  #applyResponse(entry: NetworkEntry, r: CdpResponse): void {
    entry.status = r.status;
    entry.statusText = r.statusText;
    entry.mimeType = r.mimeType ?? '';
    entry.failed = r.status >= 400;
    if (r.headers) entry.responseHeaders = r.headers;
    if (r.requestHeaders) entry.requestHeaders = r.requestHeaders;
    if (r.protocol) entry.httpVersion = r.protocol;
    if (r.remoteIPAddress) entry.remoteAddress = r.remoteIPAddress;
    if (r.timing) entry.timing = r.timing;
  }

  #finish(id: string, entry: NetworkEntry, timestamp: number, size: number): void {
    this.#inflight.delete(id);
    entry.finished = true;
    entry.size = size;
    if (entry.monotonicStart !== undefined)
      entry.durationMs = round((timestamp - entry.monotonicStart) * 1000);
    this.onFinished(entry);
  }

  // --- webRequest events -----------------------------------------------------------------------

  webRequestStarted(d: {
    requestId: string;
    url: string;
    method: string;
    type: string;
    timeStamp: number;
  }): void {
    const entry: NetworkEntry = {
      id: d.requestId,
      url: d.url,
      method: d.method,
      status: null,
      type: webRequestType(d.type),
      mimeType: '',
      startedAt: Math.round(d.timeStamp),
      durationMs: null,
      size: 0,
      failed: false,
      finished: false,
    };
    // Redirects reuse the request id: the previous hop is complete.
    const previous = this.#inflight.get(d.requestId);
    if (previous) {
      previous.id = `${d.requestId}.r${++this.#redirects}`;
      previous.finished = true;
      previous.durationMs = round(d.timeStamp - previous.startedAt);
      this.onFinished(previous);
    }
    this.#inflight.set(d.requestId, entry);
    this.#entries.push(entry);
  }

  webRequestCompleted(d: {
    requestId: string;
    statusCode?: number;
    timeStamp: number;
    responseHeaders?: { name: string; value?: string }[];
  }): void {
    const entry = this.#inflight.get(d.requestId);
    if (!entry) return;
    this.#inflight.delete(d.requestId);
    entry.status = d.statusCode ?? null;
    entry.failed = (d.statusCode ?? 0) >= 400;
    entry.finished = true;
    entry.durationMs = round(d.timeStamp - entry.startedAt);
    for (const h of d.responseHeaders ?? []) {
      const name = h.name.toLowerCase();
      if (name === 'content-type') entry.mimeType = (h.value ?? '').split(';')[0]?.trim() ?? '';
      else if (name === 'content-length') entry.size = Number(h.value) || 0;
    }
    this.onFinished(entry);
  }

  webRequestFailed(d: { requestId: string; error?: string; timeStamp: number }): void {
    const entry = this.#inflight.get(d.requestId);
    if (!entry) return;
    this.#inflight.delete(d.requestId);
    entry.failed = true;
    entry.error = d.error ?? 'failed';
    entry.finished = true;
    entry.durationMs = round(d.timeStamp - entry.startedAt);
    this.onFinished(entry);
  }
}

export interface CdpResponse {
  url?: string;
  status: number;
  statusText?: string;
  headers?: Record<string, string>;
  requestHeaders?: Record<string, string>;
  mimeType?: string;
  protocol?: string;
  remoteIPAddress?: string;
  timing?: CdpTiming;
}
