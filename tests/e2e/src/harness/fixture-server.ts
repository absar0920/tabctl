import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { FIXTURES_DIR } from './paths.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};

/** Extra response headers per fixture file. */
const HEADERS: Record<string, Record<string, string>> = {
  '/csp.html': {
    // No inline script, no eval, nothing but same-origin resources: the strictest common policy.
    'content-security-policy': "default-src 'self'; script-src 'none'; object-src 'none'; base-uri 'none'",
  },
};

type Route = (req: IncomingMessage, res: ServerResponse, url: URL) => void | Promise<void>;

const send = (res: ServerResponse, status: number, type: string, body: string, headers = {}) => {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...headers });
  res.end(body);
};

/** Dynamic endpoints next to the static fixture files. */
const ROUTES: Record<string, Route> = {
  '/api/data.json': (_req, res) => send(res, 200, TYPES['.json'] as string, '{"ok":true,"items":[1,2,3]}'),
  '/files/report.txt': (_req, res) =>
    send(res, 200, TYPES['.txt'] as string, 'tabctl e2e report\n', {
      'content-disposition': 'attachment; filename="tabctl-e2e-report.txt"',
    }),
  /** Echoes the request headers as JSON (user-agent emulation reaches the network layer). */
  '/headers': (req, res) => send(res, 200, TYPES['.json'] as string, JSON.stringify(req.headers)),
  /** `/slow?ms=800` answers an HTML page after a delay (load-state and timeout tests). */
  '/slow': (_req, res, url) => {
    const ms = Math.min(Number(url.searchParams.get('ms') ?? 500), 30_000);
    setTimeout(
      () =>
        send(res, 200, TYPES['.html'] as string, `<!doctype html><title>Slow ${ms}</title><p>slow ${ms}</p>`),
      ms,
    );
  },
  /** `/redirect?to=/page-a.html` (navigation result follows redirects). */
  '/redirect': (_req, res, url) => {
    res.writeHead(302, { location: url.searchParams.get('to') ?? '/' });
    res.end();
  },
};

export interface FixtureServer {
  /** e.g. `http://127.0.0.1:41234` */
  readonly origin: string;
  /** Absolute URL of a fixture path (`url('/forms.html')`). */
  url(path: string): string;
  close(): Promise<void>;
}

/** Serves `tests/e2e/fixtures` plus {@link ROUTES} on a random loopback port. */
export async function startFixtureServer(): Promise<FixtureServer> {
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://fixture');
    try {
      const route = ROUTES[url.pathname];
      if (route) return await route(req, res, url);
      const path = url.pathname === '/' ? '/index.html' : url.pathname;
      const file = normalize(join(FIXTURES_DIR, path));
      if (!file.startsWith(FIXTURES_DIR)) return send(res, 403, 'text/plain', 'forbidden');
      const body = await readFile(file, 'utf8');
      send(res, 200, TYPES[extname(file)] ?? 'application/octet-stream', body, HEADERS[path]);
    } catch {
      send(res, 404, 'text/plain', 'not found');
    }
  });
  server.keepAliveTimeout = 1_000;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    url: (path) => new URL(path, origin).href,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
