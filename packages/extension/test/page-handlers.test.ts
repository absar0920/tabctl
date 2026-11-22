import type { Container } from '@tabctl/di';
import { getCommand, type RequestFrame, type ResponseFrame } from '@tabctl/protocol';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Cookie, DnrRule, DownloadItem } from '../src/background/browser/api.js';
import type { SocketLike } from '../src/background/connection/connection.js';
import { createBackgroundContainer, startBackground } from '../src/background/container.js';
import { originPattern } from '../src/background/devtools/emulation.js';
import type { PageAgent } from '../src/background/page/agent.js';
import { TOKENS } from '../src/background/tokens.js';
import type { AgentOp, ProbeResult } from '../src/page/protocol.js';
import { FakeBrowser, FakeEvent } from './fakes/fake-browser.js';
import { chromeEnv, silentLogger } from './fakes/helpers.js';

const idleSocket = (): SocketLike => ({
  readyState: 0,
  send() {},
  close() {},
  onopen: null,
  onmessage: null,
  onclose: null,
  onerror: null,
});

/** Page agent double: answers ops from a table and records every call. */
class FakeAgent implements PageAgent {
  readonly calls: { op: string; args: unknown }[] = [];
  answers: Partial<Record<AgentOp, (args: never) => unknown>> = {};

  async call(_tabId: number, op: AgentOp, args: unknown): Promise<never> {
    this.calls.push({ op, args });
    const answer = this.answers[op];
    if (!answer) throw new Error(`unexpected agent op ${op}`);
    return (await answer(args as never)) as never;
  }

  ops(): string[] {
    return this.calls.map((c) => c.op);
  }
}

const probe = (over: Partial<ProbeResult> = {}): ProbeResult => ({
  ref: 'e7',
  targetRef: 'e7',
  count: 1,
  tag: 'button',
  visible: true,
  enabled: true,
  editable: false,
  draggable: false,
  rect: { x: 10, y: 20, width: 100, height: 40 },
  point: { x: 60, y: 40 },
  scroll: { x: 0, y: 500 },
  ...over,
});

const ALL_CAPS: Parameters<typeof chromeEnv>[0] = [
  'debugger',
  'tabGroups',
  'scripting',
  'webNavigation',
  'cookies',
  'downloads',
  'declarativeNetRequest',
  'pageCapture',
];

async function boot(caps = ALL_CAPS) {
  const browser = new FakeBrowser();
  browser.createWindow();
  const container = createBackgroundContainer({
    api: browser.api,
    environment: chromeEnv(caps),
    logger: silentLogger,
    socketFactory: idleSocket,
  });
  const agent = new FakeAgent();
  container.override(TOKENS.pageAgent, { useValue: agent });
  await startBackground(container);
  const dispatcher = container.resolve(TOKENS.dispatcher);
  let n = 0;
  const call = (
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 3000,
    frame: Partial<RequestFrame> = {},
  ): Promise<ResponseFrame> => {
    const req: RequestFrame = { t: 'req', id: `r${++n}`, method, params, timeoutMs, ...frame };
    return dispatcher.handle(req);
  };
  const ok = async <T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}) => {
    const res = await call(method, params);
    if (!res.ok) throw new Error(`${method}: ${res.error.code} ${res.error.message}`);
    return res.result as T;
  };
  const tab = await ok<{ id: number }>('tab.open', { url: 'https://a.test/' });
  browser.cdpHandler = () => ({});
  return { browser, container, agent, call, ok, tabId: tab.id };
}

/** Counts debugger holds that were taken and not released yet. */
function trackHolds(container: Container) {
  const sessions = container.resolve(TOKENS.cdpSessions);
  if (!sessions) throw new Error('no debugger');
  const hold = sessions.hold.bind(sessions);
  const counter = { open: 0 };
  sessions.hold = async (tabId: number) => {
    const release = await hold(tabId);
    counter.open++;
    let done = false;
    return () => {
      if (!done) counter.open--;
      done = true;
      release();
    };
  };
  return counter;
}

const sent = (browser: FakeBrowser, method: string) =>
  browser.sentCommands.filter((c) => c.method === method).map((c) => c.params as Record<string, unknown>);

