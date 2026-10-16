import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { CLIENT_PATH, EXTENSION_PATH, MAX_FRAME_BYTES, TABCTL_VERSION, TabctlError } from '@tabctl/protocol';
import { type RawData, WebSocket, WebSocketServer } from 'ws';
import type { Authenticator, Role } from './auth.js';
import { CloseCode, type Connection } from './connection.js';
import type { ConnectionHub } from './hub.js';
import type { Logger } from './logger.js';

export interface ServerOptions {
  host: string;
  port: number;
  pingIntervalMs: number;
}

export interface Transport {
  /** Starts listening; resolves with the bound address. */
  listen(): Promise<{ host: string; port: number }>;
  /** Stops accepting, closes every socket and the HTTP server. */
  close(): Promise<void>;
}

/** How long shutdown waits for peers to complete the close handshake. */
const CLOSE_GRACE_MS = 1_000;

const ROLES: Readonly<Record<string, Role>> = { [CLIENT_PATH]: 'client', [EXTENSION_PATH]: 'extension' };

class WsConnection implements Connection {
  readonly id: number;
  readonly remote: string;
  readonly socket: WebSocket;
  /** Saw traffic since the last keepalive sweep. */
  alive = true;

  constructor(id: number, socket: WebSocket, remote: string) {
    this.id = id;
    this.socket = socket;
    this.remote = remote;
  }

  get bufferedAmount(): number {
    return this.socket.bufferedAmount;
  }

  send(text: string): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(text);
  }

  close(code: number, reason: string): void {
    if (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING) {
      this.socket.close(code, reason.slice(0, 120));
    }
    // Do not wait forever for a peer that ignores the closing handshake.
    setTimeout(() => this.socket.terminate(), 2_000).unref();
  }
}

const rejectUpgrade = (socket: Duplex, status: number, error: TabctlError): void => {
  const body = JSON.stringify({ ok: false, error: error.toWire() });
  socket.end(
    `HTTP/1.1 ${status} ${status === 403 ? 'Forbidden' : 'Not Found'}\r\n` +
      'Content-Type: application/json\r\nConnection: close\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
};

/** HTTP + WebSocket transport (`ws`, permessage-deflate off for latency). */
export class WsTransport implements Transport {
  readonly #hub: ConnectionHub;
  readonly #auth: Authenticator;
  readonly #log: Logger;
  readonly #options: ServerOptions;
  readonly #http: Server;
  readonly #wss: WebSocketServer;
  readonly #connections = new Set<WsConnection>();
  #keepalive: NodeJS.Timeout | undefined;
  #nextId = 0;

  constructor(hub: ConnectionHub, auth: Authenticator, log: Logger, options: ServerOptions) {
    this.#hub = hub;
    this.#auth = auth;
    this.#log = log;
    this.#options = options;
    this.#wss = new WebSocketServer({
      noServer: true,
      perMessageDeflate: false,
      maxPayload: MAX_FRAME_BYTES,
      clientTracking: false,
    });
    this.#http = createServer((req, res) => {
      // Plain HTTP is only used for a cheap identity probe; everything else is WebSocket.
      const body = JSON.stringify({ name: 'tabctld', version: TABCTL_VERSION });
      res.writeHead(req.url === '/' ? 200 : 426, { 'Content-Type': 'application/json' }).end(body);
    });
    this.#http.on('upgrade', (req, socket, head) => this.#upgrade(req, socket, head));
    this.#http.on('clientError', (_error, socket) => socket.destroy());
  }

  listen(): Promise<{ host: string; port: number }> {
    return new Promise((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) => {
        reject(
          error.code === 'EADDRINUSE'
            ? new TabctlError(
                'E_INTERNAL',
                `Port ${this.#options.port} on ${this.#options.host} is already in use`,
                {
                  hint: 'Another tabctld (or another program) is listening there. Use --port.',
                  cause: error,
                },
              )
            : TabctlError.from(error),
        );
      };
      this.#http.once('error', onError);
      this.#http.listen(this.#options.port, this.#options.host, () => {
        this.#http.off('error', onError);
        this.#keepalive = setInterval(() => this.#sweep(), this.#options.pingIntervalMs);
        this.#keepalive.unref();
        const address = this.#http.address() as AddressInfo;
        resolve({ host: this.#options.host, port: address.port });
      });
    });
  }

  async close(): Promise<void> {
    clearInterval(this.#keepalive);
    const closed = new Promise<void>((resolve) => this.#http.close(() => resolve()));
    // Close handshakes let queued frames (final responses) reach peers; stragglers are cut off.
    const sockets = [...this.#connections].map(
      (conn) => new Promise<void>((resolve) => conn.socket.once('close', () => resolve())),
    );
    this.#hub.closeAll(CloseCode.GoingAway, 'tabctld is shutting down');
    await Promise.race([
      Promise.all(sockets),
      new Promise((resolve) => setTimeout(resolve, CLOSE_GRACE_MS).unref()),
    ]);
    for (const conn of this.#connections) conn.socket.terminate();
    this.#http.closeAllConnections();
    this.#wss.close();
    await closed;
  }

  #upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const path = (req.url ?? '/').split('?', 1)[0] as string;
    const role = ROLES[path];
    if (!role) {
      rejectUpgrade(socket, 404, new TabctlError('E_BAD_REQUEST', `Unknown path ${path}`));
      return;
    }
    const origin = req.headers.origin;
    const denied = this.#auth.checkOrigin(role, origin);
    if (denied) {
      this.#log.warn('connection rejected by origin', { origin, path, remote: req.socket.remoteAddress });
      rejectUpgrade(socket, 403, denied);
      return;
    }
    this.#wss.handleUpgrade(req, socket, head, (ws) => this.#accept(ws, role, req));
  }

  #accept(ws: WebSocket, role: Role, req: IncomingMessage): void {
    const conn = new WsConnection(++this.#nextId, ws, `${req.socket.remoteAddress}:${req.socket.remotePort}`);
    this.#connections.add(conn);
    ws.on('pong', () => {
      conn.alive = true;
    });
    ws.on('message', (data: RawData, isBinary: boolean) => {
      conn.alive = true;
      if (isBinary) return;
      this.#hub.message(conn, (data as Buffer).toString('utf8'));
    });
    ws.on('close', () => {
      this.#connections.delete(conn);
      this.#hub.closed(conn);
    });
    ws.on('error', (error) => this.#log.debug('socket error', { conn: conn.id, error }));
    this.#hub.open(conn, role);
  }

  /** Terminates connections that stayed silent for a whole interval, then pings the rest. */
  #sweep(): void {
    for (const conn of this.#connections) {
      if (!conn.alive) {
        this.#log.info('reaping dead connection', { conn: conn.id, remote: conn.remote });
        conn.socket.terminate();
        continue;
      }
      conn.alive = false;
      conn.socket.ping();
    }
  }
}
