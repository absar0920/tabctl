import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InstanceInfo } from '@tabctl/protocol';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { type LaunchedFirefox, launchFirefox } from './harness/browser.js';
import { cliFor, fixtureUrl } from './harness/context.js';
import type { CreatedGroup, GroupInfo, TabInfo } from './harness/fixtures.js';
import { imageInfo } from './harness/images.js';
import { findFirefox } from './harness/paths.js';
import { ProcessManager } from './harness/processes.js';

/**
 * The same CLI surface against real headless Firefox (gecko engine, no debugger: every command runs
 * on the scripting driver), launched through `tabctl launch --browser firefox --headless`.
 * Skipped when no Firefox is installed (`pnpm setup:firefox`, or TABCTL_FIREFOX=<path>).
 */
const firefox = findFirefox();
if (!firefox) {
  console.warn(
    '[e2e] Firefox suite skipped: no Firefox found. Run `pnpm setup:firefox` (installs into ~/.cache/tabctl/firefox) or set TABCTL_FIREFOX=<path to firefox>.',
  );
}

const ctx = inject('e2e');
const cli = cliFor(ctx);
const url = (path: string) => fixtureUrl(ctx, path);
const LABEL = 'e2e-firefox';
const processes = new ProcessManager();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Every command goes to the Firefox instance (the shared Chrome is connected too). */
const ff = (...args: string[]) => [...args, '--browser', LABEL];

let launched: LaunchedFirefox;
let group: CreatedGroup;
let tab: string;
let out: string;

const t = (...args: string[]) => ff(...args, '--tab', tab);
const value = async <T = unknown>(expression: string, ...flags: string[]): Promise<T> =>
  (await cli.ok<{ value: T }>(t('eval', expression, ...flags))).value;
const goto = (path: string) => cli.ok<{ url: string; title: string }>(t('goto', url(path)));
const instances = async () => (await cli.ok<{ instances: InstanceInfo[] }>(['browsers'])).instances;

