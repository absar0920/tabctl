import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StoredControlState } from '../src/background/control.js';
import { RefCountedDomains } from '../src/background/devtools/cdp-domains.js';
import { PendingDialogs } from '../src/background/devtools/pending-dialogs.js';
import { CdpDriver, remoteValue, withArgs } from '../src/background/drivers/cdp.js';
import { DebuggerSessions } from '../src/background/drivers/cdp-sessions.js';
import type { Driver } from '../src/background/drivers/driver.js';
import { pageEvaluate } from '../src/background/drivers/page-input.js';
import { ScriptingDriver } from '../src/background/drivers/scripting.js';
import { ScriptingPageScripts } from '../src/background/drivers/scripts.js';
import { OptionDriverSelector } from '../src/background/drivers/selector.js';
import { VirtualGroupProvider } from '../src/background/groups/virtual.js';
import type { PageAgent } from '../src/background/page/agent.js';
import { AgentTabAccess } from '../src/background/tabs/access.js';
import { MAX_RESULT_BYTES, toJsonSafe } from '../src/shared/json-safe.js';
import { FakeBrowser } from './fakes/fake-browser.js';
import { allowAllTabs, chromeEnv, settingsFor, silentLogger } from './fakes/helpers.js';

async function setup() {
  const browser = new FakeBrowser();
  browser.createWindow();
  const groups = new VirtualGroupProvider(browser.api);
  await groups.init();
  const { tabId } = await groups.create({ title: 'A', color: 'blue' });
  const debuggerApi = browser.api.debugger;
  if (!debuggerApi) throw new Error('no debugger');
  const control = new StoredControlState(browser.local);
  const dialogs = new PendingDialogs();
  const access = new AgentTabAccess(groups, control, dialogs);
  const sessions = new DebuggerSessions(
    debuggerApi,
    browser.api.tabs,
    groups,
    access,
    dialogs,
    silentLogger,
    1000,
  );
  return { browser, groups, tabId, sessions, control, dialogs };
}

