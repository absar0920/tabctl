import { TabctlError } from '@tabctl/protocol';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StoredControlState } from '../src/background/control.js';
import { PendingDialogs } from '../src/background/devtools/pending-dialogs.js';
import { Dispatcher } from '../src/background/dispatch/dispatcher.js';
import { defineHandlers, type HandlerContext } from '../src/background/dispatch/handler.js';
import { HandlerRegistry } from '../src/background/dispatch/registry.js';
import type { TabGuard } from '../src/background/tabs/guard.js';
import { FakeBrowser } from './fakes/fake-browser.js';
import { chromeEnv, settingsFor, silentLogger } from './fakes/helpers.js';

const fakeGuard = (): TabGuard & { resolve: ReturnType<typeof vi.fn> } => ({
  resolve: vi.fn(async (tab?: number) => tab ?? 7),
  assertControlled: vi.fn(async () => undefined),
  group: vi.fn(() => 1),
  findNamed: vi.fn(() => undefined),
  namedTitle: vi.fn((name: string) => `🤖 Agent · ${name}`),
});

describe('Dispatcher', () => {
  let browser: FakeBrowser;
  let registry: HandlerRegistry;
  let guard: ReturnType<typeof fakeGuard>;
  let control: StoredControlState;
  let dispatcher: Dispatcher;
  let seen: { params: unknown; ctx: HandlerContext }[];

  const call = (method: string, params?: Record<string, unknown>, timeoutMs?: number) =>
    dispatcher.handle({
      t: 'req',
      id: 'r1',
      method,
      ...(params ? { params } : {}),
      ...(timeoutMs ? { timeoutMs } : {}),
    });

  beforeEach(async () => {
    browser = new FakeBrowser();
    seen = [];
    registry = new HandlerRegistry([
      {
        handlers: defineHandlers({
          'tab.info': (params: unknown, ctx: HandlerContext) => {
            seen.push({ params, ctx });
            return { tab: ctx.tabId };
          },
          'tab.list': (params: unknown, ctx: HandlerContext) => {
            seen.push({ params, ctx });
            return undefined;
          },
          'tab.reload': async () => {
            throw new Error('No tab with id: 5.');
          },
          'tab.zoom': async () => {
            throw new TypeError('boom');
          },
          'tab.mute': async () => {
            throw new TabctlError('E_TIMEOUT', 'slow', { hint: 'h' });
          },
          'emulate.reset': () => ({ ok: true }),
          'tab.back': () => new Promise(() => undefined), // a page that never answers (e.g. a modal dialog)
          'page.accessibility': () => ({ ok: true }),
          'js.eval': () => ({ value: 1 }),
          'js.uninject': () => ({ removed: 0 }),
        }),
      },
    ]);
    guard = fakeGuard();
    control = new StoredControlState(browser.local);
    dispatcher = new Dispatcher(
      registry,
      guard,
      control,
      chromeEnv(['tabGroups', 'scripting']),
      await settingsFor(browser),
      silentLogger,
      new PendingDialogs(),
    );
  });

  it('answers a handler stuck at its deadline with E_TIMEOUT before the daemon does, and aborts it', async () => {
    const started = Date.now();
    const res = await call('tab.back', {}, 400);
    const took = Date.now() - started;
    expect(res).toMatchObject({
      ok: false,
      error: {
        code: 'E_TIMEOUT',
        message: 'tab.back did not finish within 400 ms.',
        // No debugger in this environment: an unseen dialog is the likely cause.
        hint: expect.stringMatching(/dialog policy accept\|dismiss/),
      },
    });
    expect(took).toBeGreaterThanOrEqual(250);
    expect(took).toBeLessThan(400);
  });

  it('runs tab-scoped handlers with the guarded tab and validated params', async () => {
    const res = await call('tab.info', { tab: 3 });
    expect(res).toEqual({ t: 'res', id: 'r1', ok: true, result: { tab: 3 } });
    expect(guard.resolve).toHaveBeenCalledWith(3, undefined);
    expect(seen[0]?.ctx).toMatchObject({ method: 'tab.info', requestId: 'r1', tabId: 3, group: undefined });
  });

  it('passes the named agent group to the guard and the handler', async () => {
    await dispatcher.handle({ t: 'req', id: 'g', method: 'tab.info', group: 'shop' });
    expect(guard.resolve).toHaveBeenCalledWith(undefined, 'shop');
    expect(seen[0]?.ctx.group).toBe('shop');
  });

  it('uses the current tab when none is given and maps undefined results to null', async () => {
    expect((await call('tab.info')).ok).toBe(true);
    expect(guard.resolve).toHaveBeenCalledWith(undefined, undefined);
    expect(await call('tab.list')).toMatchObject({ ok: true, result: null });
    expect(() => seen[1]?.ctx.tabId).toThrow(/not tab-scoped/);
  });

  it('applies registry defaults and computes the deadline from timeoutMs', async () => {
    const before = Date.now();
    await call('tab.info', {}, 5000);
    const ctx = seen[0]?.ctx as HandlerContext;
    expect(ctx.deadline).toBeGreaterThanOrEqual(before + 5000);
    expect(ctx.remainingMs()).toBeLessThanOrEqual(5000 - 250);
  });

  it('rejects unknown, daemon-side and unimplemented methods', async () => {
    expect(await call('no.such')).toMatchObject({ ok: false, error: { code: 'E_UNKNOWN_METHOD' } });
    expect(await call('daemon.status')).toMatchObject({ ok: false, error: { code: 'E_UNKNOWN_METHOD' } });
    expect(await call('page.text')).toMatchObject({ ok: false, error: { code: 'E_UNSUPPORTED' } });
  });

  it('validates params against the registry schema', async () => {
    const res = await call('tab.info', { tab: 'abc' });
    expect(res).toMatchObject({ ok: false, error: { code: 'E_INVALID_PARAMS' } });
    const unknownParam = await call('tab.info', { tabb: 1 });
    expect(unknownParam).toMatchObject({ ok: false, error: { code: 'E_INVALID_PARAMS' } });
    expect(guard.resolve).not.toHaveBeenCalled();
  });

  it('enforces required capabilities', async () => {
    const res = await call('emulate.reset');
    expect(res).toMatchObject({ ok: false, error: { code: 'E_UNSUPPORTED' } });
    if (!res.ok) expect(res.error.message).toMatch(/debugger/);
  });

  it('refuses debugger commands when the option is "never"', async () => {
    const settings = await settingsFor(browser);
    await settings.update({ debugger: 'never' });
    const d = new Dispatcher(
      registry,
      guard,
      control,
      chromeEnv(),
      settings,
      silentLogger,
      new PendingDialogs(),
    );
    const res = await d.handle({ t: 'req', id: 'x', method: 'emulate.reset' });
    expect(res).toMatchObject({ ok: false, error: { code: 'E_UNSUPPORTED' } });
    await settings.update({ debugger: 'auto' });
    expect(await d.handle({ t: 'req', id: 'y', method: 'emulate.reset' })).toMatchObject({ ok: true });
  });

  it('refuses code-evaluating commands when JavaScript evaluation is turned off', async () => {
    const settings = await settingsFor(browser);
    const d = new Dispatcher(
      registry,
      guard,
      control,
      chromeEnv(['tabGroups', 'scripting']),
      settings,
      silentLogger,
      new PendingDialogs(),
    );
    const evalReq = { t: 'req' as const, id: 'x', method: 'js.eval', params: { expression: '1' } };
    expect(await d.handle(evalReq)).toMatchObject({ ok: true });
    await settings.update({ allowJsEvaluation: false });
    const res = await d.handle(evalReq);
    expect(res).toMatchObject({ ok: false, error: { code: 'E_PERMISSION' } });
    if (!res.ok) expect(res.error.hint).toMatch(/Allow JavaScript evaluation/);
    // Removing injected scripts stays allowed.
    expect(await d.handle({ t: 'req', id: 'y', method: 'js.uninject' })).toMatchObject({ ok: true });
  });

  it('rejects everything while paused', async () => {
    await control.setPaused(true);
    expect(await call('tab.info')).toMatchObject({ ok: false, error: { code: 'E_PERMISSION' } });
    await control.setPaused(false);
    expect((await call('tab.info')).ok).toBe(true);
  });

  it('converts thrown errors to wire errors', async () => {
    expect(await call('tab.reload')).toMatchObject({ ok: false, error: { code: 'E_TAB_NOT_FOUND' } });
    expect(await call('tab.zoom', { factor: 1 })).toMatchObject({
      ok: false,
      error: { code: 'E_INTERNAL', message: 'boom' },
    });
    expect(await call('tab.mute')).toEqual({
      t: 'res',
      id: 'r1',
      ok: false,
      error: { code: 'E_TIMEOUT', message: 'slow', hint: 'h' },
    });
  });

  it('propagates guard failures', async () => {
    guard.resolve.mockRejectedValueOnce(new TabctlError('E_TAB_NOT_CONTROLLED', 'no'));
    expect(await call('tab.info', { tab: 1 })).toMatchObject({
      ok: false,
      error: { code: 'E_TAB_NOT_CONTROLLED' },
    });
  });
});

describe('HandlerRegistry', () => {
  it('rejects unknown, daemon and duplicate methods', () => {
    expect(() => new HandlerRegistry([{ handlers: { 'nope.x': () => 1 } }])).toThrow(/unknown method/);
    expect(() => new HandlerRegistry([{ handlers: { 'daemon.status': () => 1 } }])).toThrow(/daemon/);
    const r = new HandlerRegistry([{ handlers: { 'tab.info': () => 1 } }]);
    expect(() => r.register({ handlers: { 'tab.info': () => 2 } })).toThrow(/Duplicate/);
    expect(r.methods()).toEqual(['tab.info']);
  });
});
