import { MAX_FRAME_BYTES, TabctlError } from '@tabctl/protocol';
import type { WebSocket } from 'ws';

export interface ChannelHandlers {
  message(text: string): void;
  close(code: number, reason: string): void;
}

/** A connected, text-frame duplex (a WebSocket in production, a fake in unit tests). */
export interface Channel {
  send(text: string): void;
  close(code?: number, reason?: string): void;
  /** Starts delivering frames; frames received earlier are buffered and delivered first. */
  listen(handlers: ChannelHandlers): void;
}

export type ChannelFactory = (url: string, options: { connectTimeoutMs: number }) => Promise<Channel>;

/** WebSocket readyState values (the `ws` class is loaded lazily, so its constants are not at hand). */
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

const unavailable = (url: string, cause: unknown, detail?: string) =>
  new TabctlError(
    'E_DAEMON_UNAVAILABLE',
    `Cannot reach the tabctl daemon at ${url}${detail ? ` (${detail})` : ''}`,
    {
      cause,
    },
  );

class WsChannel implements Channel {
  readonly #socket: WebSocket;
  #handlers: ChannelHandlers | undefined;
  readonly #early: string[] = [];
  #closed: { code: number; reason: string } | undefined;

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.on('message', (data, isBinary) => {
      if (isBinary) return;
      const text = (data as Buffer).toString('utf8');
      if (this.#handlers) this.#handlers.message(text);
      else this.#early.push(text);
    });
    socket.on('close', (code, reason) => {
      const info = { code, reason: reason.toString('utf8') };
      if (this.#handlers) this.#handlers.close(info.code, info.reason);
      else this.#closed = info;
    });
  }

  send(text: string): void {
    if (this.#socket.readyState === OPEN) this.#socket.send(text);
  }

  close(code = 1000, reason = ''): void {
    if (this.#socket.readyState === CLOSED) return;
    if (this.#socket.readyState === CLOSING) {
      this.#socket.terminate();
      return;
    }
    this.#socket.close(code, reason);
  }

  listen(handlers: ChannelHandlers): void {
    this.#handlers = handlers;
    for (const text of this.#early.splice(0)) handlers.message(text);
    if (this.#closed) handlers.close(this.#closed.code, this.#closed.reason);
  }
}

/**
 * Opens a WebSocket to the daemon (no Origin header, permessage-deflate off). `ws` (and with it
 * http, https, tls and zlib, ~25 ms) is loaded on first use, so importing the SDK stays cheap.
 */
export const openWebSocketChannel: ChannelFactory = async (url, { connectTimeoutMs }) => {
  const { WebSocket } = await import('ws');
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, {
      perMessageDeflate: false,
      maxPayload: MAX_FRAME_BYTES,
      handshakeTimeout: connectTimeoutMs,
    });
    const fail = (error: TabctlError) => {
      socket.removeAllListeners();
      socket.on('error', () => {});
      socket.terminate();
      reject(error);
    };
    socket.once('open', () => {
      socket.removeAllListeners('error');
      socket.removeAllListeners('unexpected-response');
      socket.on('error', () => {
        // Surfaces as 'close'.
      });
      resolve(new WsChannel(socket));
    });
    socket.once('unexpected-response', (_req, res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        let error: TabctlError;
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            error?: { code: string; message: string };
          };
          error = body.error
            ? TabctlError.fromWire(body.error as Parameters<typeof TabctlError.fromWire>[0])
            : unavailable(url, undefined, `HTTP ${res.statusCode}`);
        } catch (cause) {
          error =
            res.statusCode === 403
              ? new TabctlError('E_UNAUTHORIZED', `The daemon refused the connection (HTTP 403)`)
              : unavailable(url, cause, `HTTP ${res.statusCode}`);
        }
        fail(error);
      });
      res.on('error', (cause: Error) => fail(unavailable(url, cause, cause.message)));
    });
    socket.once('error', (cause: NodeJS.ErrnoException) =>
      fail(unavailable(url, cause, cause.code ?? cause.message)),
    );
  });
};