describe('DebuggerSessions', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('never detaches for idleness while a command is still running', async () => {
    const { browser, tabId, sessions } = await setup();
    let finish: (value: unknown) => void = () => undefined;
    browser.cdpHandler = (method) =>
      method === 'Slow.command' ? new Promise((resolve) => (finish = resolve)) : {};
    const slow = sessions.send(tabId, 'Slow.command');
    await vi.advanceTimersByTimeAsync(5000); // 5× the idle time
    expect(sessions.isAttached(tabId)).toBe(true);
    finish({ done: true });
    await expect(slow).resolves.toEqual({ done: true });
    await vi.advanceTimersByTimeAsync(1100);
    expect(sessions.isAttached(tabId)).toBe(false);
    await sessions.dispose();
  });

  it('attaches lazily once, detaches after idle time', async () => {
    const { browser, tabId, sessions } = await setup();
    expect(browser.attached.size).toBe(0);
    await Promise.all([sessions.send(tabId, 'A.one'), sessions.send(tabId, 'A.two')]);
    expect(browser.attached.has(tabId)).toBe(true);
    // Every attach enables the Page domain (dialogs are tracked) and focus emulation (hidden tabs
    // would never dispatch mouse moves) before the first command.
    expect(browser.sentCommands.map((c) => c.method)).toEqual([
      'Page.enable',
      'Emulation.setFocusEmulationEnabled',
      'A.one',
      'A.two',
    ]);
    expect(browser.sentCommands[1]?.params).toEqual({ enabled: true });
    await vi.advanceTimersByTimeAsync(900);
    await sessions.send(tabId, 'A.three'); // resets the idle timer
    await vi.advanceTimersByTimeAsync(900);
    expect(sessions.isAttached(tabId)).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(sessions.isAttached(tabId)).toBe(false);
    expect(browser.attached.has(tabId)).toBe(false);
  });

  it('refuses (and never re-attaches) once the tab left its agent group', async () => {
    const { browser, groups, tabId, sessions } = await setup();
    await sessions.send(tabId, 'A.one');
    expect(browser.attached.has(tabId)).toBe(true);
    await groups.removeTab(tabId); // dragged out / released: tab.removed detaches
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.attached.has(tabId)).toBe(false);
    await expect(sessions.send(tabId, 'A.two')).rejects.toMatchObject({ code: 'E_TAB_NOT_CONTROLLED' });
    await expect(sessions.hold(tabId)).rejects.toMatchObject({ code: 'E_TAB_NOT_CONTROLLED' });
    // Cleanup never attaches.
    expect(await sessions.sendIfAttached(tabId, 'Page.removeScriptToEvaluateOnNewDocument')).toBeUndefined();
    expect(browser.attached.has(tabId)).toBe(false);
    expect(browser.sentCommands.map((c) => c.method)).not.toContain('A.two');
  });

  it('a tab that leaves while the attach is in flight is detached again', async () => {
    const { browser, groups, tabId, sessions } = await setup();
    const pending = sessions.send(tabId, 'A.one');
    await groups.removeTab(tabId);
    await expect(pending).rejects.toMatchObject({ code: 'E_TAB_NOT_CONTROLLED' });
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.attached.has(tabId)).toBe(false);
    expect(browser.sentCommands.map((c) => c.method)).not.toContain('A.one');
  });

  it('typing with a delay stops at the next keystroke when the tab leaves the group', async () => {
    const { browser, groups, tabId, sessions } = await setup();
    const driver = new CdpDriver(sessions);
    const typing = driver.type(tabId, 'abcdef', 100);
    const outcome = typing.then(
      () => 'done',
      (error: { code?: string }) => error.code,
    );
    await vi.advanceTimersByTimeAsync(150); // 'a', 'b' typed
    await groups.removeTab(tabId);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await outcome).toBe('E_TAB_NOT_CONTROLLED');
    const typed = browser.sentCommands.filter((c) => c.method.startsWith('Input.')).length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(browser.sentCommands.filter((c) => c.method.startsWith('Input.')).length).toBe(typed);
    expect(typed).toBeLessThan(6 * 2);
    expect(browser.attached.has(tabId)).toBe(false);
  });

  it('hold() keeps the debugger attached until released', async () => {
    const { tabId, sessions } = await setup();
    const release = await sessions.hold(tabId);
    await sessions.send(tabId, 'X.y');
    await vi.advanceTimersByTimeAsync(5000);
    expect(sessions.isAttached(tabId)).toBe(true);
    release();
    release();
    await vi.advanceTimersByTimeAsync(1001);
    expect(sessions.isAttached(tabId)).toBe(false);
  });

  it('fans events out per tab and method, including wildcard', async () => {
    const { browser, tabId, sessions } = await setup();
    const exact = vi.fn();
    const any = vi.fn();
    const off = sessions.on(tabId, 'Runtime.consoleAPICalled', exact);
    sessions.on(tabId, '*', any);
    await sessions.send(tabId, 'Runtime.enable');
    browser.events.cdpEvent.emit({ tabId }, 'Runtime.consoleAPICalled', { a: 1 });
    browser.events.cdpEvent.emit({ tabId: tabId + 1 }, 'Runtime.consoleAPICalled', { a: 2 });
    browser.events.cdpEvent.emit({ tabId }, 'Network.requestWillBeSent', { b: 1 });
    expect(exact).toHaveBeenCalledWith({ a: 1 }, 'Runtime.consoleAPICalled', undefined);
    expect(any).toHaveBeenCalledTimes(2);
    off();
    browser.events.cdpEvent.emit({ tabId }, 'Runtime.consoleAPICalled', { a: 3 });
    expect(exact).toHaveBeenCalledTimes(1);
  });

  it('forgets sessions the browser detached and re-attaches on the next command', async () => {
    const { browser, tabId, sessions } = await setup();
    const detached = vi.fn();
    sessions.onDetach(detached);
    await sessions.send(tabId, 'A.b');
    browser.attached.delete(tabId);
    browser.events.cdpDetach.emit({ tabId }, 'canceled_by_user');
    expect(detached).toHaveBeenCalledWith({ tabId, reason: 'canceled_by_user' });
    await sessions.send(tabId, 'A.c');
    expect(browser.attached.has(tabId)).toBe(true);
  });

  it('re-attaches once when the browser says it is not attached', async () => {
    const { browser, tabId, sessions } = await setup();
    await sessions.send(tabId, 'A.b');
    browser.attached.delete(tabId); // detached behind our back, no event
    await expect(sessions.send(tabId, 'A.c')).resolves.toBeDefined();
    expect(browser.attached.has(tabId)).toBe(true);
  });

  it('a silent detach is reported like a real one, so dependants re-enable their domains', async () => {
    const { browser, tabId, sessions } = await setup();
    const detached = vi.fn();
    sessions.onDetach(detached);
    const domains = new RefCountedDomains(sessions);
    await domains.enable(tabId, 'Runtime');
    expect(browser.sentCommands.filter((c) => c.method === 'Runtime.enable')).toHaveLength(1);
    browser.attached.delete(tabId); // detached behind our back, no event
    await expect(sessions.send(tabId, 'A.c')).resolves.toBeDefined();
    expect(detached).toHaveBeenCalledWith({ tabId, reason: 'not_attached' });
    // The old lease's count is gone with the old session: a new user really enables the domain again.
    await domains.enable(tabId, 'Runtime');
    expect(browser.sentCommands.filter((c) => c.method === 'Runtime.enable')).toHaveLength(2);
  });

  it('the session re-attached after a silent detach still detaches when idle', async () => {
    const { browser, tabId, sessions } = await setup();
    await sessions.send(tabId, 'A.b');
    browser.attached.delete(tabId);
    await sessions.send(tabId, 'A.c');
    expect(browser.attached.has(tabId)).toBe(true);
    await vi.advanceTimersByTimeAsync(1100);
    expect(browser.attached.has(tabId)).toBe(false);
  });

  it('adopts its own attachment left by an earlier service worker', async () => {
    const { browser, tabId, sessions } = await setup();
    browser.attached.add(tabId); // attached by this extension before a service-worker restart
    await expect(sessions.send(tabId, 'A.b')).resolves.toBeDefined();
    expect(browser.sentCommands.map((c) => c.method)).toContain('A.b');
    expect(sessions.isAttached(tabId)).toBe(true);
  });

  it('a new attach waits for the detach still in flight', async () => {
    const { browser, tabId, sessions } = await setup();
    await sessions.send(tabId, 'A.b');
    const detach = browser.api.debugger?.detach;
    if (!detach || !browser.api.debugger) throw new Error('no debugger');
    let finish: () => void = () => undefined;
    browser.api.debugger.detach = (target) =>
      new Promise<void>((resolve) => {
        finish = () => void detach(target).then(resolve);
      });
    const detaching = sessions.detach(tabId);
    const next = sessions.send(tabId, 'A.c'); // would hit "already attached" before the detach lands
    await vi.advanceTimersByTimeAsync(10);
    finish();
    await detaching;
    await expect(next).resolves.toBeDefined();
    expect(browser.attached.has(tabId)).toBe(true);
  });

  it('maps attach and command failures to tabctl errors', async () => {
    const { browser, tabId, sessions } = await setup();
    browser.foreignAttached.add(tabId); // someone else (DevTools) is attached
    await expect(sessions.send(tabId, 'A.b')).rejects.toMatchObject({
      code: 'E_PERMISSION',
      hint: expect.stringMatching(/DevTools/),
    });
    browser.foreignAttached.delete(tabId);
    browser.cdpHandler = () => {
      throw new Error('Cannot access a chrome-extension:// URL of different extension');
    };
    await expect(sessions.send(tabId, 'Page.navigate')).rejects.toMatchObject({ code: 'E_PERMISSION' });
    browser.cdpHandler = () => {
      throw new Error('weird');
    };
    await expect(sessions.send(tabId, 'Page.foo')).rejects.toMatchObject({
      code: 'E_INTERNAL',
      message: 'CDP Page.foo failed: weird',
    });
  });

  it('detaches when the tab leaves its agent group', async () => {
    const { browser, groups, tabId, sessions } = await setup();
    await sessions.send(tabId, 'A.b');
    await groups.removeTab(tabId);
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.attached.has(tabId)).toBe(false);
    await sessions.dispose();
  });
});

