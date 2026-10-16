import { describe, expect, it } from 'vitest';
import { assertNavigable, isExtensionUrl, isNavigableUrl } from '../src/background/tabs/url-policy.js';
import { settle } from './fakes/fake-browser.js';
import { bootBackground } from './fakes/helpers.js';

describe('URL policy', () => {
  it('allows web pages, data:, web blob: and about:blank only', () => {
    for (const url of [
      'https://a.test/x',
      'http://localhost:3000',
      'HTTPS://A.TEST',
      'data:text/html,<p>hi</p>',
      'blob:https://a.test/0c3e',
      'about:blank',
      'about:blank#x',
    ])
      expect(isNavigableUrl(url), url).toBe(true);
    for (const url of [
      'chrome-extension://abcdefghijklmnop/options/options.html',
      'moz-extension://6f1c/popup/popup.html',
      'chrome://settings',
      'edge://settings',
      'brave://settings',
      'about:config',
      'about:debugging',
      'devtools://devtools/bundled/inspector.html',
      'view-source:https://a.test',
      'file:///etc/passwd',
      'javascript:alert(1)',
      ' java\tscript:alert(1)',
      '\u0001javascript:alert(1)',
      'blob:chrome-extension://abc/0c3e',
      'chrome-untrusted://terminal/',
      'mailto:a@b.test',
    ])
      expect(isNavigableUrl(url), url).toBe(false);
    expect(() => assertNavigable('chrome-extension://x/options.html')).toThrow(
      expect.objectContaining({ code: 'E_PERMISSION' }),
    );
  });

  it('recognises extension pages, also wrapped in blob:/filesystem:', () => {
    expect(isExtensionUrl('chrome-extension://abc/options/options.html')).toBe(true);
    expect(isExtensionUrl('moz-extension://6f1c/popup.html')).toBe(true);
    expect(isExtensionUrl('blob:chrome-extension://abc/uuid')).toBe(true);
    expect(isExtensionUrl('filesystem:chrome-extension://abc/temporary/x')).toBe(true);
    expect(isExtensionUrl('https://chrome-extension.test/')).toBe(false);
    expect(isExtensionUrl(undefined)).toBe(false);
    expect(isExtensionUrl('about:blank')).toBe(false);
  });
});

describe('extension pages stay out of agent reach', () => {
  it('refuses to open or navigate a tab to extension pages and other privileged URLs', async () => {
    const h = await bootBackground({
      caps: ['debugger', 'tabGroups', 'scripting', 'webNavigation', 'cookies', 'downloads'],
    });
    const own = h.browser.api.runtime.getURL('options/options.html');
    const tab = await h.ok<{ id: number }>('tab.open', { url: 'https://a.test' });
    for (const url of [own, 'chrome://settings', 'file:///etc/passwd', 'javascript:alert(1)']) {
      expect(await h.call('tab.navigate', { url }), url).toMatchObject({
        ok: false,
        error: { code: 'E_PERMISSION' },
      });
      expect(await h.call('tab.open', { url }), url).toMatchObject({
        ok: false,
        error: { code: 'E_PERMISSION' },
      });
      expect(await h.call('group.create', { url }), url).toMatchObject({
        ok: false,
        error: { code: 'E_PERMISSION' },
      });
    }
    expect(await h.call('download.url', { url: 'file:///etc/passwd' })).toMatchObject({
      ok: false,
      error: { code: 'E_PERMISSION' },
    });
    expect(h.browser.tabs.get(tab.id)?.url).toBe('https://a.test');
    expect([...h.browser.tabs.values()].some((t) => t.url === own)).toBe(false);
  });

  it('refuses every command on a controlled tab that shows an extension page', async () => {
    const h = await bootBackground();
    const tab = await h.ok<{ id: number }>('tab.open', { url: 'https://a.test' });
    // The user (or browser history) brings the tab to an extension page.
    h.browser.navigate(tab.id, h.browser.api.runtime.getURL('options/options.html'));
    await settle();
    for (const [method, params] of [
      ['js.eval', { expression: 'chrome.tabs.query({})' }],
      ['tab.info', {}],
      ['tab.duplicate', {}],
      ['page.text', {}],
    ] as const) {
      expect(await h.call(method, { ...params, tab: tab.id }), method).toMatchObject({
        ok: false,
        error: { code: 'E_PERMISSION' },
      });
      // Implicit current tab too.
      expect(await h.call(method, params), method).toMatchObject({
        ok: false,
        error: { code: 'E_PERMISSION' },
      });
    }
    expect(h.browser.attached.size).toBe(0);
    expect(h.browser.tabs.size).toBe(1);
  });

  it('never attaches the debugger to an extension page and detaches when a tab goes there', async () => {
    const h = await bootBackground();
    const tab = await h.ok<{ id: number }>('tab.open', { url: 'https://a.test' });
    const sessions = h.container.resolve(h.TOKENS.cdpSessions);
    if (!sessions) throw new Error('no debugger');
    await sessions.send(tab.id, 'Runtime.evaluate', { expression: '1' });
    expect(h.browser.attached.has(tab.id)).toBe(true);
    h.browser.navigate(tab.id, 'chrome-extension://fake-extension-id/popup/popup.html');
    await settle();
    expect(h.browser.attached.has(tab.id)).toBe(false);
    await expect(sessions.send(tab.id, 'Runtime.evaluate', { expression: '1' })).rejects.toMatchObject({
      code: 'E_PERMISSION',
    });
    expect(h.browser.attached.has(tab.id)).toBe(false);
  });

  it('popup messages from an extension page inside an agent tab are forbidden', async () => {
    const h = await bootBackground();
    const tab = await h.ok<{ id: number }>('tab.open', { url: 'https://a.test' });
    const ui = h.container.resolve(h.TOKENS.ui);
    const answers: unknown[] = [];
    const sender = (tabId: number) => ({
      id: 'fake-extension-id',
      url: 'chrome-extension://fake-extension-id/options/options.html',
      tab: { id: tabId } as never,
    });
    ui.receive({ tag: 'tabctl-ui', request: { type: 'status' } }, sender(tab.id), (r) => answers.push(r));
    expect(answers).toEqual([{ ok: false, error: 'forbidden' }]);
    // The options page in an ordinary tab still works.
    const outside = h.browser.createTab({ url: 'chrome-extension://fake-extension-id/options/options.html' });
    await new Promise<void>((resolve) => {
      ui.receive({ tag: 'tabctl-ui', request: { type: 'status' } }, sender(outside.id as number), (r) => {
        answers.push(r);
        resolve();
      });
    });
    expect(answers[1]).toMatchObject({ ok: true });
  });
});
