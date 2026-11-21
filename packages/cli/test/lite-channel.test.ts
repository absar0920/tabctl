import { createHash } from 'node:crypto';
import { createServer as createHttpServer, type Server } from 'node:http';
import { type AddressInfo, createServer as createNetServer } from 'node:net';
import { TabctlClient } from '@tabctl/client';
import { TabctlError } from '@tabctl/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';
import { encodeClientFrame, openLiteChannel } from '../src/transport/lite-channel.js';
import { startEnv, type TestEnv, until } from './helpers.js';

const OPTS = { connectTimeoutMs: 2_000 };

const listen = (server: Server | ReturnType<typeof createNetServer>) =>
  new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)),
  );

describe('LiteChannel against the ws library', () => {
  let http: Server;
  let wss: WebSocketServer;
  let port: number;
  let onConnection: (socket: WebSocket) => void = () => {};

  beforeAll(async () => {
    http = createHttpServer((_req, res) => {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: { code: 'E_UNAUTHORIZED', message: 'Origin refused' } }));
    });
    wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
    http.on('upgrade', (req, socket, head) => {
      if (req.url === '/forbidden') {
        const body = JSON.stringify({
          ok: false,
          error: { code: 'E_UNAUTHORIZED', message: 'Origin refused' },
        });
        socket.end(
          `HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
        );
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws));
    });
    port = await listen(http);
  });

  afterAll(async () => {
    wss.close();
    await new Promise((r) => http.close(r));
  });

  it('exchanges text frames of every length class, including fragmented and multi-MB ones', async () => {
    const received: string[] = [];
    onConnection = (ws) => {
      ws.on('message', (data, isBinary) => {
        const text = (data as Buffer).toString();
        // Echo back; long messages fragmented in three parts.
        if (text.length > 1000) {
          const third = Math.ceil(text.length / 3);
          ws.send(text.slice(0, third), { fin: false, binary: isBinary });
          ws.send(text.slice(third, 2 * third), { fin: false });
          ws.send(text.slice(2 * third), { fin: true });
        } else ws.send(text);
      });
    };
    const channel = await openLiteChannel(`ws://127.0.0.1:${port}/x`, OPTS);
    channel.listen({ message: (t) => received.push(t), close: () => {} });
    const messages = ['a', 'é'.repeat(100), 'x'.repeat(70_000), 'y'.repeat(3 * 1024 * 1024 + 7)];
    for (const m of messages) channel.send(m);
    await until(() => received.length === messages.length, 10_000);
    expect(received).toEqual(messages);
    channel.close();
  });

  it('answers pings and reports the close code and reason', async () => {
    let pong = false;
    let server: WebSocket | undefined;
    onConnection = (ws) => {
      server = ws;
      ws.on('pong', (data) => {
        pong = data.toString() === 'hi';
      });
      ws.ping('hi');
    };
    const closed: { code: number; reason: string }[] = [];
    const channel = await openLiteChannel(`ws://127.0.0.1:${port}/`, OPTS);
    channel.listen({ message: () => {}, close: (code, reason) => closed.push({ code, reason }) });
    await until(() => pong);
    server?.close(4409, 'replaced');
    await until(() => closed.length === 1);
    expect(closed).toEqual([{ code: 4409, reason: 'replaced' }]);
  });

  it('buffers frames that arrive before listen() and delivers a close after them', async () => {
    onConnection = (ws) => {
      ws.send('early');
      ws.close(1000, 'bye');
    };
    const channel = await openLiteChannel(`ws://127.0.0.1:${port}/`, OPTS);
    await new Promise((r) => setTimeout(r, 100));
    const events: string[] = [];
    channel.listen({ message: (t) => events.push(t), close: (code) => events.push(`close ${code}`) });
    expect(events).toEqual(['early', 'close 1000']);
  });

  it('turns refused upgrades into the daemon error', async () => {
    const error = await openLiteChannel(`ws://127.0.0.1:${port}/forbidden`, OPTS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TabctlError);
    expect(error).toMatchObject({ code: 'E_UNAUTHORIZED', message: 'Origin refused' });
  });

  it('fails with E_DAEMON_UNAVAILABLE when nothing listens', async () => {
    const error = await openLiteChannel('ws://127.0.0.1:1/', OPTS).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'E_DAEMON_UNAVAILABLE' });
  });
});

