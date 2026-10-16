import { describe, expect, it } from 'vitest';
import { settle } from './fakes/fake-browser.js';
import { bootBackground } from './fakes/helpers.js';

async function setup() {
  const h = await bootBackground();
  const tab = await h.ok<{ id: number }>('tab.open', { url: 'https://a.test' });
  h.browser.cdpHandler = (method) =>
    method === 'Runtime.evaluate' ? { result: { type: 'number', value: 1 } } : {};
  await h.ok('js.eval', { expression: '1' }); // the debugger is attached now
  const open = (type: string, message: string, defaultPrompt?: string) =>
    h.browser.events.cdpEvent.emit({ tabId: tab.id }, 'Page.javascriptDialogOpening', {
      type,
      message,
      ...(defaultPrompt !== undefined ? { defaultPrompt } : {}),
    });
  return { ...h, tabId: tab.id, open };
}

const handled = (h: Awaited<ReturnType<typeof setup>>) =>
  h.browser.sentCommands.filter((c) => c.method === 'Page.handleJavaScriptDialog').map((c) => c.params);

describe('a dialog left open (no policy)', () => {
  it('is reported, makes page commands fail fast with E_DIALOG_OPEN, and dialog.accept closes it', async () => {
    const h = await setup();
    h.open('confirm', 'Delete?');
    await settle();
    const list = await h.ok<{ pending: unknown; dialogs: { handled: string }[] }>('dialog.list');
    expect(list.pending).toMatchObject({ type: 'confirm', message: 'Delete?' });
    expect(list.dialogs.map((d) => d.handled)).toEqual(['none']);
    for (const [method, params] of [
      ['js.eval', { expression: '2' }],
      ['page.text', {}],
    ] as const) {
      const res = await h.call(method, params);
      expect(res, method).toMatchObject({
        ok: false,
        error: { code: 'E_DIALOG_OPEN', hint: expect.stringMatching(/dialog accept/) },
      });
      if (!res.ok) expect(res.error.message).toMatch(/confirm\(\) dialog is open.*Delete\?/);
    }
    // Commands that do not touch the page still work.
    expect(await h.ok('tab.info')).toMatchObject({ id: h.tabId });
    expect(await h.ok('dialog.accept')).toEqual({ handled: 'accepted', type: 'confirm', message: 'Delete?' });
    expect(handled(h)).toEqual([{ accept: true }]);
    expect(await h.ok('js.eval', { expression: '1' })).toMatchObject({ value: 1 });
    const after = await h.ok<{ pending: unknown; dialogs: { handled: string }[] }>('dialog.list');
    expect(after.pending).toBeNull();
    expect(after.dialogs.map((d) => d.handled)).toEqual(['accepted']);
  });

  it('fails a command in flight at once instead of timing out', async () => {
    const h = await setup();
    let finish: (value: unknown) => void = () => undefined;
    h.browser.cdpHandler = (method) =>
      method === 'Runtime.evaluate' ? new Promise((resolve) => (finish = resolve)) : {};
    const started = Date.now();
    const running = h.call('js.eval', { expression: 'document.querySelector("button").click()' }, 10_000);
    await settle(20);
    h.open('alert', 'Saved');
    const res = await running;
    expect(res).toMatchObject({ ok: false, error: { code: 'E_DIALOG_OPEN' } });
    expect(Date.now() - started).toBeLessThan(1000);
    finish({ result: { type: 'undefined' } });
  });

  it('prompt text, dismiss, and the policy handling an open dialog right away', async () => {
    const h = await setup();
    h.open('prompt', 'Name?', 'anon');
    await settle();
    expect(await h.ok('dialog.accept', { promptText: 'Ada' })).toMatchObject({ handled: 'accepted' });
    h.open('prompt', 'Again?', 'anon');
    await settle();
    expect(await h.ok('dialog.dismiss')).toMatchObject({ handled: 'dismissed', type: 'prompt' });
    h.open('confirm', 'Sure?');
    await settle();
    expect(await h.ok('dialog.policy', { action: 'dismiss' })).toMatchObject({ action: 'dismiss' });
    expect(handled(h)).toEqual([{ accept: true, promptText: 'Ada' }, { accept: false }, { accept: false }]);
    expect((await h.ok<{ pending: unknown }>('dialog.list')).pending).toBeNull();
    expect(await h.call('dialog.dismiss')).toMatchObject({ ok: false, error: { code: 'E_BAD_REQUEST' } });
  });

  it('without the debugger dialog.accept is unsupported (use a policy)', async () => {
    const h = await setup();
    await h.container.resolve(h.TOKENS.settings).update({ debugger: 'never' });
    expect(await h.call('dialog.accept')).toMatchObject({
      ok: false,
      error: { code: 'E_UNSUPPORTED', hint: expect.stringMatching(/dialog policy/) },
    });
  });

  it('a dialog closed by the user is no longer pending', async () => {
    const h = await setup();
    h.open('alert', 'Hi');
    await settle();
    h.browser.events.cdpEvent.emit({ tabId: h.tabId }, 'Page.javascriptDialogClosed', { result: true });
    await settle();
    expect((await h.ok<{ pending: unknown }>('dialog.list')).pending).toBeNull();
    expect(await h.ok('js.eval', { expression: '1' })).toMatchObject({ value: 1 });
  });
});
