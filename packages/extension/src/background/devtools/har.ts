import type { NetworkEntry } from './network-log.js';

/** HAR 1.2 export of a network log (pure). */

interface HarHeader {
  name: string;
  value: string;
}

const headers = (map: Record<string, string> | undefined): HarHeader[] =>
  Object.entries(map ?? {}).flatMap(([name, value]) => value.split('\n').map((v) => ({ name, value: v })));

function queryString(url: string): HarHeader[] {
  try {
    return [...new URL(url).searchParams].map(([name, value]) => ({ name, value }));
  } catch {
    return [];
  }
}

const span = (start: number, end: number): number =>
  start >= 0 && end >= start ? Math.round((end - start) * 1000) / 1000 : -1;

const header = (map: Record<string, string> | undefined, name: string): string | undefined => {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(map ?? {})) if (k.toLowerCase() === lower) return v;
  return undefined;
};

/** HAR timings from CDP ResourceTiming; phases that did not happen are -1. */
export function harTimings(entry: NetworkEntry): Record<string, number> {
  const total = entry.durationMs ?? 0;
  const t = entry.timing;
  if (!t) return { blocked: -1, dns: -1, connect: -1, ssl: -1, send: 0, wait: total, receive: 0 };
  const firstStart = [t.dnsStart, t.connectStart, t.sendStart].find((v) => v >= 0) ?? 0;
  const wait = span(t.sendEnd, t.receiveHeadersEnd);
  const receive = Math.max(0, Math.round((total - Math.max(t.receiveHeadersEnd, 0)) * 1000) / 1000);
  return {
    blocked: Math.round(firstStart * 1000) / 1000,
    dns: span(t.dnsStart, t.dnsEnd),
    connect: span(t.connectStart, t.connectEnd),
    ssl: span(t.sslStart, t.sslEnd),
    send: Math.max(0, span(t.sendStart, t.sendEnd)),
    wait: Math.max(0, wait),
    receive,
  };
}

export interface HarCreator {
  name: string;
  version: string;
}

export function buildHar(entries: readonly NetworkEntry[], creator: HarCreator, browser?: HarCreator) {
  return {
    log: {
      version: '1.2',
      creator,
      ...(browser ? { browser } : {}),
      pages: [],
      entries: entries.map((e) => {
        const content: Record<string, unknown> = {
          size: e.body ? e.body.text.length : e.size,
          mimeType: e.mimeType || 'x-unknown',
        };
        if (e.body) {
          content.text = e.body.text;
          if (e.body.base64) content.encoding = 'base64';
        }
        const httpVersion = (e.httpVersion ?? 'HTTP/1.1')
          .toUpperCase()
          .replace(/^H2$/, 'HTTP/2')
          .replace(/^H3$/, 'HTTP/3');
        const request: Record<string, unknown> = {
          method: e.method,
          url: e.url,
          httpVersion,
          cookies: [],
          headers: headers(e.requestHeaders),
          queryString: queryString(e.url),
          headersSize: -1,
          bodySize: e.postData ? e.postData.length : 0,
        };
        if (e.postData !== undefined) {
          request.postData = {
            mimeType: header(e.requestHeaders, 'content-type') ?? 'application/octet-stream',
            text: e.postData,
          };
        }
        const entry: Record<string, unknown> = {
          startedDateTime: new Date(e.startedAt).toISOString(),
          time: e.durationMs ?? 0,
          request,
          response: {
            status: e.status ?? 0,
            statusText: e.statusText ?? '',
            httpVersion,
            cookies: [],
            headers: headers(e.responseHeaders),
            content,
            redirectURL: header(e.responseHeaders, 'location') ?? '',
            headersSize: -1,
            bodySize: e.size,
            ...(e.error ? { _error: e.error } : {}),
          },
          cache: {},
          timings: harTimings(e),
        };
        if (e.remoteAddress) entry.serverIPAddress = e.remoteAddress.replace(/^\[|\]$/g, '');
        return entry;
      }),
    },
  };
}
