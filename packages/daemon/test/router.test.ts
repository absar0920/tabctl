import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeFrame, TabctlError } from '@tabctl/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DaemonHandler } from '../src/handlers/types.js';
import { DefaultInstanceRegistry } from '../src/instances.js';
import { DefaultRouter, FAST_PATH_MIN_BYTES } from '../src/router.js';
import { clientSession, extSession, fake, memoryConfig, memoryLogger } from './fakes.js';

const setup = (handlers: Record<string, DaemonHandler> = {}) => {
  const instances = new DefaultInstanceRegistry(memoryConfig());
  const { log, sink } = memoryLogger();
  const router = new DefaultRouter(instances, new Map(Object.entries(handlers)), log, {
    defaultTimeoutMs: 1_000,
  });
  const ext = extSession('chrome-1');
  instances.add(ext);
  const client = clientSession();
  const forwarded = () =>
    fake(ext.conn)
      .frames()
      .filter((f) => f.t === 'req');
  const respond = (id: string, result: unknown) =>
    router.handleExtensionResponse(ext, encodeFrame({ t: 'res', id, ok: true, result }));
  return { router, instances, ext, client, forwarded, respond, sink };
};

describe('DefaultRouter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('forwards under a fresh id and maps the answer back to the client id', () => {
    const { router, client, forwarded, respond } = setup();
    router.handleClientRequest(client, { t: 'req', id: 'c-1', method: 'tab.info', params: { tab: 3 } });
    const [req] = forwarded();
    expect(req).toMatchObject({ t: 'req', method: 'tab.info', params: { tab: 3 }, timeoutMs: 1_000 });
    expect(req?.t === 'req' && req.id).not.toBe('c-1');
    respond((req as { id: string }).id, { title: 'x' });
    expect(fake(client.conn).last()).toEqual({ t: 'res', id: 'c-1', ok: true, result: { title: 'x' } });
    expect(router.pendingCount).toBe(0);
    expect(client.inflight.size).toBe(0);
  });

  it('sends exactly one response: duplicates and late answers are dropped', () => {
    const { router, client, forwarded, respond } = setup();
    router.handleClientRequest(client, { t: 'req', id: 'a', method: 'tab.info', timeoutMs: 100 });
    const id = (forwarded()[0] as { id: string }).id;
    vi.advanceTimersByTime(100);
    expect(fake(client.conn).last()).toMatchObject({ id: 'a', ok: false, error: { code: 'E_TIMEOUT' } });
    respond(id, 'late');
    respond(id, 'later');
    expect(fake(client.conn).sent).toHaveLength(1);
    expect(router.pendingCount).toBe(0);
  });

  it('ignores answers from an instance the request was not sent to', () => {
    const { router, client, instances, forwarded } = setup();
    const other = extSession('other');
    instances.add(other);
    router.handleClientRequest(client, { t: 'req', id: 'a', method: 'tab.info', target: 'chrome-1' });
    const id = (forwarded()[0] as { id: string }).id;
    router.handleExtensionResponse(other, encodeFrame({ t: 'res', id, ok: true, result: 'spoofed' }));
    expect(fake(client.conn).sent).toHaveLength(0);
    expect(router.pendingCount).toBe(1);
  });

  it('passes large responses through without re-serializing them', () => {
    const { router, client, ext, forwarded } = setup();
    router.handleClientRequest(client, { t: 'req', id: 'big"one', method: 'capture.screenshot' });
    const id = (forwarded()[0] as { id: string }).id;
    const payload = 'A'.repeat(FAST_PATH_MIN_BYTES);
    // Unusual spacing proves the text is forwarded verbatim.
    const text = `{"t":"res","id":"${id}","ok":true,  "result": {"data":"${payload}"}}`;
    router.handleExtensionResponse(ext, text);
    const sent = fake(client.conn).sent[0] as string;
    expect(sent).toBe(`{"t":"res","id":"big\\"one","ok":true,  "result": {"data":"${payload}"}}`);
    expect(JSON.parse(sent)).toMatchObject({ id: 'big"one', result: { data: payload } });
  });

  it('fails everything pending on an instance when it disconnects', () => {
    const { router, client, ext } = setup();
    router.handleClientRequest(client, { t: 'req', id: '1', method: 'tab.info' });
    router.handleClientRequest(client, { t: 'req', id: '2', method: 'tab.list' });
    router.extensionClosed(ext);
    const codes = fake(client.conn)
      .frames()
      .map((f) => (f.t === 'res' && !f.ok ? [f.id, f.error.code] : null));
    expect(codes).toEqual([
      ['1', 'E_BROWSER_DISCONNECTED'],
      ['2', 'E_BROWSER_DISCONNECTED'],
    ]);
    expect(ext.pending.size).toBe(0);
  });

  it('cancels requests of a closed client silently', () => {
    const { router, client, forwarded, respond } = setup();
    router.handleClientRequest(client, { t: 'req', id: '1', method: 'tab.info' });
    router.clientClosed(client);
    expect(router.pendingCount).toBe(0);
    respond((forwarded()[0] as { id: string }).id, 'x');
    vi.advanceTimersByTime(5_000);
    expect(fake(client.conn).sent).toHaveLength(0);
  });

  it('runs daemon handlers with a deadline and aborts them on timeout', async () => {
    let aborted = false;
    const { router, client } = setup({
      'wait.time': (_p, ctx) =>
        new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => {
            aborted = true;
            reject(ctx.signal.reason);
          });
        }),
    });
    router.handleClientRequest(client, {
      t: 'req',
      id: 'w',
      method: 'wait.time',
      params: { ms: 10 },
      timeoutMs: 50,
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(aborted).toBe(true);
    expect(fake(client.conn).frames()).toEqual([
      expect.objectContaining({ id: 'w', ok: false, error: expect.objectContaining({ code: 'E_TIMEOUT' }) }),
    ]);
  });

  it('stretches the default timeout to cover a command’s own wait budget', () => {
    const { router, client, forwarded } = setup();
    router.handleClientRequest(client, {
      t: 'req',
      id: '1',
      method: 'wait.selector',
      params: { locator: '#a', timeoutMs: 5_000 },
    });
    expect(forwarded()[0]).toMatchObject({ timeoutMs: 6_000 });
    router.handleClientRequest(client, {
      t: 'req',
      id: '2',
      method: 'wait.selector',
      params: { locator: '#a', timeoutMs: 5_000 },
      timeoutMs: 200,
    });
    expect(forwarded()[1]).toMatchObject({ timeoutMs: 200 });
  });

  it('lets daemon handlers call other commands within the same budget', async () => {
    const { router, client, forwarded, respond } = setup({
      'script.exec': (_p, ctx) => ctx.call('js.run', { code: 'return 1' }),
    });
    router.handleClientRequest(client, {
      t: 'req',
      id: 's',
      method: 'script.exec',
      params: { name: 'x' },
      timeoutMs: 500,
    });
    await vi.advanceTimersByTimeAsync(0);
    const req = forwarded()[0] as { id: string; timeoutMs: number; params: unknown };
    expect(req.params).toEqual({ code: 'return 1', world: 'main' });
    expect(req.timeoutMs).toBeLessThanOrEqual(500);
    respond(req.id, { value: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(fake(client.conn).last()).toEqual({ t: 'res', id: 's', ok: true, result: { value: 1 } });
  });

  it('passes the named agent group on, also to calls made by daemon commands', async () => {
    const { router, client, forwarded, respond } = setup({
      'script.exec': (_p, ctx) => ctx.call('js.run', { code: 'return 1' }),
    });
    router.handleClientRequest(client, { t: 'req', id: 'a', method: 'tab.info', group: 'shop' });
    expect(forwarded()[0]).toMatchObject({ method: 'tab.info', group: 'shop' });
    router.handleClientRequest(client, { t: 'req', id: 'b', method: 'tab.info' });
    expect(forwarded()[1]).not.toHaveProperty('group');
    router.handleClientRequest(client, {
      t: 'req',
      id: 's',
      method: 'script.exec',
      params: { name: 'x' },
      group: 'shop',
    });
    await vi.advanceTimersByTimeAsync(0);
    const step = forwarded()[2] as { id: string; method: string; group?: string };
    expect(step).toMatchObject({ method: 'js.run', group: 'shop' });
    respond(step.id, { value: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(fake(client.conn).last()).toMatchObject({ id: 's', ok: true });
  });

  it('el.upload: reads the files and sends their contents along (no debugger needed)', async () => {
    vi.useRealTimers();
    const dir = await mkdtemp(join(tmpdir(), 'tabctl-upload-'));
    try {
      const photo = join(dir, 'photo.PNG');
      await writeFile(photo, 'png-bytes');
      const { router, client, forwarded, respond } = setup({
        'script.exec': (_p, ctx) => ctx.call('el.upload', { locator: '#f', files: [photo] }),
      });
      router.handleClientRequest(client, {
        t: 'req',
        id: 'u',
        method: 'el.upload',
        params: { locator: '#f', files: [photo] },
        // A client cannot pass contents of its own: the daemon reads them.
        files: [{ name: 'x', type: 'x', lastModified: 0, data: 'eA==' }],
      });
      await vi.waitFor(() => expect(forwarded()).toHaveLength(1));
      const req = forwarded()[0] as { id: string; files?: unknown[] };
      expect(req.files).toEqual([
        {
          name: 'photo.PNG',
          type: 'image/png',
          lastModified: expect.any(Number),
          data: Buffer.from('png-bytes').toString('base64'),
        },
      ]);
      respond(req.id, { ok: true, files: 1 });
      await vi.waitFor(() => expect(fake(client.conn).last()).toMatchObject({ id: 'u', ok: true }));
      // Daemon commands' calls get them too.
      router.handleClientRequest(client, { t: 'req', id: 'b', method: 'script.exec', params: { name: 'x' } });
      await vi.waitFor(() => expect(forwarded()).toHaveLength(2));
      expect((forwarded()[1] as { files?: unknown[] }).files).toHaveLength(1);
      // A missing file fails before the browser is involved.
      router.handleClientRequest(client, {
        t: 'req',
        id: 'm',
        method: 'el.upload',
        params: { locator: '#f', files: [join(dir, 'missing.txt')] },
      });
      await vi.waitFor(() =>
        expect(fake(client.conn).last()).toMatchObject({
          id: 'm',
          ok: false,
          error: { code: 'E_INVALID_PARAMS', message: expect.stringMatching(/missing\.txt does not exist/) },
        }),
      );
      expect(forwarded()).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('fails all pending work on shutdown', async () => {
    const { router, client } = setup({ 'wait.time': () => new Promise(() => {}) });
    router.handleClientRequest(client, { t: 'req', id: 'e', method: 'tab.info' });
    router.handleClientRequest(client, { t: 'req', id: 'd', method: 'wait.time', params: { ms: 1 } });
    router.failAll(new TabctlError('E_BROWSER_DISCONNECTED', 'bye'));
    await vi.advanceTimersByTimeAsync(0);
    expect(
      fake(client.conn)
        .frames()
        .map((f) => f.t === 'res' && !f.ok && [f.id, f.error.code]),
    ).toEqual([
      ['e', 'E_BROWSER_DISCONNECTED'],
      ['d', 'E_BROWSER_DISCONNECTED'],
    ]);
    expect(client.inflight.size).toBe(0);
  });

  it('logs internal handler failures and returns E_INTERNAL', async () => {
    const { router, client, sink } = setup({
      'daemon.status': () => {
        throw new Error('boom');
      },
    });
    router.handleClientRequest(client, { t: 'req', id: 'x', method: 'daemon.status' });
    await vi.advanceTimersByTimeAsync(0);
    expect(fake(client.conn).last()).toMatchObject({
      ok: false,
      error: { code: 'E_INTERNAL', message: 'boom' },
    });
    expect(sink.entries().some((e) => e.msg === 'command failed' && e.method === 'daemon.status')).toBe(true);
  });
});