describe.skipIf(!firefox)('Firefox (gecko, scripting driver)', () => {
  beforeAll(async () => {
    out = await mkdtemp(join(tmpdir(), 'tabctl-e2e-firefox-'));
    launched = await launchFirefox(processes, cli, {
      dir: join(ctx.root, 'browser-firefox'),
      label: LABEL,
      firefox: firefox as string,
    });
    group = await cli.ok<CreatedGroup>(ff('group', 'create', 'E2E Firefox', '--url', url('/page-a.html')));
    tab = String(group.tabId);
    await cli.ok(t('tab', 'wait', '--state', 'load'));
  }, 120_000);

  afterAll(async () => {
    if (group) await cli.run(ff('group', 'close', '--group-id', String(group.groupId)));
    await processes.killAll();
    // Leave the daemon with only the shared Chrome instance for the files that count instances.
    for (let i = 0; i < 100 && (await instances()).some((x) => x.label === LABEL); i++) await sleep(100);
    if (out) await rm(out, { recursive: true, force: true });
  });

  describe('launch and instance', () => {
    it('tabctl launch starts Firefox headless with a bootstrap copy of dist/firefox', () => {
      expect(launched).toMatchObject({
        executable: firefox,
        headless: true,
        profile: join(ctx.root, 'browser-firefox', 'profile'),
        extension: join(ctx.root, 'browser-firefox', 'profile', 'tabctl-extension-firefox'),
      });
      expect(launched.pid).toBeGreaterThan(0);
    });

    it('connects as a gecko instance without the debugger', async () => {
      const instance = (await instances()).find((i) => i.label === LABEL);
      expect(instance).toMatchObject({
        label: LABEL,
        browser: { name: 'Firefox', engine: 'gecko', version: expect.stringMatching(/^\d+\./) },
      });
      expect(instance?.capabilities).toEqual(expect.arrayContaining(['scripting', 'cookies']));
      expect(instance?.capabilities).not.toContain('debugger');
      expect(instance?.capabilities).not.toContain('pageCapture');
    });

    it('debugger-only commands fail with E_UNSUPPORTED', async () => {
      expect(await cli.fail(t('pdf', join(out, 'x.pdf')))).toMatchObject({
        code: 'E_UNSUPPORTED',
        exitCode: 10,
      });
    });
  });

  describe('groups', () => {
    it('group create/list use native tab groups when Firefox has them, else a virtual group', async () => {
      const instance = (await instances()).find((i) => i.label === LABEL) as InstanceInfo;
      const native = instance.capabilities.includes('tabGroups');
      const { groups } = await cli.ok<{ groups: GroupInfo[] }>(ff('group', 'list'));
      const found = groups.find((g) => g.groupId === group.groupId);
      expect(found).toMatchObject({ title: 'E2E Firefox', native, currentTabId: group.tabId });
      expect(found?.tabs.map((x) => x.id)).toEqual([group.tabId]);
      expect(found?.tabs[0]).toMatchObject({ url: url('/page-a.html'), title: 'Page A', current: true });
    });

    it('group update renames and recolors', async () => {
      const updated = await cli.ok(
        ff('group', 'update', '--group-id', String(group.groupId), '--title', 'E2E Fx', '--color', 'green'),
      );
      expect(updated).toMatchObject({ groupId: group.groupId, title: 'E2E Fx', color: 'green' });
    });

    it('tabs of a released group are refused (scope)', async () => {
      const other = await cli.ok<CreatedGroup>(
        ff('group', 'create', 'E2E Fx Scope', '--url', url('/page-b.html')),
      );
      await cli.ok(ff('tab', 'wait', '--tab', String(other.tabId)));
      expect(await cli.ok(ff('group', 'release', '--group-id', String(other.groupId)))).toEqual({
        released: other.groupId,
      });
      const tabs = (await cli.ok<{ tabs: TabInfo[] }>(ff('tab', 'list'))).tabs;
      expect(tabs.some((x) => x.id === other.tabId)).toBe(false);
      for (const args of [
        ['tab', 'info', String(other.tabId)],
        ['page', 'text', '--tab', String(other.tabId)],
        ['js', 'eval', 'document.title', '--tab', String(other.tabId)],
        ['tab', 'navigate', url('/page-a.html'), '--tab', String(other.tabId)],
        ['tab', 'close', String(other.tabId)],
      ]) {
        expect(await cli.fail(ff(...args)), args.join(' ')).toMatchObject({
          code: 'E_TAB_NOT_CONTROLLED',
          exitCode: 5,
        });
      }
      // Take it back to close it (adopting works on Firefox too).
      await cli.ok(ff('group', 'adopt', String(other.groupId)));
      expect(await cli.ok(ff('group', 'close', '--group-id', String(other.groupId)))).toEqual({
        closed: other.groupId,
        tabs: 1,
      });
    });
  });

  describe('tabs', () => {
    it('open, list, navigate, back/forward, close', async () => {
      const opened = await cli.ok<TabInfo>(
        ff('tab', 'open', url('/page-b.html'), '--group-id', String(group.groupId)),
      );
      expect(opened).toMatchObject({ url: url('/page-b.html'), title: 'Page B', status: 'complete' });
      expect(opened.groupId).toBe(group.groupId);
      const ids = (await cli.ok<{ tabs: TabInfo[] }>(ff('tab', 'list'))).tabs.map((x) => x.id);
      expect(ids).toEqual(expect.arrayContaining([group.tabId, opened.id]));

      const id = String(opened.id);
      expect(await cli.ok(ff('goto', url('/forms.html'), '--tab', id))).toMatchObject({
        url: url('/forms.html'),
        title: 'Forms',
        status: 'complete',
        navigated: true,
        httpStatus: 200,
      });
      expect(await cli.ok(ff('tab', 'back', '--tab', id))).toMatchObject({
        url: url('/page-b.html'),
        navigated: true,
      });
      expect(await cli.ok(ff('tab', 'forward', '--tab', id))).toMatchObject({
        url: url('/forms.html'),
        navigated: true,
      });
      // No forward entry: Firefox's goForward is a silent no-op, which must not wait for a load.
      const started = Date.now();
      expect(await cli.ok(ff('tab', 'forward', '--tab', id))).toMatchObject({
        url: url('/forms.html'),
        navigated: false,
      });
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(await cli.ok(ff('tab', 'close', id))).toMatchObject({ closed: opened.id });
      expect(await cli.fail(ff('tab', 'info', id))).toMatchObject({ code: 'E_TAB_NOT_FOUND' });
    });

    it('navigating the same tab repeatedly never reports an aborted load as an error', async () => {
      for (const path of ['/forms.html', '/interact.html', '/page-a.html', '/index.html']) {
        expect(await goto(path)).toMatchObject({ url: url(path) });
      }
    });
  });

  describe('page reading', () => {
    it('map lists roles, names and values with refs', async () => {
      await goto('/forms.html');
      const map = await cli.ok<{ text: string; count: number; title: string }>(t('map'));
      expect(map.title).toBe('Forms');
      expect(map.text).toMatch(/\[e\d+[a-z][a-z0-9]{2}\] heading "Sign up" level=1/);
      expect(map.text).toMatch(/\[e\d+[a-z][a-z0-9]{2}\] textbox "Email" type=email value="pre@example.com"/);
      expect(map.text).toContain('textbox "Password" type=password value="••••"');
      expect(map.text).toContain('button "Disabled action" disabled');
      expect(map.count).toBe(13);
    });

    it('text and markdown', async () => {
      const text = await cli.ok<{ text: string }>(t('text'));
      expect(text.text).toContain('Sign up');
      expect(text.text).toContain('Controlled input');
      const markdown = await cli.ok<{ markdown: string }>(t('markdown'));
      expect(markdown.markdown).toMatch(/^# Sign up/m);
      expect(markdown.markdown).toMatch(/^## Controlled input/m);
    });
  });

  describe('scripts', () => {
    it('js eval in the page (main world) and the isolated world', async () => {
      await goto('/interact.html');
      expect(await cli.ok(t('eval', 'document.title'))).toEqual({
        value: 'Interact',
        type: 'string',
        driver: 'scripting',
      });
      // The default world is the page's: its globals are visible.
      expect(await value('typeof window.clicks')).toBe('number');
      expect(await value('new Promise((r) => setTimeout(() => r({ a: [1, 2] }), 50))')).toEqual({
        a: [1, 2],
      });
      // Statement lists evaluate to their completion value (like the console / CDP).
      expect(await value('const n = 2; n + document.title.length')).toBe(10);
      // Firefox applies the extension's MV3 CSP to content scripts: no string eval in the isolated world.
      const isolated = await cli.fail(t('eval', '1', '--world', 'isolated'));
      expect(isolated).toMatchObject({ code: 'E_UNSUPPORTED', exitCode: 10 });
      expect(isolated.hint).toMatch(/--world main/);
      const error = await cli.fail(t('eval', 'throw new Error("boom")'));
      expect(error).toMatchObject({ code: 'E_SCRIPT_ERROR', exitCode: 9 });
      expect(error.message).toContain('boom');
    });

    it('a page CSP that forbids eval still answers plain property paths', async () => {
      await goto('/csp.html');
      expect(await value('document.title')).toBe('Strict CSP');
      expect(await value('document.getElementById')).toBe('[Function getElementById]');
      const blocked = await cli.fail(t('eval', 'document.title.length + 1'));
      expect(blocked).toMatchObject({ code: 'E_SCRIPT_ERROR' });
      expect(blocked.hint).toMatch(/property path/);
      await goto('/interact.html');
    });

    it('js run with args', async () => {
      expect(
        await cli.ok(t('js', 'run', '--code', 'return args[0] + document.title', '--args', '["x-"]')),
      ).toMatchObject({ value: 'x-Interact' });
    });
  });

  describe('interaction (synthetic events)', () => {
    it('upload: the daemon reads the files and the page sets them on the input', async () => {
      await goto('/interact.html');
      const a = join(out, 'a.txt');
      const b = join(out, 'b.csv');
      await writeFile(a, 'alpha');
      await writeFile(b, 'x,y\n1,2\n');
      expect(await cli.ok(t('upload', '#file', a, b))).toMatchObject({
        ok: true,
        files: 2,
        driver: 'scripting',
      });
      expect(await value('window.files')).toEqual(['a.txt', 'b.csv']);
      expect(await value('document.getElementById("file").files[0].text()')).toBe('alpha');
      expect(await value('document.getElementById("file").files[1].type')).toBe('text/csv');
      expect(await cli.fail(t('upload', '#file', join(out, 'missing.txt')))).toMatchObject({
        code: 'E_INVALID_PARAMS',
      });
    });

    it('click by css, text and ref', async () => {
      await goto('/interact.html');
      expect(await cli.ok(t('click', '#counter'))).toMatchObject({ ok: true, driver: 'scripting' });
      await cli.ok(t('click', 'text=Count 1'));
      const map = await cli.ok<{ text: string }>(t('map'));
      const ref = /\[(e\d+[a-z][a-z0-9]{2})\] button "Count 2"/.exec(map.text)?.[1];
      expect(ref, map.text).toBeDefined();
      expect(await cli.ok(t('click', ref as string))).toMatchObject({ ok: true, ref });
      expect(await value('window.clicks', '--world', 'main')).toBe(3);
    });

    it('fill, type and press', async () => {
      await cli.ok(t('fill', '#q', 'abc'));
      await cli.ok(t('type', '#q', 'def'));
      expect(await value('document.getElementById("q").value')).toBe('abcdef');
      expect(await value('window.keys.filter((k) => k.startsWith("q:")).join("")', '--world', 'main')).toBe(
        'q:dq:eq:f',
      );
      await cli.ok(t('type', '#q', 'tabctl', '--clear'));
      await cli.ok(t('press', 'Enter', '--locator', '#q'));
      expect(await value('window.searched', '--world', 'main')).toBe('tabctl');
      await cli.ok(t('press', 'Control+A', 'Backspace', '--locator', '#q'));
      expect(await value('document.getElementById("q").value')).toBe('');
    });

    it('fill a React-style controlled input', async () => {
      await goto('/forms.html');
      await cli.ok(t('fill', '#controlled', 'from firefox'));
      expect(await value('[controlled.value, window.__controlledState.value]', '--world', 'main')).toEqual([
        'from firefox',
        'from firefox',
      ]);
    });

    it('missing elements fail with E_ELEMENT_NOT_FOUND', async () => {
      expect(await cli.fail(t('click', '#nope', '--timeout-ms', '300'))).toMatchObject({
        code: 'E_ELEMENT_NOT_FOUND',
        exitCode: 6,
      });
    });
  });

  describe('capture.screenshot (captureVisibleTab)', () => {
    it('PNG and JPEG of the viewport, written by the CLI', async () => {
      await goto('/long.html');
      const [width, height] = await value<[number, number]>('[innerWidth, innerHeight]');
      const png = await cli.ok<{ path: string; bytes: number; driver: string }>(
        t('screenshot', join(out, 'ff.png')),
      );
      expect(png.driver).toBe('scripting');
      const bytes = await readFile(png.path);
      expect(bytes.length).toBe(png.bytes);
      expect(imageInfo(bytes)).toEqual({ format: 'png', width, height });
      const jpeg = await cli.ok<{ path: string }>(t('screenshot', join(out, 'ff.jpg'), '--format', 'jpeg'));
      expect(imageInfo(await readFile(jpeg.path)).format).toBe('jpeg');
    });
  });

  describe('waiting', () => {
    it('wait selector, text, url, idle and function', async () => {
      await goto('/interact.html');
      await cli.ok(t('click', '#reveal'));
      expect(await cli.ok(t('wait-for', '#late'))).toMatchObject({ ok: true });
      await cli.ok(t('wait', 'selector', '#spinner', '--state', 'detached'));
      await cli.ok(t('wait', 'text', 'Loaded later'));
      expect((await cli.fail(t('wait-for', '#never', '--timeout-ms', '300'))).code).toBe('E_TIMEOUT');

      await cli.ok(t('click', '#push'));
      expect(await cli.ok(t('wait', 'url', 'step=2'))).toMatchObject({ url: url('/interact.html?step=2') });

      await cli.ok(t('eval', 'fetch("/slow?ms=400"); 1', '--world', 'main'));
      const idle = await cli.ok<{ ok: boolean; waitedMs: number }>(t('wait', 'idle', '--idle-ms', '300'));
      expect(idle.ok).toBe(true);
      expect(idle.waitedMs).toBeGreaterThanOrEqual(300);

      const fn = await cli.ok<{ value: unknown }>(
        t('wait', 'function', 'document.getElementById("late")?.textContent', '--poll-ms', '50'),
      );
      expect(fn.value).toBe('Loaded later');
    });
  });

  describe('cookies and storage', () => {
    it('cookies set/get/clear, scoped to controlled tabs', async () => {
      await goto('/index.html');
      expect(await cli.ok(t('cookies', 'set', 'theme', 'dark'))).toMatchObject({
        cookie: { name: 'theme', value: 'dark' },
      });
      await cli.ok(t('cookies', 'set', 'session', 's3cret', '--http-only'));
      expect(await value('document.cookie')).toBe('theme=dark');
      const { cookies } = await cli.ok<{ cookies: { name: string; value: string; httpOnly: boolean }[] }>(
        t('cookies'),
      );
      expect(cookies.map((c) => [c.name, c.value, c.httpOnly]).sort()).toEqual([
        ['session', 's3cret', true],
        ['theme', 'dark', false],
      ]);
      expect(await cli.ok(t('cookies', 'clear', 'theme'))).toEqual({ removed: 1 });
      expect(await cli.ok(t('cookies', 'clear'))).toEqual({ removed: 1 });
      expect(await cli.fail(t('cookies', '--url', 'https://example.invalid/'))).toMatchObject({
        code: 'E_PERMISSION',
      });
    });

    it('localStorage and sessionStorage', async () => {
      const origin = ctx.fixtureOrigin;
      expect(await cli.ok(t('storage', 'set', 'flag', 'on'))).toEqual({ origin, key: 'flag' });
      await cli.ok(t('storage', 'set', 'cart', '{"items":[1]}', '--area', 'session'));
      expect(await value('[localStorage.flag, sessionStorage.cart]')).toEqual(['on', '{"items":[1]}']);
      expect(await cli.ok(t('storage', 'get'))).toEqual({ origin, entries: { flag: 'on' } });
      expect(await cli.ok(t('storage', 'clear', 'flag'))).toEqual({ origin, removed: 1 });
      expect(await cli.ok(t('storage', 'clear', '--area', 'session'))).toEqual({ origin, removed: 1 });
    });
  });
});
