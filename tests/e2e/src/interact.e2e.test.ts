import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { cliFor, fixtureUrl } from './harness/context.js';
import { type CreatedGroup, closeGroup, createGroup } from './harness/fixtures.js';

const ctx = inject('e2e');
const cli = cliFor(ctx);
const url = (path: string) => fixtureUrl(ctx, path);

interface ActionResult {
  ok: boolean;
  locator: string;
  ref?: string;
  driver: 'cdp' | 'scripting';
  changed?: boolean;
  count?: number;
  warning?: string;
}

let group: CreatedGroup;
let tab: string;
let tmp: string;
beforeAll(async () => {
  group = await createGroup(cli, 'E2E Interact', url('/interact.html'));
  tab = String(group.tabId);
  tmp = await mkdtemp(join(tmpdir(), 'tabctl-e2e-upload-'));
});
afterAll(async () => {
  await closeGroup(cli, group?.groupId);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

const t = (...args: string[]) => [...args, '--tab', tab];
const act = (...args: string[]) => cli.ok<ActionResult>(t(...args));
const value = async <T = unknown>(expression: string): Promise<T> =>
  (await cli.ok<{ value: T }>(t('eval', expression))).value;
const reload = () => cli.ok(t('goto', url('/interact.html')));

describe('el.click with every locator kind', () => {
  beforeAll(reload);

  it('clicks by ref from the last map, with trusted CDP input', async () => {
    const map = await cli.ok<{ text: string }>(t('map'));
    const ref = /\[(e\d+[a-z][a-z0-9]{2})\] button "Count 0"/.exec(map.text)?.[1];
    expect(ref, map.text).toBeDefined();
    const result = await act('click', ref as string);
    expect(result).toMatchObject({ ok: true, ref, driver: 'cdp' });
    expect(await value('[window.clicks, window.lastClickTrusted]')).toEqual([1, true]);
  });

  it('clicks by css (bare and css= prefix), text, role and xpath', async () => {
    await act('click', '#counter');
    await act('click', 'css=button#counter');
    await act('click', 'text=Count 3');
    await act('click', 'role=button[name="count"]');
    expect(await value('window.clicks')).toBe(5);
    await act('click', '//span[@class="xp"]');
    await act('click', 'xpath=//button[@id="counter"]');
    expect(await value('[window.clicks, window.xpathClicked]')).toEqual([6, true]);
  });

  it('reports how many elements a locator matched, and warns when it was ambiguous', async () => {
    const unique = await cli.ok<ActionResult>(t('focus', 'css=button#counter'));
    expect(unique).toMatchObject({ ok: true, count: 1 });
    expect(unique.warning).toBeUndefined();
    const ambiguous = await cli.ok<ActionResult>(t('focus', 'css=button'));
    expect(ambiguous.count).toBeGreaterThan(1);
    expect(ambiguous.warning).toMatch(
      new RegExp(`matched ${ambiguous.count} elements; acted on the first visible one`),
    );
  });

  it('scrolls far elements into view before clicking', async () => {
    await act('click', '#far');
    expect(await value('[window.farClicked, scrollY > 0]')).toEqual([true, true]);
  });

  it('fails with exit 6 for missing and covered elements', async () => {
    const missing = await cli.fail(t('click', '#nope', '--timeout-ms', '300'));
    expect(missing).toMatchObject({ code: 'E_ELEMENT_NOT_FOUND', exitCode: 6 });
    const covered = await cli.fail(t('click', '#covered', '--timeout-ms', '500'));
    expect(covered).toMatchObject({ code: 'E_ELEMENT_NOT_INTERACTABLE', exitCode: 6 });
    expect(covered.message).toMatch(/span#veil/);
    expect(covered.hint).toMatch(/--force/);
  });

  it('every hit-tested action takes the --force its "covered" hint suggests', async () => {
    const hover = await cli.fail(t('hover', '#covered', '--timeout-ms', '300'));
    expect(hover).toMatchObject({ code: 'E_ELEMENT_NOT_INTERACTABLE', exitCode: 6 });
    expect(hover.hint).toMatch(/--force/);
    expect(await act('hover', '#covered', '--force')).toMatchObject({ ok: true });
    expect(await act('dblclick', '#covered', '--force')).toMatchObject({ ok: true });
  });

  it('dblclick and hover', async () => {
    await act('dblclick', '#dbl');
    expect(await value('window.dbl')).toBe(true);
    await act('hover', '#hover-target');
    expect(await value('window.hovered')).toBe(true);
    expect(await cli.ok(t('el', 'info', '#tooltip'))).toMatchObject({ visible: true });
  });
});

describe('text entry', () => {
  beforeEach(reload);

  it('type appends key by key, --clear replaces', async () => {
    await act('fill', '#q', 'abc');
    await act('type', '#q', 'def');
    expect(await value('q.value')).toBe('abcdef');
    expect(await value('window.keys.filter((k) => k.startsWith("q:")).join("")')).toBe('q:dq:eq:f');
    await act('type', '#q', 'xyz', '--clear');
    expect(await value('q.value')).toBe('xyz');
  });

  it('type without a locator goes to the focused element', async () => {
    await act('focus', '#notes');
    expect(await value('document.activeElement.id')).toBe('notes');
    await act('el', 'type', '--text', 'line 1\nline 2');
    expect(await value('notes.value')).toBe('line 1\nline 2');
    // A lone positional is the text (usage: type [locator] <text>).
    await act('type', '!');
    expect(await value('notes.value')).toBe('line 1\nline 2!');
  });

  it('type fails instead of typing into nothing or into a non-text element', async () => {
    await value('document.activeElement.blur(), 1');
    const nothing = await cli.fail(t('type', 'lost'));
    expect(nothing).toMatchObject({ code: 'E_ELEMENT_NOT_INTERACTABLE', exitCode: 6 });
    expect(nothing.message).toMatch(/No element is focused/);
    const button = await cli.fail(t('type', '#counter', 'x', '--timeout-ms', '300'));
    expect(button).toMatchObject({ code: 'E_ELEMENT_NOT_INTERACTABLE', exitCode: 6 });
    expect(button.message).toMatch(/not editable/);
    await act('focus', '#counter');
    const widget = await cli.ok<{ warning?: string }>(t('type', 'k'));
    expect(widget.warning).toMatch(/does not accept text/);
  });

  it('fill updates a React-style controlled input; clear empties it', async () => {
    await cli.ok(t('goto', url('/forms.html')));
    await act('fill', '#controlled', 'from tabctl');
    expect(await value('[controlled.value, window.__controlledState.value]')).toEqual([
      'from tabctl',
      'from tabctl',
    ]);
    expect(await cli.ok<{ text: string }>(t('text', '#controlled-state'))).toMatchObject({
      text: 'from tabctl',
    });
    await act('el', 'clear', '#controlled');
    expect(await value('[controlled.value, window.__controlledState.value]')).toEqual(['', '']);
  });
});

describe('form controls', () => {
  beforeAll(reload);

  it('select by label or value, single and multiple', async () => {
    expect(await act('select', '#color', 'Blue')).toMatchObject({ selected: ['b'] });
    expect(await value('color.value')).toBe('b');
    expect(await act('select', '#sizes', 'S', 'Large')).toMatchObject({ selected: ['S', 'L'] });
    expect(await value('[...sizes.selectedOptions].map((o) => o.value)')).toEqual(['S', 'L']);
    const bad = await cli.fail(t('select', '#color', 'Purple'));
    expect(bad.code).toBe('E_INVALID_PARAMS');
  });

  it('check and uncheck are idempotent and report changes', async () => {
    expect(await act('check', '#news')).toMatchObject({ ok: true, changed: true });
    expect(await act('check', 'role=checkbox[name="Newsletter"]')).toMatchObject({ changed: false });
    expect(await value('news.checked')).toBe(true);
    expect(await act('uncheck', '#news')).toMatchObject({ changed: true });
    expect(await value('news.checked')).toBe(false);
  });

  it('focus, scrollIntoView and info', async () => {
    await act('focus', '#second');
    expect(await value('document.activeElement.id')).toBe('second');
    await cli.ok(t('scroll', '--to', 'top'));
    await act('el', 'scroll-into-view', '#far');
    expect(await value('far.getBoundingClientRect().top < innerHeight')).toBe(true);
    const info = await cli.ok<Record<string, unknown>>(t('inspect', '#counter'));
    expect(info).toMatchObject({
      tag: 'button',
      role: 'button',
      visible: true,
      enabled: true,
      count: 1,
      attrs: expect.objectContaining({ id: 'counter' }),
      rect: expect.objectContaining({ width: expect.any(Number), height: expect.any(Number) }),
    });
  });

  it('upload sets files on a file input', async () => {
    const a = join(tmp, 'a.txt');
    const b = join(tmp, 'b.csv');
    await writeFile(a, 'alpha');
    await writeFile(b, 'x,y\n1,2\n');
    expect(await act('upload', '#file', a, b)).toMatchObject({ ok: true, files: 2, driver: 'cdp' });
    expect(await value('window.files')).toEqual(['a.txt', 'b.csv']);
    expect(await value('file.files[0].text()')).toBe('alpha');
  });

  it('drag: HTML5 drag-and-drop and a mouse-driven drag', async () => {
    await act('drag', '#dragsrc', '#droptarget');
    expect(await value('droptarget.textContent')).toBe('Dropped payload');
    await act('drag', '#handle', '#slot');
    expect(await value('window.slotted')).toBe(true);
  });
});

describe('keyboard and mouse', () => {
  beforeEach(reload);

  it('press Enter submits the form', async () => {
    await act('fill', '#q', 'tabctl');
    await act('press', 'Enter', '--locator', '#q');
    expect(await value('window.searched')).toBe('tabctl');
  });

  it('press Control+A then Backspace clears the field', async () => {
    await act('fill', '#q', 'to be deleted');
    await act('press', 'Control+A', 'Backspace', '--locator', '#q');
    expect(await value('q.value')).toBe('');
  });

  it('press Tab moves focus, Shift+Tab moves it back', async () => {
    await act('focus', '#q');
    await act('press', 'Tab');
    expect(await value('document.activeElement.id')).toBe('second');
    await act('press', 'Shift+Tab');
    expect(await value('document.activeElement.id')).toBe('q');
  });

  it('scroll the page by pixels, to the bottom and inside an element', async () => {
    const down = await cli.ok<{ scroll: { x: number; y: number }; atBottom: boolean }>(
      t('scroll', '--y', '400'),
    );
    expect(down).toMatchObject({ scroll: { y: 400 }, atBottom: false, moved: true, target: 'page' });
    expect(await cli.ok(t('scroll', '--to', 'bottom'))).toMatchObject({ atBottom: true });
    expect(await value('Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight')).toBe(
      true,
    );
    await cli.ok(t('scroll', '--to', 'top'));
    expect(await value('scrollY')).toBe(0);
    await cli.ok(t('scroll', '--y', '250', '--locator', '#scroller'));
    expect(await value('scroller.scrollTop')).toBe(250);
  });

  it('scroll on an app shell moves its inner list, and never claims atBottom when nothing scrolls', async () => {
    await cli.ok(t('goto', url('/app-shell.html')));
    const down = await cli.ok(t('scroll', '--y', '800'));
    expect(down).toMatchObject({
      scroll: { y: 800 },
      atBottom: false,
      moved: true,
      scrollable: true,
      target: 'div#list',
    });
    expect(await value('list.scrollTop')).toBe(800);
    expect(await cli.ok(t('scroll', '--to', 'bottom'))).toMatchObject({ atBottom: true, target: 'div#list' });
    await value('list.replaceChildren(), 1');
    expect(await cli.ok(t('scroll', '--y', '800'))).toMatchObject({
      atBottom: false,
      moved: false,
      scrollable: false,
      target: 'page',
    });
  });

  it('mouse move/down/up/click at viewport coordinates are trusted events', async () => {
    await cli.ok(t('mouse', 'move', '50', '60'));
    await cli.ok(t('mouse', 'down', '50', '60'));
    await cli.ok(t('mouse', 'up', '50', '60'));
    expect(await act('mouse', 'click', '120', '30')).toMatchObject({ ok: true, driver: 'cdp' });
    const events = await value<{ type: string; x: number; y: number; trusted: boolean }[]>('window.mouse');
    const types = events.map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['mousemove', 'mousedown', 'mouseup', 'click']));
    expect(events.find((e) => e.type === 'mousedown')).toMatchObject({ x: 50, y: 60, trusted: true });
    expect(events.filter((e) => e.type === 'click').at(-1)).toMatchObject({ x: 120, y: 30 });
  });
});

describe('waiting', () => {
  beforeEach(reload);

  it('wait selector: visible, attached, hidden, detached and timeout', async () => {
    await act('click', '#reveal');
    const visible = await cli.ok<{ ok: boolean; waitedMs: number }>(t('wait-for', '#late'));
    expect(visible.ok).toBe(true);
    expect(visible.waitedMs).toBeGreaterThan(0);
    await cli.ok(t('wait', 'selector', '#late', '--state', 'attached'));
    await cli.ok(t('wait', 'selector', '#spinner', '--state', 'detached'));
    await cli.ok(t('wait', 'selector', '#tooltip', '--state', 'hidden'));
    const timeout = await cli.fail(t('wait-for', '#never', '--timeout-ms', '300'));
    expect(timeout).toMatchObject({ code: 'E_TIMEOUT', exitCode: 7 });
  });

  it('wait text appears and disappears', async () => {
    await act('click', '#reveal');
    await cli.ok(t('wait', 'text', 'loaded LATER'));
    await cli.ok(t('wait', 'text', 'Loading spinner', '--gone'));
    expect((await cli.fail(t('wait', 'text', 'never shows', '--timeout-ms', '300'))).code).toBe('E_TIMEOUT');
  });

  it('wait url with substring, glob and regex patterns', async () => {
    await act('click', '#push');
    expect(await cli.ok(t('wait', 'url', 'step=2'))).toMatchObject({ url: url('/interact.html?step=2') });
    await cli.ok(t('wait', 'url', '*/interact.html?step=*'));
    await cli.ok(t('wait', 'url', '/step=\\d$/'));
    expect((await cli.fail(t('wait', 'url', 'nowhere', '--timeout-ms', '300'))).code).toBe('E_TIMEOUT');
  });

  it('wait idle returns once requests settle', async () => {
    await cli.ok(t('eval', 'fetch("/slow?ms=400"); 1'));
    const idle = await cli.ok<{ ok: boolean; waitedMs: number }>(t('wait', 'idle', '--idle-ms', '300'));
    expect(idle.ok).toBe(true);
    expect(idle.waitedMs).toBeGreaterThanOrEqual(300);
  });

  it('wait function returns the truthy value', async () => {
    await act('click', '#reveal');
    const result = await cli.ok<{ value: unknown }>(
      t('wait', 'function', 'document.getElementById("late")?.textContent', '--poll-ms', '50'),
    );
    expect(result.value).toBe('Loaded later');
    expect((await cli.fail(t('wait', 'function', 'false', '--timeout-ms', '300'))).code).toBe('E_TIMEOUT');
  });
});
