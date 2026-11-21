import { type Frame, type RequestFrame, TABCTL_VERSION, TabctlError } from '@tabctl/protocol';
import { describe, expect, it, vi } from 'vitest';
import type { Channel, ChannelHandlers } from '../src/channel.js';
import { TabctlClient } from '../src/client.js';
import { EventStream, eventMatches } from '../src/events.js';

class FakeChannel implements Channel {
  readonly sent: Frame[] = [];
  handlers: ChannelHandlers | undefined;
  closedWith: { code: number; reason: string } | undefined;
  /** Auto-reply for every request. */
  reply: ((req: RequestFrame) => Frame | undefined) | undefined;

  listen(handlers: ChannelHandlers): void {
    this.handlers = handlers;
  }

  send(text: string): void {
    const frame = JSON.parse(text) as Frame;
    this.sent.push(frame);
    if (frame.t === 'hello') this.receive({ t: 'welcome', v: 1, daemonVersion: '9.9.9' });
    if (frame.t === 'req' && this.reply) {
      const answer = this.reply(frame);
      if (answer) queueMicrotask(() => this.receive(answer));
    }
  }

  close(code = 1000, reason = ''): void {
    if (this.closedWith) return;
    this.closedWith = { code, reason };
    this.handlers?.close(code, reason);
  }

  receive(frame: Frame | string): void {
    this.handlers?.message(typeof frame === 'string' ? frame : JSON.stringify(frame));
  }

  requests(): RequestFrame[] {
    return this.sent.filter((f): f is RequestFrame => f.t === 'req');
  }
}

const connected = async (setup?: (c: FakeChannel) => void) => {
  const channel = new FakeChannel();
  setup?.(channel);
  const client = await TabctlClient.connect({
    url: 'ws://127.0.0.1:1',
    token: 'tok',
    env: {},
    channelFactory: async () => channel,
    clientName: 'test',
  });
  return { channel, client };
};

describe('TabctlClient handshake', () => {
  it('sends hello with token and client info, and exposes the daemon version', async () => {
    const { channel, client } = await connected();
    expect(channel.sent[0]).toEqual({
      t: 'hello',
      v: 1,
      role: 'client',
      token: 'tok',
      client: { name: 'test', version: TABCTL_VERSION },
    });
    expect(client.daemonVersion).toBe('9.9.9');
    expect(client.endpoint?.url).toBe('ws://127.0.0.1:1/client');
  });

  it('maps handshake rejections to TabctlErrors', async () => {
    const reject = (frame: Frame | undefined, close?: number) => {
      const channel = new FakeChannel();
      channel.send = (text) => {
        channel.sent.push(JSON.parse(text));
        if (frame) channel.receive(frame);
        if (close) channel.close(close, 'E_UNAUTHORIZED');
      };
      return TabctlClient.handshake(channel, { token: 'x', connectTimeoutMs: 50 });
    };
    await expect(
      reject({ t: 'res', id: 'hello', ok: false, error: { code: 'E_UNAUTHORIZED', message: 'Wrong token' } }),
    ).rejects.toMatchObject({ code: 'E_UNAUTHORIZED', message: 'Wrong token' });
    await expect(reject(undefined, 4401)).rejects.toMatchObject({ code: 'E_UNAUTHORIZED' });
    await expect(reject(undefined, 1006)).rejects.toMatchObject({ code: 'E_DAEMON_UNAVAILABLE' });
    await expect(reject(undefined)).rejects.toMatchObject({ code: 'E_DAEMON_UNAVAILABLE' });
  });
});