describe('CdpDriver', () => {
  it('evaluates by value and maps exceptions', async () => {
    const { browser, tabId, sessions } = await setup();
    const driver = new CdpDriver(sessions);
    browser.cdpHandler = (method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'F' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 9 };
      if (method === 'Runtime.releaseObjectGroup') return {};
      if (method === 'Runtime.callFunctionOn') {
        return { result: { type: 'object', value: { json: '{"a":[1,"<div#x>"]}', type: 'object' } } };
      }
      const expression = (params as { expression: string }).expression;
      if (expression === 'obj') return { result: { type: 'object', objectId: 'o1' } };
      if (expression.includes('throw')) {
        return {
          result: { type: 'object' },
          exceptionDetails: {
            text: 'Uncaught',
            exception: { type: 'object', description: 'Error: bad\n    at x' },
          },
        };
      }
      return { result: { type: 'number', value: 42 } };
    };
    expect(await driver.evaluate(tabId, { expression: '6*7', world: 'main', awaitPromise: true })).toEqual({
      value: 42,
      type: 'number',
    });
    expect(browser.sentCommands.at(-1)?.params).toMatchObject({ returnByValue: false, awaitPromise: true });
    // Objects are serialized in the page (JSON-safe), then the object group is released.
    expect(await driver.evaluate(tabId, { expression: 'obj', world: 'main', awaitPromise: true })).toEqual({
      value: { a: [1, '<div#x>'] },
      type: 'object',
    });
    // The release is fire-and-forget.
    await vi.waitFor(() =>
      expect(browser.sentCommands.map((c) => c.method).slice(-3)).toEqual([
        'Runtime.evaluate',
        'Runtime.callFunctionOn',
        'Runtime.releaseObjectGroup',
      ]),
    );
    expect(browser.sentCommands.at(-2)?.params).toMatchObject({ objectId: 'o1', returnByValue: true });
    await driver.evaluate(tabId, {
      expression: 'args[0]',
      world: 'isolated',
      awaitPromise: false,
      args: [1],
    });
    expect(browser.sentCommands.at(-1)?.params).toMatchObject({
      contextId: 9,
      expression: '((args) => (args[0]\n))([1])',
    });
    await expect(
      driver.evaluate(tabId, { expression: 'throw 1', world: 'main', awaitPromise: true }),
    ).rejects.toMatchObject({
      code: 'E_SCRIPT_ERROR',
      message: 'Error: bad',
      data: { stack: 'Error: bad\n    at x' },
    });
    await sessions.dispose();
  });

  it('converts remote values', () => {
    expect(remoteValue({ type: 'undefined' })).toBeNull();
    expect(remoteValue({ type: 'number', unserializableValue: 'NaN' })).toBeNaN();
    expect(remoteValue({ type: 'number', unserializableValue: '-0' })).toBe(-0);
    expect(remoteValue({ type: 'bigint', unserializableValue: '12n' })).toBe('12n');
    expect(remoteValue({ type: 'object', value: { a: 1 } })).toEqual({ a: 1 });
    expect(withArgs('1', undefined)).toBe('1');
  });

  it('dispatches trusted key and mouse sequences', async () => {
    const { browser, tabId, sessions } = await setup();
    const driver = new CdpDriver(sessions);
    await sessions.send(tabId, 'Page.enable'); // attach first: only input commands are recorded below
    browser.sentCommands.length = 0;
    await driver.press(tabId, 'Control+a');
    const keys = browser.sentCommands.map(
      (c) => c.params as { type: string; key: string; modifiers: number },
    );
    expect(keys.map((k) => `${k.type}:${k.key}:${k.modifiers}`)).toEqual([
      'rawKeyDown:Control:2',
      'rawKeyDown:a:2',
      'keyUp:a:2',
      'keyUp:Control:0',
    ]);
    browser.sentCommands.length = 0;
    await driver.press(tabId, 'x');
    expect(browser.sentCommands[0]?.params).toMatchObject({ type: 'keyDown', text: 'x' });
    browser.sentCommands.length = 0;
    await driver.mouse(tabId, { action: 'click', x: 5, y: 6, clickCount: 2 });
    expect(browser.sentCommands.map((c) => (c.params as { type: string; clickCount?: number }).type)).toEqual(
      ['mouseMoved', 'mousePressed', 'mouseReleased', 'mousePressed', 'mouseReleased'],
    );
    expect(browser.sentCommands[3]?.params).toMatchObject({ clickCount: 2, button: 'left', x: 5, y: 6 });
    await driver.insertText(tabId, 'hi');
    expect(browser.sentCommands.at(-1)).toMatchObject({ method: 'Input.insertText', params: { text: 'hi' } });
    await sessions.dispose();
  });

  it('reports a click that navigates the page as done, not as an error', async () => {
    const { browser, tabId, sessions } = await setup();
    const driver = new CdpDriver(sessions);
    expect(await driver.mouse(tabId, { action: 'click', x: 1, y: 1 })).toEqual({ navigated: false });
    // The release starts a navigation that swaps the renderer: Chrome drops the command's answer.
    browser.cdpHandler = (method, params) => {
      if (method === 'Input.dispatchMouseEvent' && (params as { type: string }).type === 'mouseReleased') {
        throw new Error('Detached while handling command.');
      }
      return {};
    };
    expect(await driver.mouse(tabId, { action: 'click', x: 1, y: 1 })).toEqual({ navigated: true });
    // Before the press nothing happened yet: still an error.
    browser.cdpHandler = (method) => {
      if (method === 'Input.dispatchMouseEvent') throw new Error('Detached while handling command.');
      return {};
    };
    await expect(driver.mouse(tabId, { action: 'click', x: 1, y: 1 })).rejects.toMatchObject({
      code: 'E_INTERNAL',
    });
    // Other failures during the click stay errors.
    browser.cdpHandler = (method, params) => {
      if (method === 'Input.dispatchMouseEvent' && (params as { type: string }).type === 'mouseReleased') {
        throw new Error('Something else broke.');
      }
      return {};
    };
    await expect(driver.mouse(tabId, { action: 'click', x: 1, y: 1 })).rejects.toThrow(/Something else/);
    await sessions.dispose();
  });

  it('captures full-page screenshots from layout metrics', async () => {
    const { browser, tabId, sessions } = await setup();
    browser.cdpHandler = (method) =>
      method === 'Page.getLayoutMetrics'
        ? { cssContentSize: { width: 800.4, height: 3000 } }
        : { data: 'BASE64' };
    const shot = await new CdpDriver(sessions).screenshot(tabId, {
      format: 'jpeg',
      quality: 70,
      fullPage: true,
    });
    expect(shot).toEqual({ data: 'BASE64', format: 'jpeg' });
    expect(browser.sentCommands.map((c) => c.method).slice(-3)).toEqual([
      'Page.startScreencast',
      'Page.captureScreenshot',
      'Page.stopScreencast',
    ]);
    expect(browser.sentCommands.at(-2)?.params).toMatchObject({
      format: 'jpeg',
      quality: 70,
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: 801, height: 3000, scale: 1 },
    });
    await sessions.dispose();
  });
});