describe('element handlers', () => {
  let h: Awaited<ReturnType<typeof boot>>;
  beforeEach(async () => {
    h = await boot();
  });

  it('el.click waits for a stable element and clicks it with trusted CDP input', async () => {
    h.agent.answers.probe = () => probe();
    const result = await h.ok('el.click', { locator: 'e7', clickCount: 2, modifiers: ['Shift'] });
    expect(result).toEqual({ ok: true, locator: 'e7', ref: 'e7', count: 1, driver: 'cdp' });
    // Two probes: stability needs the same rect twice.
    expect(h.agent.ops()).toEqual(['probe', 'probe']);
    expect(h.agent.calls[0]?.args).toMatchObject({
      locator: { kind: 'ref', ref: 'e7' },
      scroll: true,
      hitTest: true,
    });
    const pressed = sent(h.browser, 'Input.dispatchMouseEvent').filter((p) => p.type === 'mousePressed');
    expect(pressed).toEqual([
      expect.objectContaining({ x: 60, y: 40, button: 'left', clickCount: 1, modifiers: 8 }),
      expect.objectContaining({ clickCount: 2 }),
    ]);
  });

  it('element actions report how many elements an ambiguous locator matched, with a warning', async () => {
    h.agent.answers.probe = () => probe({ count: 12 });
    const click = await h.ok('el.click', { locator: 'text=Delete' });
    expect(click).toMatchObject({ ok: true, locator: 'text=Delete', ref: 'e7', count: 12, driver: 'cdp' });
    expect(click.warning).toMatch(/text=Delete matched 12 elements; acted on the first visible one/);
    expect(click.warning).toMatch(/tabctl map/);
    h.agent.answers.focus = () => null;
    expect(await h.ok('el.focus', { locator: 'text=Delete' })).toMatchObject({
      count: 12,
      warning: expect.any(String),
    });
    h.agent.answers.probe = () => probe({ count: 2, draggable: true });
    h.agent.answers.dragHtml5 = () => null;
    const drag = await h.ok('el.drag', { from: '.card', to: 'e9' });
    expect(drag).toMatchObject({ fromCount: 2, toCount: 2, fromRef: 'e7', toRef: 'e7' });
    expect(drag.warning).toMatch(/\.card matched 2 elements/);
    // A unique match has no warning.
    h.agent.answers.probe = () => probe();
    expect(await h.ok('el.click', { locator: 'e7' })).not.toHaveProperty('warning');
    // The registry's result strings (tool descriptions say "Returns: …") name every key returned.
    const documented = (method: string, result: Record<string, unknown>) => {
      for (const key of Object.keys(result))
        expect(getCommand(method)?.result, `${method} ${key}`).toMatch(new RegExp(`\\b${key}\\b`));
    };
    documented('el.click', click);
    documented('el.drag', drag);
  });

  it('el.click falls back to synthetic events when the debugger is disabled', async () => {
    await h.container.resolve(TOKENS.settings).update({ debugger: 'never' });
    h.agent.answers.probe = () => probe();
    h.agent.answers.click = () => ({ tag: 'button' });
    const result = await h.ok('el.click', { locator: 'css=#go', button: 'right' });
    expect(result.driver).toBe('scripting');
    expect(h.agent.calls.at(-1)).toEqual({
      op: 'click',
      args: { ref: 'e7', button: 'right', clickCount: 1, modifiers: 0 },
    });
  });

  it('reports covered and missing elements once the auto-wait expires', async () => {
    h.agent.answers.probe = () => probe({ covered: 'div#overlay' });
    let res = await h.call('el.click', { locator: '#go', timeoutMs: 120 });
    expect(res.ok ? undefined : res.error).toMatchObject({
      code: 'E_ELEMENT_NOT_INTERACTABLE',
      message: expect.stringMatching(/covered by div#overlay/),
      hint: expect.stringMatching(/overlay/),
    });
    h.agent.answers.probe = () => null;
    res = await h.call('el.click', { locator: '#gone', timeoutMs: 60 });
    expect(res.ok ? undefined : res.error.code).toBe('E_ELEMENT_NOT_FOUND');
    // --force skips the checks.
    h.agent.answers.probe = () => probe({ covered: 'div#overlay', visible: false });
    expect((await h.ok('el.click', { locator: '#go', force: true })).ok).toBe(true);
  });

  it('el.fill types trusted text and falls back to setting the value when the field rejects it', async () => {
    h.agent.answers.probe = () => probe({ tag: 'input', editable: true });
    h.agent.answers.selectAll = () => true;
    h.agent.answers.value = () => 'hello';
    expect((await h.ok('el.fill', { locator: 'e7', value: 'hello' })).driver).toBe('cdp');
    expect(sent(h.browser, 'Input.insertText').at(-1)).toEqual({ text: 'hello' });

    h.agent.answers.value = () => '2024-01-01';
    h.agent.answers.fill = () => null;
    expect((await h.ok('el.fill', { locator: 'e7', value: '01/02/2024' })).driver).toBe('scripting');
    expect(h.agent.calls.at(-1)).toEqual({ op: 'fill', args: { ref: 'e7', value: '01/02/2024' } });

    h.agent.answers.probe = () => probe({ editable: false });
    const res = await h.call('el.fill', { locator: 'e7', value: 'x', timeoutMs: 50 });
    expect(res.ok ? undefined : res.error.message).toMatch(/not editable/);
  });

  it('el.check clicks only when needed and verifies the state', async () => {
    let checked = false;
    h.agent.answers.probe = () => probe({ ref: 'e2', targetRef: 'e1', retargeted: true });
    h.agent.answers.checkState = () => ({ checked });
    h.browser.cdpHandler = (method, params) => {
      if (method === 'Input.dispatchMouseEvent' && (params as { type: string }).type === 'mouseReleased')
        checked = true;
      return {};
    };
    const first = await h.ok('el.check', { locator: '#agree' });
    expect(first).toMatchObject({ changed: true, ref: 'e1', count: 1 });
    for (const key of Object.keys(first)) expect(getCommand('el.check')?.result).toContain(key);
    expect(await h.ok('el.check', { locator: '#agree' })).toMatchObject({ changed: false });
    const res = await h.call('el.uncheck', { locator: '#agree' });
    expect(res.ok ? undefined : res.error.code).toBe('E_ELEMENT_NOT_INTERACTABLE');
    expect(h.agent.calls.find((c) => c.op === 'probe')?.args).toMatchObject({ retargetLabel: true });
  });

  it('el.type focuses, optionally clears, then types key by key', async () => {
    h.agent.answers.probe = () => probe({ editable: true });
    h.agent.answers.focus = () => null;
    h.agent.answers.focused = () => ({ tag: 'input', editable: true, element: '<input#q>', isTarget: true });
    h.agent.answers.fill = () => null;
    await h.ok('el.type', { locator: 'e7', text: 'a\n', clear: true });
    expect(h.agent.ops().slice(-3)).toEqual(['focus', 'focused', 'fill']);
    expect(h.agent.calls.at(-2)?.args).toEqual({ ref: 'e7' });
    const keys = sent(h.browser, 'Input.dispatchKeyEvent').map((p) => `${p.type}:${p.key}`);
    expect(keys).toEqual(['keyDown:a', 'keyUp:a', 'keyDown:Enter', 'keyUp:Enter']);
  });

  it('el.type refuses targets that cannot receive the text instead of reporting success', async () => {
    const keys = () => sent(h.browser, 'Input.dispatchKeyEvent').length;
    // Nothing focused, no locator: the keys would go nowhere.
    h.agent.answers.focused = () => null;
    expect(await h.call('el.type', { text: 'query' })).toMatchObject({
      ok: false,
      error: { code: 'E_ELEMENT_NOT_INTERACTABLE', message: expect.stringMatching(/No element is focused/) },
    });
    // A located element that does not accept text (auto-wait requires editable).
    h.agent.answers.probe = () => probe({ tag: 'div', editable: false });
    expect(await h.call('el.type', { locator: 'e7', text: 'x', timeoutMs: 60 })).toMatchObject({
      ok: false,
      error: { code: 'E_ELEMENT_NOT_INTERACTABLE', message: expect.stringMatching(/not editable/) },
    });
    // A located field that does not keep focus.
    h.agent.answers.probe = () => probe({ tag: 'input', editable: true });
    h.agent.answers.focus = () => null;
    h.agent.answers.focused = () => ({
      tag: 'input',
      editable: true,
      element: '<input#other>',
      isTarget: false,
    });
    expect(await h.call('el.type', { locator: 'e7', text: 'x' })).toMatchObject({
      ok: false,
      error: {
        code: 'E_ELEMENT_NOT_INTERACTABLE',
        message: expect.stringMatching(/focus is on <input#other>/),
      },
    });
    expect(keys()).toBe(0);
    // A focused element that does not accept text (keyboard-driven widget): typed, with a warning.
    h.agent.answers.focused = () => ({ tag: 'div', editable: false, element: '<div.grid>' });
    expect(await h.ok('el.type', { text: 'j' })).toMatchObject({
      ok: true,
      warning: expect.stringMatching(/<div.grid> does not accept text/),
    });
    expect(keys()).toBe(2);
  });

  it('acting commands on one tab run one at a time (locate and act are not interleaved)', async () => {
    const log: string[] = [];
    let slow = true;
    h.agent.answers.probe = async (args: { locator: { ref: string } }) => {
      log.push(`probe:${args.locator.ref}`);
      if (slow) {
        slow = false;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      return probe({ ref: args.locator.ref, targetRef: args.locator.ref });
    };
    h.browser.cdpHandler = (method) => {
      if (method === 'Input.dispatchMouseEvent') log.push('mouse');
      return {};
    };
    const [a, b] = await Promise.all([
      h.call('el.click', { locator: 'e1' }),
      h.call('el.click', { locator: 'e2' }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    const runs = log.filter((entry, i) => entry !== log[i - 1]);
    expect(runs).toEqual(['probe:e1', 'mouse', 'probe:e2', 'mouse']);
  });

  it('a command waiting for the tab lock fails with E_TIMEOUT within its budget', async () => {
    let release: () => void = () => undefined;
    h.agent.answers.probe = () => probe({ editable: true });
    h.agent.answers.focus = () => null;
    h.agent.answers.focused = () => ({ tag: 'input', editable: true, element: '<input>', isTarget: true });
    let blocked = false;
    h.browser.cdpHandler = (method) => {
      if (method !== 'Input.dispatchKeyEvent' || blocked) return {};
      blocked = true; // the first key event hangs until released
      return new Promise((resolve) => (release = () => resolve({})));
    };
    const typing = h.call('el.type', { locator: 'e7', text: 'a' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const queued = await h.call('input.press', { keys: ['Enter'] }, 400);
    expect(queued).toMatchObject({
      ok: false,
      error: { code: 'E_TIMEOUT', message: expect.stringMatching(/another command acting on tab/) },
    });
    release();
    expect((await typing).ok).toBe(true);
  });

  it('every command whose auto-wait hit-tests accepts --force, as the "covered" hint says', async () => {
    h.agent.answers.probe = () => probe({ covered: 'div.cookie-banner' });
    h.agent.answers.checkState = () => ({ checked: false });
    h.agent.answers.hover = () => null;
    const cases: [string, Record<string, unknown>][] = [
      ['el.click', { locator: 'e7' }],
      ['el.dblclick', { locator: 'e7' }],
      ['el.hover', { locator: 'e7' }],
      ['el.check', { locator: 'e7' }],
      ['el.uncheck', { locator: 'e7' }],
      ['el.drag', { from: 'e7', to: 'e8' }],
    ];
    for (const [method, params] of cases) {
      const res = await h.call(method, { ...params, timeoutMs: 60 });
      expect(res, method).toMatchObject({
        ok: false,
        error: { code: 'E_ELEMENT_NOT_INTERACTABLE', hint: expect.stringMatching(/--force/) },
      });
      expect(getCommand(method)?.params.properties?.force, method).toBeDefined();
      // With force the probe skips the hit test.
      h.agent.calls.length = 0;
      await h.call(method, { ...params, force: true, timeoutMs: 60 });
      expect(h.agent.calls[0]?.args, method).toMatchObject({ hitTest: false });
    }
  });

  it('el.upload hands the element to CDP through a marker attribute', async () => {
    h.agent.answers.probe = () => probe({ tag: 'input', visible: false });
    h.agent.answers.mark = () => null;
    h.agent.answers.unmark = () => null;
    h.browser.cdpHandler = (method) =>
      method === 'Runtime.evaluate' ? { result: { type: 'object', objectId: 'obj-1' } } : {};
    expect(await h.ok('el.upload', { locator: '#file', files: ['/tmp/a.txt'] })).toMatchObject({
      files: 1,
      driver: 'cdp',
    });
    expect(sent(h.browser, 'DOM.setFileInputFiles')).toEqual([{ files: ['/tmp/a.txt'], objectId: 'obj-1' }]);
    const mark = h.agent.calls.find((c) => c.op === 'mark')?.args as { nonce: string };
    expect(String(sent(h.browser, 'Runtime.evaluate')[0]?.expression)).toContain(JSON.stringify(mark.nonce));
    expect(h.agent.ops().at(-1)).toBe('unmark');
  });

  const FILES = [{ name: 'a.txt', type: 'text/plain', lastModified: 1, data: 'YWxwaGE=' }];

  it('el.upload sets the daemon-read files from the page when the debugger is off (Firefox)', async () => {
    await h.container.resolve(TOKENS.settings).update({ debugger: 'never' });
    h.agent.answers.probe = () => probe({ tag: 'input', visible: false });
    h.agent.answers.setFiles = (args: { files: unknown[] }) => ({ files: args.files.length });
    const res = await h.call('el.upload', { locator: '#file', files: ['/tmp/a.txt'] }, 3000, {
      files: FILES,
    });
    expect(res).toMatchObject({ ok: true, result: { files: 1, driver: 'scripting', ref: 'e7' } });
    expect(h.agent.calls.at(-1)).toEqual({ op: 'setFiles', args: { ref: 'e7', files: FILES } });
    expect(sent(h.browser, 'DOM.setFileInputFiles')).toEqual([]);
    // Without the contents (the files were too large for the daemon to send) there is no way.
    const big = await h.call('el.upload', { locator: '#file', files: ['/tmp/big.bin'] });
    expect(big.ok ? undefined : big.error).toMatchObject({ code: 'E_UNSUPPORTED', message: /32 MiB/ });
  });

  it('a page with a frame of another extension refuses the debugger: page scripts take over', async () => {
    h.browser.extensionFramed.add(h.tabId);
    h.agent.answers.probe = () => probe({ tag: 'input', visible: false });
    h.agent.answers.mark = () => null;
    h.agent.answers.unmark = () => null;
    h.agent.answers.setFiles = (args: { files: unknown[] }) => ({ files: args.files.length });
    const res = await h.call('el.upload', { locator: '#file', files: ['/tmp/a.txt'] }, 3000, {
      files: FILES,
    });
    expect(res).toMatchObject({ ok: true, result: { files: 1, driver: 'scripting' } });
    const sessions = h.container.resolve(TOKENS.cdpSessions);
    expect(sessions?.isBlocked(h.tabId)).toBe(true);
    // Later commands go straight to page scripts on that tab, without trying the debugger again.
    h.agent.answers.probe = () => probe();
    h.agent.answers.click = () => ({ tag: 'button' });
    expect((await h.ok('el.click', { locator: 'e7' })).driver).toBe('scripting');
    expect(h.agent.ops().at(-1)).toBe('click');
    // Commands that only exist in the debugger say why they cannot run there.
    const pdf = await h.call('capture.pdf', {});
    expect(pdf.ok ? undefined : pdf.error).toMatchObject({
      code: 'E_PERMISSION',
      message: expect.stringMatching(/frame of another extension/),
    });
    // A new document may not have that frame: the debugger is tried again.
    h.browser.extensionFramed.delete(h.tabId);
    h.browser.events.tabUpdated.emit(h.tabId, { status: 'loading' }, await h.browser.api.tabs.get(h.tabId));
    expect(sessions?.isBlocked(h.tabId)).toBe(false);
    expect((await h.ok('el.click', { locator: 'e7' })).driver).toBe('cdp');
  });

  it('a debugger refusal in the middle of a CDP command falls back to page input for that step', async () => {
    h.agent.answers.probe = () => probe();
    h.browser.extensionFramed.add(h.tabId);
    const scripted: string[] = [];
    h.browser.scriptHandler = (func) => {
      scripted.push(func.name);
      return { ok: true, value: 'button' };
    };
    const result = await h.ok('el.click', { locator: 'e7' });
    expect(result.ok).toBe(true);
    expect(scripted).toContain('pageMouse');
    expect(sent(h.browser, 'Input.dispatchMouseEvent')).toEqual([]);
  });

  it('el.drag uses HTML5 events for draggable sources and trusted mouse moves otherwise', async () => {
    h.agent.answers.probe = () => probe({ draggable: true });
    h.agent.answers.dragHtml5 = () => null;
    expect((await h.ok('el.drag', { from: 'e1', to: 'e2' })).driver).toBe('scripting');
    h.agent.answers.probe = () => probe();
    expect((await h.ok('el.drag', { from: 'e1', to: 'e2' })).driver).toBe('cdp');
    const types = sent(h.browser, 'Input.dispatchMouseEvent').map((p) => p.type);
    expect(types[0]).toBe('mouseMoved');
    expect(types).toContain('mousePressed');
    expect(types.at(-1)).toBe('mouseReleased');
  });
});

describe('page, wait, js, capture and devtools handlers', () => {
  let h: Awaited<ReturnType<typeof boot>>;
  beforeEach(async () => {
    h = await boot();
  });

  it('page.map parses the within locator and forwards options', async () => {
    h.agent.answers.map = () => ({ count: 0 });
    await h.ok('page.map', { within: 'role=main', viewportOnly: true });
    expect(h.agent.calls[0]?.args).toEqual({
      all: false,
      viewportOnly: true,
      max: 500,
      format: 'text',
      within: { kind: 'role', role: 'main', exact: false, attrs: {} },
    });
    const res = await h.call('page.text', { locator: 'role=[bad' });
    expect(res.ok ? undefined : res.error.code).toBe('E_INVALID_PARAMS');
  });

  it('page.accessibility compacts the CDP tree', async () => {
    h.browser.cdpHandler = (method) =>
      method === 'Accessibility.getFullAXTree'
        ? { nodes: [{ nodeId: '1', role: { value: 'RootWebArea' }, name: { value: 'Doc' }, childIds: [] }] }
        : {};
    expect(await h.ok('page.accessibility')).toEqual({ text: '- RootWebArea "Doc"' });
    expect(await h.ok('page.accessibility', { format: 'json' })).toEqual({
      tree: { role: 'RootWebArea', name: 'Doc', states: [], children: [] },
    });
  });

  it('wait.selector polls until the state is met, and fails fast for vanished refs', async () => {
    let polls = 0;
    h.agent.answers.waitState = () => ({ met: ++polls >= 3, refMissing: false });
    const result = await h.ok<{ waitedMs: number }>('wait.selector', { locator: '#x' });
    expect(polls).toBe(3);
    expect(result.waitedMs).toBeGreaterThan(0);
    h.agent.answers.waitState = () => ({ met: false, refMissing: true });
    const res = await h.call('wait.selector', { locator: 'e9' });
    expect(res.ok ? undefined : res.error.code).toBe('E_REF_NOT_FOUND');
    h.agent.answers.hasText = () => false;
    const timeout = await h.call('wait.text', { text: 'never', timeoutMs: 80 });
    expect(timeout.ok ? undefined : timeout.error.code).toBe('E_TIMEOUT');
  });

  it('js.run wraps the body in an async function with args', async () => {
    h.browser.cdpHandler = (method) =>
      method === 'Runtime.evaluate' ? { result: { type: 'number', value: 3 } } : {};
    expect(await h.ok('js.run', { code: 'return args[0] + 1', args: [2] })).toEqual({
      value: 3,
      type: 'number',
      driver: 'cdp',
    });
    expect(sent(h.browser, 'Runtime.evaluate').at(-1)?.expression).toBe(
      '(async (args) => {\nreturn args[0] + 1\n})([2])',
    );
  });

  it('js.inject registers a CDP init script and js.uninject removes it', async () => {
    h.browser.cdpHandler = (method) =>
      method === 'Page.addScriptToEvaluateOnNewDocument'
        ? { identifier: '42' }
        : { result: { type: 'undefined' } };
    const holds = trackHolds(h.container);
    expect(await h.ok('js.inject', { code: 'window.x = 1' })).toEqual({ id: 'inj-1', driver: 'cdp' });
    expect(sent(h.browser, 'Page.enable')).toHaveLength(1); // baseline domain, enabled on attach
    expect(holds.open).toBe(1);
    expect(await h.ok('js.uninject', { id: 'inj-9' })).toEqual({ removed: 0 });
    expect(await h.ok('js.uninject')).toEqual({ removed: 1 });
    expect(sent(h.browser, 'Page.removeScriptToEvaluateOnNewDocument')).toEqual([{ identifier: '42' }]);
    expect(holds.open).toBe(0);
    expect(sent(h.browser, 'Page.disable')).toHaveLength(0); // stays enabled: dialogs are tracked
  });

  it('a failed js.inject --run-at now leaves no init script and no debugger hold', async () => {
    const holds = trackHolds(h.container);
    h.browser.cdpHandler = (method) => {
      if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: '7' };
      if (method === 'Runtime.evaluate')
        return {
          result: { type: 'object' },
          exceptionDetails: { text: 'Uncaught', exception: { type: 'number', description: '1' } },
        };
      return {};
    };
    expect(await h.call('js.inject', { code: 'throw 1', runAt: 'now' })).toMatchObject({
      ok: false,
      error: { code: 'E_SCRIPT_ERROR' },
    });
    expect(sent(h.browser, 'Page.removeScriptToEvaluateOnNewDocument')).toEqual([{ identifier: '7' }]);
    expect(holds.open).toBe(0); // the Page lease (and its hold) is gone
    expect(await h.ok('js.uninject')).toEqual({ removed: 0 });
    // Registering itself failing releases the lease too.
    h.browser.cdpHandler = (method) => {
      if (method === 'Page.addScriptToEvaluateOnNewDocument') throw new Error('Invalid parameters');
      return {};
    };
    expect(await h.call('js.inject', { code: '1' })).toMatchObject({ ok: false });
    expect(holds.open).toBe(0);
  });

  it('a failed scripting js.inject is not re-installed on later navigations', async () => {
    await h.container.resolve(TOKENS.settings).update({ debugger: 'never' });
    h.browser.scriptHandler = () => {
      throw new Error('Cannot access contents of the page.');
    };
    expect(await h.call('js.inject', { code: 'window.x = 1', runAt: 'now' })).toMatchObject({ ok: false });
    const documents = h.container.resolve(TOKENS.documentScripts);
    expect(documents.has(h.tabId, 'inject:inj-1')).toBe(false);
    expect(await h.ok('js.uninject')).toEqual({ removed: 0 });
  });

  it('capture.screenshot clips an element in document coordinates', async () => {
    h.agent.answers.probe = () => probe();
    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 100, 0, 0, 0, 40,
    ]);
    h.browser.cdpHandler = (method) =>
      method === 'Page.captureScreenshot' ? { data: png.toString('base64') } : {};
    const shot = await h.ok('capture.screenshot', { locator: 'e7', format: 'jpeg', quality: 80 });
    expect(shot).toMatchObject({ format: 'jpeg', width: 100, height: 40, driver: 'cdp' });
    expect(sent(h.browser, 'Page.captureScreenshot')[0]).toMatchObject({
      format: 'jpeg',
      quality: 80,
      clip: { x: 10, y: 520, width: 100, height: 40, scale: 1 },
    });
    // Hidden background tabs only render (and so only capture) while a screencast runs.
    const methods = h.browser.sentCommands.map((c) => c.method);
    const capture = methods.indexOf('Page.captureScreenshot');
    expect(methods.lastIndexOf('Page.startScreencast', capture)).toBeGreaterThan(-1);
    expect(methods.indexOf('Page.stopScreencast', capture)).toBeGreaterThan(capture);
  });

  it('capture.pdf prints with the paper size in inches', async () => {
    h.browser.cdpHandler = (method) => (method === 'Page.printToPDF' ? { data: 'JVBERi0x' } : {});
    expect(await h.ok('capture.pdf', { paperFormat: 'Letter', landscape: true })).toEqual({
      data: 'JVBERi0x',
      bytes: 6,
    });
    expect(sent(h.browser, 'Page.printToPDF')[0]).toMatchObject({
      paperWidth: 8.5,
      paperHeight: 11,
      landscape: true,
    });
  });

  it('console capture records CDP console events', async () => {
    expect(await h.ok('console.start')).toEqual({ capturing: true, driver: 'cdp' });
    expect(sent(h.browser, 'Runtime.enable')).toHaveLength(1);
    const now = Date.now();
    const log = (type: string, value: string, timestamp: number) =>
      h.browser.events.cdpEvent.emit({ tabId: h.tabId }, 'Runtime.consoleAPICalled', {
        type,
        args: [{ type: 'string', value }],
        timestamp,
      });
    log('error', 'replayed from before start', now - 60_000);
    log('error', 'bad thing', now + 1);
    log('log', 'fine', now + 2);
    const read = await h.ok<{ messages: { text: string }[] }>('console.read', { level: 'error' });
    expect(read.messages.map((m) => m.text)).toEqual(['bad thing']);
    expect(await h.ok('console.stop')).toEqual({ capturing: false });
    expect(sent(h.browser, 'Runtime.disable')).toHaveLength(1);
  });

  it('console and network capture restarted after a debugger detach report each event once', async () => {
    const emitted = vi.spyOn(h.container.resolve(TOKENS.connection), 'emit');
    await h.ok('console.start');
    await h.ok('network.start');
    // The user cancels the debugging infobar: the session (and both captures) end.
    h.browser.attached.delete(h.tabId);
    h.browser.events.cdpDetach.emit({ tabId: h.tabId }, 'canceled_by_user');
    expect(await h.ok('console.read')).toMatchObject({ messages: [], driver: 'cdp' }); // restarts capture
    await h.ok('network.start');
    expect(sent(h.browser, 'Runtime.enable')).toHaveLength(2); // re-enabled on the new session
    emitted.mockClear();
    h.browser.events.cdpEvent.emit({ tabId: h.tabId }, 'Runtime.consoleAPICalled', {
      type: 'log',
      args: [{ type: 'string', value: 'once' }],
      timestamp: Date.now() + 1,
    });
    h.browser.events.cdpEvent.emit({ tabId: h.tabId }, 'Network.requestWillBeSent', {
      requestId: '7',
      request: { url: 'https://a.test/x', method: 'GET' },
      timestamp: 1,
      wallTime: 1000,
      type: 'Fetch',
    });
    h.browser.events.cdpEvent.emit({ tabId: h.tabId }, 'Network.loadingFinished', {
      requestId: '7',
      timestamp: 1.1,
      encodedDataLength: 1,
    });
    const events = emitted.mock.calls.map(([event]) => event);
    expect(events.filter((e) => e === 'console.message')).toHaveLength(1);
    expect(events.filter((e) => e === 'network.request')).toHaveLength(1);
    const read = await h.ok<{ messages: { text: string }[] }>('console.read');
    expect(read.messages.map((m) => m.text)).toEqual(['once']);
  });

  it('network recording and HAR export use the CDP Network domain', async () => {
    await h.ok('network.start');
    h.browser.events.cdpEvent.emit({ tabId: h.tabId }, 'Network.requestWillBeSent', {
      requestId: '1',
      request: { url: 'https://a.test/api', method: 'GET' },
      timestamp: 1,
      wallTime: 1000,
      type: 'Fetch',
    });
    h.browser.events.cdpEvent.emit({ tabId: h.tabId }, 'Network.loadingFinished', {
      requestId: '1',
      timestamp: 1.2,
      encodedDataLength: 10,
    });
    const read = await h.ok<{ requests: { url: string; durationMs: number }[] }>('network.read', {
      filter: 'api',
    });
    expect(read.requests).toEqual([expect.objectContaining({ url: 'https://a.test/api', durationMs: 200 })]);
    const har = await h.ok<{ entries: number }>('network.har');
    expect(har.entries).toBe(1);
    await h.ok('network.stop');
    const res = await h.call('network.har');
    expect(res.ok ? undefined : res.error.code).toBe('E_BAD_REQUEST');
  });

  it('network.body returns one response body: kept, fetched on demand, decoded and chunked', async () => {
    const request = (id: string, url: string, mimeType: string) => {
      const emit = (method: string, params: object) =>
        h.browser.events.cdpEvent.emit({ tabId: h.tabId }, method, params);
      emit('Network.requestWillBeSent', {
        requestId: id,
        request: { url, method: 'GET' },
        timestamp: 1,
        wallTime: 1000,
        type: 'Fetch',
      });
      emit('Network.responseReceived', { requestId: id, type: 'Fetch', response: { status: 200, mimeType } });
      emit('Network.loadingFinished', { requestId: id, timestamp: 1.1, encodedDataLength: 20 });
    };
    // Without a debugger recording there is nothing to read from.
    expect(await h.call('network.body', { id: '1' })).toMatchObject({
      ok: false,
      error: { code: 'E_BAD_REQUEST' },
    });
    const json = '{"orders":[1,2,3]}';
    h.browser.cdpHandler = (method, params) => {
      if (method !== 'Network.getResponseBody') return {};
      const id = (params as { requestId: string }).requestId;
      if (id === 'json') return { body: Buffer.from(json).toString('base64'), base64Encoded: true };
      if (id === 'png') return { body: 'iVBORw0K', base64Encoded: true };
      throw new Error('No resource with given identifier found');
    };
    await h.ok('network.start');
    request('json', 'https://a.test/api/orders', 'application/json');
    request('png', 'https://a.test/logo.png', 'image/png');
    request('gone', 'https://a.test/evicted', 'text/plain');
    expect(await h.ok('network.body', { id: 'json' })).toEqual({
      id: 'json',
      url: 'https://a.test/api/orders',
      status: 200,
      mimeType: 'application/json',
      base64: false,
      text: json,
      length: json.length,
      offset: 0,
      truncated: false,
    });
    expect(await h.ok('network.body', { id: 'json', maxChars: 5, offset: 2 })).toMatchObject({
      text: 'orders'.slice(0, 5),
      offset: 2,
      nextOffset: 7,
      truncated: true,
    });
    expect(await h.ok('network.body', { id: 'png' })).toMatchObject({ base64: true, text: 'iVBORw0K' });
    expect(await h.call('network.body', { id: 'gone' })).toMatchObject({
      ok: false,
      error: { code: 'E_BAD_REQUEST', hint: expect.stringMatching(/--capture-bodies/) },
    });
    expect(await h.call('network.body', { id: 'nope' })).toMatchObject({
      ok: false,
      error: { code: 'E_BAD_REQUEST', message: expect.stringMatching(/No recorded request/) },
    });
    // A body kept by --capture-bodies is served without asking the browser again.
    await h.ok('network.stop');
    await h.ok('network.start', { captureBodies: true });
    request('json', 'https://a.test/api/orders', 'application/json');
    await new Promise((resolve) => setTimeout(resolve, 10));
    const asked = sent(h.browser, 'Network.getResponseBody').length;
    expect(await h.ok('network.body', { id: 'json' })).toMatchObject({ text: json });
    expect(sent(h.browser, 'Network.getResponseBody')).toHaveLength(asked);
  });

  it('network.block manages tab-scoped declarativeNetRequest session rules', async () => {
    let rules: DnrRule[] = [];
    h.browser.api.declarativeNetRequest = {
      getSessionRules: async () => rules,
      updateSessionRules: async ({ addRules = [], removeRuleIds = [] }) => {
        rules = [...rules.filter((r) => !removeRuleIds.includes(r.id)), ...addRules];
      },
    };
    expect(await h.ok('network.block', { patterns: ['*.mp4', '||ads.test^'] })).toEqual({
      blocked: ['*.mp4', '||ads.test^'],
    });
    expect(rules.every((r) => r.condition.tabIds?.[0] === h.tabId)).toBe(true);
    expect(await h.ok('network.unblock', { patterns: ['*.mp4'] })).toEqual({ blocked: ['||ads.test^'] });
    expect(await h.ok('network.unblock')).toEqual({ blocked: [] });
  });

  it('cookies are scoped to sites open in controlled tabs', async () => {
    const jar: Cookie[] = [];
    h.browser.api.cookies = {
      getAll: async ({ url, name }) =>
        jar.filter((c) => url?.includes(c.domain) && (!name || c.name === name)),
      set: async (d) => {
        const cookie: Cookie = {
          name: d.name,
          value: d.value,
          domain: new URL(d.url).hostname,
          path: d.path ?? '/',
          secure: false,
          httpOnly: d.httpOnly ?? false,
          sameSite: 'lax',
        };
        jar.push(cookie);
        return cookie;
      },
      remove: async ({ name }) => {
        jar.splice(
          jar.findIndex((c) => c.name === name),
          1,
        );
      },
    };
    await h.ok('cookies.set', { name: 'sid', value: '1', httpOnly: true });
    expect(await h.ok('cookies.get')).toEqual({
      cookies: [expect.objectContaining({ name: 'sid', domain: 'a.test', httpOnly: true })],
    });
    const denied = await h.call('cookies.get', { url: 'https://b.test/' });
    expect(denied.ok ? undefined : denied.error.code).toBe('E_PERMISSION');
    expect(await h.ok('cookies.get', { url: 'https://b.test/', anyUrl: true })).toEqual({ cookies: [] });
    expect(await h.ok('cookies.clear')).toEqual({ removed: 1 });
  });

  it('dialog.policy answers CDP dialogs and records them', async () => {
    await h.ok('dialog.policy', { action: 'accept', promptText: 'yes' });
    h.browser.events.cdpEvent.emit({ tabId: h.tabId }, 'Page.javascriptDialogOpening', {
      type: 'prompt',
      message: 'Name?',
      defaultPrompt: 'x',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent(h.browser, 'Page.handleJavaScriptDialog')).toEqual([{ accept: true, promptText: 'yes' }]);
    expect(await h.ok('dialog.list', { clear: true })).toEqual({
      dialogs: [
        expect.objectContaining({
          type: 'prompt',
          message: 'Name?',
          defaultPrompt: 'x',
          handled: 'accepted',
        }),
      ],
      pending: null,
    });
    await h.ok('dialog.policy', { action: 'none' });
    expect(await h.ok('dialog.list')).toEqual({ dialogs: [], pending: null });
  });

  it('a dialog policy set again after a debugger detach answers each dialog once', async () => {
    const emitted = vi.spyOn(h.container.resolve(TOKENS.connection), 'emit');
    await h.ok('dialog.policy', { action: 'accept' });
    h.browser.attached.delete(h.tabId);
    h.browser.events.cdpDetach.emit({ tabId: h.tabId }, 'canceled_by_user');
    await h.ok('dialog.policy', { action: 'dismiss' });
    emitted.mockClear();
    h.browser.events.cdpEvent.emit({ tabId: h.tabId }, 'Page.javascriptDialogOpening', {
      type: 'confirm',
      message: 'Sure?',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent(h.browser, 'Page.handleJavaScriptDialog')).toEqual([{ accept: false }]);
    expect(emitted.mock.calls.filter(([event]) => event === 'dialog.opened')).toHaveLength(1);
  });

  it('emulation holds the debugger and validates input', async () => {
    h.browser.cdpHandler = (method) =>
      method === 'Runtime.evaluate' ? { result: { type: 'string', value: 'UA/1' } } : {};
    await h.ok('emulate.device', { name: 'Pixel 8' });
    expect(sent(h.browser, 'Emulation.setDeviceMetricsOverride')[0]).toMatchObject({
      width: 412,
      mobile: true,
    });
    expect(sent(h.browser, 'Emulation.setTouchEmulationEnabled')[0]).toMatchObject({ enabled: true });
    const bad = await h.call('emulate.timezone', { timezoneId: 'Nowhere/City' });
    expect(bad.ok ? undefined : bad.error.code).toBe('E_INVALID_PARAMS');
    await h.ok('emulate.reset');
    expect(sent(h.browser, 'Emulation.setUserAgentOverride').at(-1)).toEqual({ userAgent: 'UA/1' });
  });

  it('emulate.geolocation grants the permission for the tab origin; reset reverts it', async () => {
    const settings: ({ primaryPattern: string; setting: string } | 'clear')[] = [];
    h.browser.api.contentSettings = {
      location: {
        set: async (details) => {
          settings.push(details);
        },
        clear: async () => {
          settings.push('clear');
        },
      },
    };
    const tab = await h.browser.api.tabs.get(h.tabId);
    const pattern = originPattern(tab.url);
    expect(pattern).toMatch(/^https?:\/\/[^/]+\/\*$/);
    expect(await h.ok('emulate.geolocation', { latitude: 1.5, longitude: 2.5 })).toEqual({
      latitude: 1.5,
      longitude: 2.5,
      accuracy: 10,
    });
    expect(sent(h.browser, 'Emulation.setGeolocationOverride')[0]).toMatchObject({ latitude: 1.5 });
    expect(settings).toEqual([{ primaryPattern: pattern, setting: 'allow' }]);
    await h.ok('emulate.reset');
    // The extension's rule is removed (the user's own setting applies again), not overwritten.
    expect(settings.at(-1)).toBe('clear');
    expect(h.container.resolve(TOKENS.geolocationGrants).patterns()).toEqual([]);
    expect(originPattern('about:blank')).toBeUndefined();
    expect(originPattern('http://127.0.0.1:8080/a?b')).toBe('http://127.0.0.1:8080/*');
  });

  it('download.url tracks the download and waits for completion', async () => {
    const onCreated = new FakeEvent<(item: DownloadItem) => void>();
    const onChanged = new FakeEvent<(delta: { id: number; state?: { current?: string } }) => void>();
    const items = new Map<number, DownloadItem>();
    h.browser.api.downloads = {
      download: async ({ url, filename }) => {
        const item: DownloadItem = {
          id: 5,
          url,
          filename: `/dl/${filename}`,
          state: 'in_progress',
          bytesReceived: 0,
          totalBytes: 10,
          startTime: '2024-01-01T00:00:00Z',
        };
        items.set(5, item);
        setTimeout(() => {
          Object.assign(item, { state: 'complete', bytesReceived: 10 });
          onChanged.emit({ id: 5, state: { current: 'complete' } });
        }, 20);
        return 5;
      },
      search: async ({ id }) =>
        id === undefined ? [...items.values()] : items.has(id) ? [items.get(id) as DownloadItem] : [],
      onCreated,
      onChanged: onChanged as never,
    };
    // Services built before the API was patched: rebuild the container with downloads available.
    const c = createBackgroundContainer({
      api: h.browser.api,
      environment: chromeEnv(ALL_CAPS),
      logger: silentLogger,
      socketFactory: idleSocket,
    });
    await startBackground(c);
    const req: RequestFrame = {
      t: 'req',
      id: 'd1',
      method: 'download.url',
      params: { url: 'https://a.test/f.zip', filename: 'f.zip', wait: true },
      timeoutMs: 3000,
    };
    const res = await c.resolve(TOKENS.dispatcher).handle(req);
    expect(res.ok ? res.result : res.error).toEqual({
      id: 5,
      state: 'complete',
      filename: '/dl/f.zip',
      bytes: 10,
    });
    const list = await c
      .resolve(TOKENS.dispatcher)
      .handle({ t: 'req', id: 'd2', method: 'download.list', params: {} });
    expect(list.ok ? list.result : list.error).toEqual({
      downloads: [expect.objectContaining({ id: 5, state: 'complete' })],
    });
  });
});