describe('TabctlClient.call', () => {
  it('sends requests with target/timeout and resolves results', async () => {
    const { channel, client } = await connected((c) => {
      c.reply = (req) => ({ t: 'res', id: req.id, ok: true, result: { method: req.method } });
    });
    const [a, b] = await Promise.all([
      client.call('tab.list', undefined, { target: 'work', timeoutMs: 500 }),
      client.call('tab.info', { tab: 1 }),
    ]);
    expect(a).toEqual({ method: 'tab.list' });
    expect(b).toEqual({ method: 'tab.info' });
    const [r1, r2] = channel.requests();
    expect(r1).toEqual({ t: 'req', id: '1', method: 'tab.list', target: 'work', timeoutMs: 500 });
    expect(r2).toEqual({ t: 'req', id: '2', method: 'tab.info', params: { tab: 1 } });
  });

  it('rejects with the wire error', async () => {
    const { client } = await connected((c) => {
      c.reply = (req) => ({
        t: 'res',
        id: req.id,
        ok: false,
        error: { code: 'E_NO_BROWSER', message: 'none', data: { x: 1 } },
      });
    });
    const error = await client.call('tab.list').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TabctlError);
    expect(error).toMatchObject({ code: 'E_NO_BROWSER', message: 'none', data: { x: 1 }, exitCode: 4 });
    expect((error as TabctlError).hint).toMatch(/tabctl launch/);
  });

  it('fails pending calls when the connection drops and refuses new ones', async () => {
    const { channel, client } = await connected();
    const pending = client.call('tab.list');
    channel.close(1006, 'gone');
    await expect(pending).rejects.toMatchObject({ code: 'E_DAEMON_UNAVAILABLE', message: /gone/ });
    await expect(client.call('tab.list')).rejects.toMatchObject({ code: 'E_DAEMON_UNAVAILABLE' });
    expect(client.isClosed).toBe(true);
    await client.closed;
  });

  it('gives up on a silent daemon after timeoutMs plus grace', async () => {
    vi.useFakeTimers();
    try {
      const { client } = await connected();
      const pending = client.call('tab.list', {}, { timeoutMs: 100 }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(2_100);
      expect(await pending).toMatchObject({ code: 'E_TIMEOUT' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not give up at once on huge timeouts (setTimeout overflow)', async () => {
    vi.useFakeTimers();
    try {
      const { channel, client } = await connected();
      let settled = false;
      const pending = client.call('wait.time', { ms: 3000 }, { timeoutMs: 99_999_999_999 });
      void pending.then(
        () => (settled = true),
        () => (settled = true),
      );
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).toBe(false);
      const req = channel.requests().at(-1) as RequestFrame;
      channel.receive({ t: 'res', id: req.id, ok: true, result: { waitedMs: 3000 } });
      await expect(pending).resolves.toEqual({ waitedMs: 3000 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('supports AbortSignal', async () => {
    const { client } = await connected();
    const controller = new AbortController();
    const pending = client.call('tab.list', {}, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'E_INTERNAL', message: 'Request aborted' });
    await expect(
      client.call('x', {}, { signal: AbortSignal.abort(new DOMException('t', 'TimeoutError')) }),
    ).rejects.toMatchObject({
      code: 'E_TIMEOUT',
    });
  });

  it('answers pings and ignores junk and unknown ids', async () => {
    const { channel } = await connected();
    channel.receive({ t: 'ping', ts: 7 });
    channel.receive('not json');
    channel.receive({ t: 'res', id: 'zzz', ok: true, result: 1 });
    expect(channel.sent.at(-1)).toEqual({ t: 'pong', ts: 7 });
  });

  it('batch() sends a batch request', async () => {
    const { channel, client } = await connected((c) => {
      c.reply = (req) => ({
        t: 'res',
        id: req.id,
        ok: true,
        result: { results: [], completed: 0, failed: 0 },
      });
    });
    await client.batch([{ method: 'tab.list' }], { stopOnError: false, target: 'b' });
    expect(channel.requests()[0]).toMatchObject({
      method: 'batch',
      target: 'b',
      params: { steps: [{ method: 'tab.list' }], stopOnError: false },
    });
  });
});

describe('TabctlClient.subscribe', () => {
  it('delivers matching events to each stream and ends streams on close', async () => {
    const { channel, client } = await connected((c) => {
      c.reply = (req) => ({
        t: 'res',
        id: req.id,
        ok: true,
        result: req.target ? { subscribed: ['*'], instanceId: 'i-2' } : { subscribed: ['*'] },
      });
    });
    const tabs = await client.subscribe(['tab.']);
    const fromI2 = await client.subscribe([], { target: 'b' });
    expect(channel.requests()[0]).toMatchObject({ method: 'events.subscribe', params: { events: ['tab.'] } });
    channel.receive({ t: 'evt', event: 'console.message', instanceId: 'i-1', data: 1 });
    channel.receive({ t: 'evt', event: 'tab.created', instanceId: 'i-1', data: 2 });
    channel.receive({ t: 'evt', event: 'tab.removed', instanceId: 'i-2', data: 3 });
    expect((await tabs.next()).value).toMatchObject({ event: 'tab.created', data: 2 });
    expect((await tabs.next()).value).toMatchObject({ event: 'tab.removed', data: 3 });
    expect((await fromI2.next()).value).toMatchObject({ data: 3 });
    const waiting = tabs.next();
    channel.close(1000, '');
    expect(await waiting).toEqual({ value: undefined, done: true });
    expect(fromI2.closed).toBe(true);
  });

  it('keeps events that arrive in the same read as the subscription answer', async () => {
    const { channel, client } = await connected((c) => {
      // One socket chunk: the answer and the first events are dispatched in one synchronous loop.
      c.reply = (req) => {
        queueMicrotask(() => {
          const answer = req.target ? { subscribed: ['*'], instanceId: 'i-2' } : { subscribed: ['*'] };
          c.receive({ t: 'res', id: req.id, ok: true, result: answer });
          c.receive({ t: 'evt', event: 'tab.updated', instanceId: 'i-1', data: 'first' });
          c.receive({ t: 'evt', event: 'tab.updated', instanceId: 'i-2', data: 'second' });
        });
        return undefined;
      };
    });
    const all = await client.subscribe(['tab.updated']);
    expect((await all.next()).value).toMatchObject({ data: 'first' });
    expect((await all.next()).value).toMatchObject({ data: 'second' });
    const targeted = await client.subscribe(['tab.updated'], { target: 'b' });
    expect(targeted.instanceId).toBe('i-2');
    // Buffered before the answer named the instance: only that instance's events are kept.
    expect((await targeted.next()).value).toMatchObject({ data: 'second' });
    channel.close(1000, '');
    expect(await targeted.next()).toEqual({ value: undefined, done: true });
  });

  it('a refused subscription leaves no stream behind', async () => {
    const { channel, client } = await connected((c) => {
      c.reply = (req) => ({
        t: 'res',
        id: req.id,
        ok: false,
        error: { code: 'E_NO_BROWSER', message: 'no browser' },
      });
    });
    await expect(client.subscribe([], { target: 'nope' })).rejects.toMatchObject({ code: 'E_NO_BROWSER' });
    channel.reply = (req) => ({ t: 'res', id: req.id, ok: true, result: { subscribed: ['*'] } });
    const stream = await client.subscribe();
    channel.receive({ t: 'evt', event: 'a', data: 1 });
    expect((await stream.next()).value).toMatchObject({ data: 1 });
  });

  it('for-await loops can break out', async () => {
    const { channel, client } = await connected((c) => {
      c.reply = (req) => ({ t: 'res', id: req.id, ok: true, result: { subscribed: ['*'] } });
    });
    const stream = await client.subscribe();
    channel.receive({ t: 'evt', event: 'a', data: 1 });
    channel.receive({ t: 'evt', event: 'b', data: 2 });
    const seen: string[] = [];
    for await (const evt of stream) {
      seen.push(evt.event);
      if (seen.length === 2) break;
    }
    expect(seen).toEqual(['a', 'b']);
    expect(stream.closed).toBe(true);
  });
});

describe('EventStream', () => {
  it('drops the oldest events beyond its buffer and drains after end()', async () => {
    const stream = new EventStream([], undefined, () => {});
    for (let i = 0; i < 10_005; i++) stream.push({ t: 'evt', event: 'x', data: i });
    expect(stream.dropped).toBe(5);
    stream.end();
    expect((await stream.next()).value).toMatchObject({ data: 5 });
  });

  it('matches patterns', () => {
    expect(eventMatches([], 'a.b')).toBe(true);
    expect(eventMatches(['*'], 'a.b')).toBe(true);
    expect(eventMatches(['a.'], 'a.b')).toBe(true);
    expect(eventMatches(['a'], 'a.b')).toBe(false);
  });
});