const unusedAgent: PageAgent = {
  call: async () => {
    throw new Error('page agent not expected');
  },
};

describe('ScriptingDriver', () => {
  it('runs page functions and unwraps their outcome', async () => {
    const { browser, tabId } = await setup();
    const scripts = new ScriptingPageScripts(browser.api, allowAllTabs);
    const driver = new ScriptingDriver(browser.api, scripts, unusedAgent, allowAllTabs);
    const calls: { name: string; args: unknown[] }[] = [];
    browser.scriptHandler = (func, args) => {
      calls.push({ name: func.name, args });
      if (func.name === 'pageEvaluate') return { ok: false, error: 'EvalError: blocked by CSP' };
      return { ok: true, value: null };
    };
    await expect(
      driver.evaluate(tabId, { expression: '1', world: 'main', awaitPromise: true }),
    ).rejects.toMatchObject({
      code: 'E_SCRIPT_ERROR',
      hint: expect.stringMatching(/Content-Security-Policy/),
    });
    await driver.press(tabId, 'Shift+Tab');
    await driver.mouse(tabId, { action: 'click', x: 1, y: 2, button: 'right' });
    await driver.insertText(tabId, 'hey');
    expect(calls.map((c) => c.name)).toEqual(['pageEvaluate', 'pageKeyboard', 'pageMouse', 'pageKeyboard']);
    expect(calls[1]?.args[0]).toMatchObject({ key: { key: 'Tab', modifiers: 8 } });
    expect(calls[2]?.args[0]).toMatchObject({ action: 'click', button: 2, clickCount: 1 });
    expect(calls[3]?.args[0]).toEqual({ text: 'hey' });
  });

  it('isolated-world eval blocked by the extension CSP (Firefox MV3) is E_UNSUPPORTED', async () => {
    const { browser, tabId } = await setup();
    const driver = new ScriptingDriver(
      browser.api,
      new ScriptingPageScripts(browser.api, allowAllTabs),
      unusedAgent,
      allowAllTabs,
    );
    browser.scriptHandler = () => ({
      ok: false,
      error: 'EvalError: call to Function() blocked by CSP',
      evalBlocked: true,
    });
    await expect(
      driver.evaluate(tabId, { expression: '1', world: 'isolated', awaitPromise: true }),
    ).rejects.toMatchObject({ code: 'E_UNSUPPORTED', hint: expect.stringMatching(/--world main/) });
    // In the main world it is the page's CSP: a script error with the CSP hint.
    await expect(
      driver.evaluate(tabId, { expression: '1', world: 'main', awaitPromise: true }),
    ).rejects.toMatchObject({
      code: 'E_SCRIPT_ERROR',
      hint: expect.stringMatching(/Content-Security-Policy/),
    });
  });

  it('activates the tab before captureVisibleTab and refuses full-page captures', async () => {
    const { browser, tabId } = await setup();
    const driver = new ScriptingDriver(
      browser.api,
      new ScriptingPageScripts(browser.api, allowAllTabs),
      unusedAgent,
      allowAllTabs,
    );
    expect(await driver.screenshot(tabId, { format: 'png' })).toEqual({ data: 'AAAA', format: 'png' });
    expect(browser.tabs.get(tabId)?.active).toBe(true);
    await expect(driver.screenshot(tabId, { format: 'png', fullPage: true })).rejects.toMatchObject({
      code: 'E_UNSUPPORTED',
    });
  });

  it('never returns a capture of another tab than the agent tab', async () => {
    const { browser, groups, tabId, control, dialogs } = await setup();
    const access = new AgentTabAccess(groups, control, dialogs);
    const driver = new ScriptingDriver(
      browser.api,
      new ScriptingPageScripts(browser.api, access),
      unusedAgent,
      access,
    );
    const windowId = browser.tabs.get(tabId)?.windowId as number;
    const userTab = browser.createTab({ windowId, url: 'https://mail.example/' });
    // The user brings their own tab to the front while the capture runs.
    browser.captureHook = () => browser.updateTab(userTab.id as number, { active: true });
    await expect(driver.screenshot(tabId, { format: 'png' })).rejects.toMatchObject({
      code: 'E_TIMEOUT',
      message: expect.stringMatching(/lost focus/),
    });
    // ... or did so during the paint delay, before the capture.
    browser.captureHook = undefined;
    const activate = browser.api.tabs.update.bind(browser.api.tabs);
    browser.api.tabs.update = async (id, p) => {
      const tab = await activate(id, p);
      browser.updateTab(userTab.id as number, { active: true });
      return tab;
    };
    let captured = 0;
    browser.captureHook = () => captured++;
    await expect(driver.screenshot(tabId, { format: 'png' })).rejects.toMatchObject({ code: 'E_TIMEOUT' });
    expect(captured).toBe(0);
    browser.api.tabs.update = activate;
    // The tab leaves agent control while the capture runs.
    browser.captureHook = () => void groups.removeTab(tabId);
    await expect(driver.screenshot(tabId, { format: 'png' })).rejects.toMatchObject({
      code: 'E_TAB_NOT_CONTROLLED',
    });
  });

  it('reports a tab closed during the capture', async () => {
    const { browser, tabId } = await setup();
    const driver = new ScriptingDriver(
      browser.api,
      new ScriptingPageScripts(browser.api, allowAllTabs),
      unusedAgent,
      allowAllTabs,
    );
    browser.captureHook = () => browser.removeTab(tabId);
    await expect(driver.screenshot(tabId, { format: 'png' })).rejects.toMatchObject({
      code: 'E_TAB_NOT_FOUND',
    });
  });

  it('reports a missing scripting API and page errors', async () => {
    const browser = new FakeBrowser();
    browser.createWindow();
    const tab = browser.createTab({});
    const scripts = new ScriptingPageScripts({ ...browser.api, scripting: undefined } as never, allowAllTabs);
    await expect(scripts.run(tab.id as number, () => 1, [])).rejects.toMatchObject({ code: 'E_UNSUPPORTED' });
    const real = new ScriptingPageScripts(browser.api, allowAllTabs);
    browser.scriptHandler = () => {
      throw new Error('ReferenceError: x is not defined');
    };
    await expect(real.run(tab.id as number, () => 1, [])).rejects.toMatchObject({ code: 'E_SCRIPT_ERROR' });
    browser.scriptHandler = () => {
      throw new Error('Cannot access contents of url "chrome://settings/".');
    };
    await expect(real.run(tab.id as number, () => 1, [])).rejects.toThrow(/Cannot access/);
  });
});

