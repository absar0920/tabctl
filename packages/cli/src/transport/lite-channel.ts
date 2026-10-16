import { createHash, randomBytes, randomFillSync } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import type { Channel, ChannelFactory, ChannelHandlers } from '@tabctl/client';
import { MAX_FRAME_BYTES, TabctlError, type WireError } from '@tabctl/protocol';

/**
 * A minimal RFC 6455 WebSocket client for `ws://` connections to the daemon, built on `node:net`.
 * The CLI is a short-lived process: loading the `ws` package costs ~25 ms (it pulls in http,
 * https, tls and zlib), this costs ~1 ms. It speaks exactly what the daemon needs: text frames,
 * fragmentation, ping/pong and close; no extensions. `wss://` falls back to the SDK's `ws` channel.
 */

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_HEADER_BYTES = 64 * 1024;

const OP_CONTINUATION = 0x0;
const OP_TEXT = 0x1;
const OP_BINARY = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

const unavailable = (url: string, detail: string, cause?: unknown) =>
  new TabctlError('E_DAEMON_UNAVAILABLE', `Cannot reach the tabctl daemon at ${url} (${detail})`, { cause });

/** Encodes one masked client frame. */
export function encodeClientFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  const extra = len < 126 ? 0 : len < 65_536 ? 2 : 8;
  const headerLength = 2 + extra + 4;
  const frame = Buffer.allocUnsafe(headerLength + len);
  frame[0] = 0x80 | opcode;
  if (extra === 0) frame[1] = 0x80 | len;
  else if (extra === 2) {
    frame[1] = 0x80 | 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = 0x80 | 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
  }
  const maskAt = 2 + extra;
  randomFillSync(frame, maskAt, 4);
  for (let i = 0; i < len; i++)
    frame[headerLength + i] = (payload[i] as number) ^ (frame[maskAt + (i & 3)] as number);
  return frame;
}

const closePayload = (code: number, reason: string): Buffer => {
  const text = Buffer.from(reason, 'utf8');
  const out = Buffer.allocUnsafe(2 + text.length);
  out.writeUInt16BE(code, 0);
  text.copy(out, 2);
  return out;
};

export class LiteChannel implements Channel {
  readonly #socket: Socket;
  #handlers: ChannelHandlers | undefined;
  readonly #early: string[] = [];
  #closed: { code: number; reason: string } | undefined;
  #closeFrame: { code: number; reason: string } | undefined;
  #closeSent = false;
  /** Received bytes not yet parsed, kept as chunks so big frames are concatenated once. */
  #chunks: Buffer[] = [];
  #length = 0;
  #fragments: Buffer[] = [];
  #fragmentOpcode = 0;
  #fragmentLength = 0;