describe('LiteChannel against hostile or odd servers', () => {
  it('rejects a bad Sec-WebSocket-Accept and handles byte-by-byte delivery', async () => {
    let mode: 'bad-accept' | 'trickle' = 'bad-accept';
    const server = createNetServer((socket) => {
      // The client hangs up on a bad handshake while bytes are still trickling out (EPIPE on macOS).
      socket.on('error', () => undefined);
      socket.once('data', (req) => {
        const key = /Sec-WebSocket-Key: (.+)\r\n/.exec(req.toString())?.[1] ?? '';
        const accept =
          mode === 'bad-accept'
            ? 'nope'
            : createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
        const response = Buffer.concat([
          Buffer.from(
            `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
          ),
          // An unmasked server text frame "hello" (FIN, opcode 1).
          Buffer.from([0x81, 5, ...Buffer.from('hello')]),
        ]);
        let i = 0;
        const tick = () => {
          if (i >= response.length || socket.destroyed) return;
          socket.write(response.subarray(i, i + 1));
          i++;
          setImmediate(tick);
        };
        tick();
      });
    });
    const port = await listen(server);
    const bad = await openLiteChannel(`ws://127.0.0.1:${port}/`, OPTS).catch((e: unknown) => e);
    expect(bad).toMatchObject({
      code: 'E_DAEMON_UNAVAILABLE',
      message: expect.stringContaining('invalid WebSocket handshake'),
    });
    mode = 'trickle';
    const channel = await openLiteChannel(`ws://127.0.0.1:${port}/`, OPTS);
    const got: string[] = [];
    channel.listen({ message: (t) => got.push(t), close: () => {} });
    await until(() => got.length === 1);
    expect(got).toEqual(['hello']);
    channel.close();
    await new Promise((r) => server.close(r));
  });

  it('times out when the server never answers the upgrade', async () => {
    // Reads (so it notices the client hanging up) but never answers.
    const server = createNetServer((socket) => socket.resume());
    const port = await listen(server);
    const started = Date.now();
    const error = await openLiteChannel(`ws://127.0.0.1:${port}/`, { connectTimeoutMs: 100 }).catch(
      (e: unknown) => e,
    );
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(error).toMatchObject({
      code: 'E_DAEMON_UNAVAILABLE',
      message: expect.stringContaining('connect timeout'),
    });
    await new Promise((r) => server.close(r));
  });

  it('encodes masked frames with 7-, 16- and 64-bit lengths', () => {
    expect(encodeClientFrame(1, Buffer.alloc(5)).subarray(0, 2)).toEqual(Buffer.from([0x81, 0x85]));
    const mid = encodeClientFrame(1, Buffer.alloc(300));
    expect([mid[1], mid.readUInt16BE(2)]).toEqual([0x80 | 126, 300]);
    const big = encodeClientFrame(1, Buffer.alloc(70_000));
    expect([big[1], Number(big.readBigUInt64BE(2))]).toEqual([0x80 | 127, 70_000]);
    expect(big.length).toBe(2 + 8 + 4 + 70_000);
  });
});

describe('LiteChannel with the real daemon', () => {
  let env: TestEnv;

  beforeAll(async () => {
    env = await startEnv();
  });

  afterAll(async () => {
    await env.cleanup();
  });

  it('performs the tabctl handshake and calls', async () => {
    const client = await TabctlClient.connect({
      url: env.daemon.url,
      token: env.daemon.token,
      env: {},
      channelFactory: openLiteChannel,
    });
    const status = await client.call<{ version: string }>('daemon.status');
    expect(status.version).toBe('0.1.1');
    await client.close();
  });

  it('reports a wrong token as E_UNAUTHORIZED', async () => {
    const error = await TabctlClient.connect({
      url: env.daemon.url,
      token: 'bad',
      env: {},
      channelFactory: openLiteChannel,
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'E_UNAUTHORIZED' });
  });
});