describe('OptionDriverSelector', () => {
  const scripting = { kind: 'scripting' } as Driver;
  const cdp = { kind: 'cdp' } as Driver;

  it('honours auto / always / never', async () => {
    const settings = await settingsFor(new FakeBrowser());
    const s = new OptionDriverSelector(settings, chromeEnv(), scripting, cdp);
    expect(s.select().kind).toBe('scripting');
    expect(s.select('preferred').kind).toBe('cdp');
    expect(s.select('required').kind).toBe('cdp');
    await settings.update({ debugger: 'always' });
    expect(s.select().kind).toBe('cdp');
    await settings.update({ debugger: 'never' });
    expect(s.cdpAvailable()).toBe(false);
    expect(s.select('preferred').kind).toBe('scripting');
    expect(() => s.select('required')).toThrow(
      expect.objectContaining({ code: 'E_UNSUPPORTED', hint: expect.stringMatching(/options/) }),
    );
  });

  it('falls back to scripting without the debugger capability', async () => {
    const settings = await settingsFor(new FakeBrowser());
    const s = new OptionDriverSelector(settings, chromeEnv(['scripting']), scripting, undefined);
    expect(s.select('preferred').kind).toBe('scripting');
    expect(() => s.select('required')).toThrow(
      expect.objectContaining({ hint: expect.stringMatching(/Chromium/) }),
    );
  });
});