  constructor(socket: Socket, initial: Buffer) {
    this.#socket = socket;
    socket.on('data', (chunk: Buffer) => this.#onData(chunk));
    socket.on('error', () => {
      // A 'close' event follows.
    });
    socket.on('close', () => {
      const info = this.#closeFrame ?? { code: 1006, reason: '' };
      this.#closed = info;
      this.#handlers?.close(info.code, info.reason);
    });
    if (initial.length > 0) this.#onData(initial);
  }

  send(text: string): void {
    if (this.#closeSent || this.#socket.destroyed) return;
    this.#socket.write(encodeClientFrame(OP_TEXT, Buffer.from(text, 'utf8')));
  }

  close(code = 1000, reason = ''): void {
    if (this.#socket.destroyed) return;
    if (!this.#closeSent) {
      this.#closeSent = true;
      this.#socket.write(encodeClientFrame(OP_CLOSE, closePayload(code, reason)));
    }
    this.#socket.end();
    // The daemon closes the TCP connection after the close handshake; do not wait forever.
    setTimeout(() => this.#socket.destroy(), 1_000).unref();
  }

  listen(handlers: ChannelHandlers): void {
    this.#handlers = handlers;
    for (const text of this.#early.splice(0)) handlers.message(text);
    if (this.#closed) handlers.close(this.#closed.code, this.#closed.reason);
  }

  #onData(chunk: Buffer): void {
    this.#chunks.push(chunk);
    this.#length += chunk.length;
    while (this.#parseFrame()) {
      // keep parsing complete frames
    }
  }

  /** Parses one complete frame from the buffered bytes; false when more bytes are needed. */
  #parseFrame(): boolean {
    if (this.#length < 2) return false;
    const head = this.#peek(Math.min(this.#length, 14));
    const b0 = head[0] as number;
    const b1 = head[1] as number;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let offset = 2;
    if (len === 126) {
      if (head.length < 4) return false;
      len = head.readUInt16BE(2);
      offset = 4;
    } else if (len === 127) {
      if (head.length < 10) return false;
      const big = head.readBigUInt64BE(2);
      if (big > BigInt(MAX_FRAME_BYTES)) return this.#fail(1009, 'frame too large');
      len = Number(big);
      offset = 10;
    }
    if (len > MAX_FRAME_BYTES) return this.#fail(1009, 'frame too large');
    const maskOffset = offset;
    if (masked) offset += 4;
    if (this.#length < offset + len) return false;
    const frame = this.#take(offset + len);
    const payload = frame.subarray(offset);
    if (masked) {
      for (let i = 0; i < payload.length; i++)
        payload[i] = (payload[i] as number) ^ (frame[maskOffset + (i & 3)] as number);
    }
    this.#onFrame((b0 & 0x80) !== 0, b0 & 0x0f, payload);
    return !this.#socket.destroyed;
  }

  #onFrame(fin: boolean, opcode: number, payload: Buffer): void {
    switch (opcode) {
      case OP_TEXT:
      case OP_BINARY:
        if (fin) this.#deliver(opcode, payload);
        else {
          this.#fragmentOpcode = opcode;
          this.#fragments = [payload];
          this.#fragmentLength = payload.length;
        }
        return;
      case OP_CONTINUATION:
        this.#fragments.push(payload);
        this.#fragmentLength += payload.length;
        if (this.#fragmentLength > MAX_FRAME_BYTES) {
          this.#fail(1009, 'message too large');
          return;
        }
        if (fin) {
          const message = Buffer.concat(this.#fragments, this.#fragmentLength);
          this.#fragments = [];
          this.#fragmentLength = 0;
          this.#deliver(this.#fragmentOpcode, message);
        }
        return;
      case OP_PING:
        if (!this.#closeSent) this.#socket.write(encodeClientFrame(OP_PONG, payload));
        return;
      case OP_PONG:
        return;
      case OP_CLOSE: {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
        this.#closeFrame = { code, reason };
        if (!this.#closeSent) {
          this.#closeSent = true;
          this.#socket.write(
            encodeClientFrame(OP_CLOSE, payload.length >= 2 ? payload.subarray(0, 2) : Buffer.alloc(0)),
          );
        }
        this.#socket.end();
        return;
      }
      default:
        this.#fail(1002, `unknown opcode ${opcode}`);
    }
  }

  #deliver(opcode: number, payload: Buffer): void {
    // Binary frames are not part of the protocol; ignore them like the SDK's channel does.
    if (opcode !== OP_TEXT) return;
    const text = payload.toString('utf8');
    if (this.#handlers) this.#handlers.message(text);
    else this.#early.push(text);
  }

  #fail(code: number, reason: string): false {
    this.#closeFrame = { code, reason };
    this.close(code, reason);
    this.#socket.destroy();
    return false;
  }

  /** The first `n` buffered bytes without consuming them. */
  #peek(n: number): Buffer {
    const first = this.#chunks[0] as Buffer;
    if (first.length >= n) return first;
    return Buffer.concat(this.#chunks, this.#length).subarray(0, n);
  }

  /** Consumes and returns the first `n` buffered bytes. */
  #take(n: number): Buffer {
    const first = this.#chunks[0] as Buffer;
    let out: Buffer;
    if (first.length >= n) {
      out = first.subarray(0, n);
      if (first.length === n) this.#chunks.shift();
      else this.#chunks[0] = first.subarray(n);
    } else {
      const all = Buffer.concat(this.#chunks, this.#length);
      out = all.subarray(0, n);
      this.#chunks = all.length > n ? [all.subarray(n)] : [];
    }
    this.#length -= n;
    return out;
  }
}

/** Error for a refused upgrade: the daemon answers with a JSON body `{ok:false, error}`. */
function upgradeError(url: string, status: number, body: string): TabctlError {
  try {
    const parsed = JSON.parse(body) as { error?: WireError };
    if (parsed.error?.code) return TabctlError.fromWire(parsed.error);
  } catch {
    // not JSON
  }
  if (status === 403)
    return new TabctlError('E_UNAUTHORIZED', 'The daemon refused the connection (HTTP 403)');
  return unavailable(url, `HTTP ${status}`);
}

/** {@link ChannelFactory} using {@link LiteChannel} for `ws://` URLs. */
export const openLiteChannel: ChannelFactory = async (url, options) => {
  const target = new URL(url);
  if (target.protocol !== 'ws:') {
    const { openWebSocketChannel } = await import('@tabctl/client');
    return openWebSocketChannel(url, options);
  }
  const host = target.hostname.replace(/^\[|\]$/g, '');
  const port = Number(target.port || 80);
  const path = `${target.pathname || '/'}${target.search}`;
  const key = randomBytes(16).toString('base64');
  const expectedAccept = createHash('sha1')
    .update(key + GUID)
    .digest('base64');

  return new Promise<Channel>((resolve, reject) => {
    const socket = connect({ host, port });
    socket.setNoDelay(true);
    let settled = false;
    let buffer: Buffer = Buffer.alloc(0);
    let status = 0;
    let bodyLength = -1;
    let bodyStart = -1;
    const fail = (error: TabctlError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    const timer = setTimeout(() => fail(unavailable(url, 'connect timeout')), options.connectTimeoutMs);
    const finishBody = () => fail(upgradeError(url, status, buffer.subarray(bodyStart).toString('utf8')));
    const onData = (chunk: Buffer) => {
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      if (bodyStart >= 0) {
        if (bodyLength >= 0 && buffer.length - bodyStart >= bodyLength) finishBody();
        return;
      }
      const end = buffer.indexOf('\r\n\r\n');
      if (end === -1) {
        if (buffer.length > MAX_HEADER_BYTES) fail(unavailable(url, 'oversized HTTP response'));
        return;
      }
      const lines = buffer.subarray(0, end).toString('latin1').split('\r\n');
      status = Number((lines[0] ?? '').split(' ')[1]);
      const headers = new Map<string, string>();
      for (const line of lines.slice(1)) {
        const colon = line.indexOf(':');
        if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
      }
      if (status !== 101) {
        bodyStart = end + 4;
        bodyLength = Number(headers.get('content-length') ?? -1);
        if (bodyLength >= 0 && buffer.length - bodyStart >= bodyLength) finishBody();
        return;
      }
      if (headers.get('sec-websocket-accept') !== expectedAccept) {
        fail(unavailable(url, 'invalid WebSocket handshake'));
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket.off('data', onData);
      resolve(new LiteChannel(socket, buffer.subarray(end + 4)));
    };
    socket.on('data', onData);
    socket.once('end', () => {
      if (bodyStart >= 0) finishBody();
      else fail(unavailable(url, 'connection closed during handshake'));
    });
    socket.once('error', (error: NodeJS.ErrnoException) =>
      fail(unavailable(url, error.code ?? error.message, error)),
    );
    socket.once('connect', () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\nHost: ${target.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nUser-Agent: tabctl\r\n\r\n`,
      );
    });
  });
};