describe('pageEvaluate', () => {
  const serializer = toJsonSafe.toString();
  const evaluate = (expression: string, source = serializer) =>
    pageEvaluate(expression, [7], true, source, MAX_RESULT_BYTES) as Promise<unknown> | unknown;

  it('evaluates expressions with args, and statement lists to their completion value', async () => {
    expect(await evaluate('args[0] * 2')).toEqual({ ok: true, value: { json: '14', type: 'number' } });
    expect(await evaluate('const x = 2; globalThis.__pe = x; x + 1')).toEqual({
      ok: true,
      value: { json: '3', type: 'number' },
    });
    expect(await evaluate('Promise.resolve("p")')).toMatchObject({ ok: true, value: { json: '"p"' } });
    expect(await evaluate('throw new Error("boom")')).toMatchObject({ ok: false, error: 'Error: boom' });
    expect(await evaluate('if (')).toMatchObject({ ok: false, error: expect.stringMatching(/^SyntaxError/) });
  });

  it('flags string evaluation forbidden by a CSP', async () => {
    const blocked = '(() => { throw new EvalError("call to Function() blocked by CSP"); })()';
    expect(await evaluate('1', blocked)).toMatchObject({ ok: false, evalBlocked: true });
  });

  it('reads a plain property path without evaluating it when the CSP forbids eval', async () => {
    const blocked = '(() => { throw new EvalError("call to Function() blocked by CSP"); })()';
    const data = { items: [{ name: 'a' }, { name: 'b', n: 10n }], self: undefined as unknown };
    data.self = data;
    (globalThis as Record<string, unknown>).__peData = data;
    try {
      expect(await evaluate('window.__peData.items[1]["name"]', blocked)).toEqual({
        ok: true,
        value: { json: '"b"', type: 'string' },
      });
      expect(await evaluate('__peData?.items[1]', blocked)).toEqual({
        ok: true,
        value: { json: '{"name":"b","n":"10"}', type: 'object' },
      });
      expect(await evaluate('__peData.missing.deeper', blocked)).toEqual({
        ok: true,
        value: { json: 'null', type: 'undefined' },
      });
      expect(await evaluate('__peData', blocked)).toMatchObject({
        ok: true,
        value: { json: expect.stringContaining('"self":"[Circular]"') },
      });
      // Anything that needs evaluation is still refused.
      expect(await evaluate('__peData.items.length + 1', blocked)).toMatchObject({
        ok: false,
        evalBlocked: true,
      });
      expect(await evaluate('fetch("/x")', blocked)).toMatchObject({ ok: false, evalBlocked: true });
    } finally {
      delete (globalThis as Record<string, unknown>).__peData;
    }
  });
});
