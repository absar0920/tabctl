import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { cliFor, fixtureUrl } from './harness/context.js';
import { type CreatedGroup, closeGroup, createGroup } from './harness/fixtures.js';

const ctx = inject('e2e');
const cli = cliFor(ctx);
const url = (path: string) => fixtureUrl(ctx, path);

interface ConsoleMessage {
  level: string;
  text: string;
  ts: number;
}
interface RequestEntry {
  id: string;
  url: string;
  method: string;
  status: number;
  type: string;
  mimeType?: string;
  failed: boolean;
  durationMs?: number | null;
}

let group: CreatedGroup;
let tab: string;
let out: string;
beforeAll(async () => {
  group = await createGroup(cli, 'E2E Devtools', url('/noise.html'));
  tab = String(group.tabId);
  out = await mkdtemp(join(tmpdir(), 'tabctl-e2e-devtools-'));
});
afterAll(async () => {
  await closeGroup(cli, group?.groupId);
  if (out) await rm(out, { recursive: true, force: true });
});

const t = (...args: string[]) => [...args, '--tab', tab];
const goto = (path: string) => cli.ok(t('goto', url(path)));
const value = async <T = unknown>(expression: string): Promise<T> =>
  (await cli.ok<{ value: T }>(t('eval', expression))).value;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls a reader until `done` holds (capture is asynchronous: events arrive after the action). */
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const current = await read();
    if (done(current) || Date.now() > deadline) return current;
    await sleep(100);
  }
}

describe('console capture', () => {
  const read = (...args: string[]) =>
    cli.ok<{ messages: ConsoleMessage[]; dropped: number }>(t('console', ...args));

  it('captures what the page logs after start, by level, without replaying older messages', async () => {
    // The page logged its load messages before capture started: they must not show up.
    expect(await cli.ok(t('console', 'start'))).toMatchObject({ capturing: true, driver: 'cdp' });
    expect((await read()).messages).toEqual([]);
    await cli.ok(t('reload'));
    const all = await until(read, (r) => r.messages.length >= 3);
    const texts = all.messages.map((m) => m.text);
    expect(texts.filter((m) => m.startsWith('noise: page loaded'))).toHaveLength(1);
    expect(all.messages.find((m) => m.text === 'noise: a warning')?.level).toBe('warn');
    expect(all.messages.find((m) => m.text === 'noise: an error')?.level).toBe('error');
    const errors = await read('--level', 'error');
    expect(errors.messages.length).toBeGreaterThan(0);
    expect(errors.messages.every((m) => m.level === 'error')).toBe(true);
    expect(errors.messages.map((m) => m.text)).toContain('noise: an error');
  });

  it('clear consumes the buffer; new messages and uncaught errors arrive', async () => {
    await read('--clear');
    expect((await read()).messages).toEqual([]);
    await cli.ok(t('click', '#make-noise'));
    await cli.ok(t('eval', 'setTimeout(() => { throw new Error("kaboom") }, 0); 1'));
    const after = await until(read, (r) => r.messages.some((m) => /kaboom/.test(m.text)));
    expect(after.messages.map((m) => m.text)).toEqual(
      expect.arrayContaining(['noise: clicked', expect.stringMatching(/kaboom/)]),
    );
    expect(after.messages.find((m) => /kaboom/.test(m.text))?.level).toBe('error');
  });

  it('stop drops the buffer; read restarts capture implicitly', async () => {
    expect(await cli.ok(t('console', 'stop'))).toEqual({ capturing: false });
    await cli.ok(t('eval', 'console.log("before restart"); 1'));
    expect((await read()).messages.map((m) => m.text)).not.toContain('before restart');
    await cli.ok(t('eval', 'console.info("after restart"); 1'));
    const restarted = await until(read, (r) => r.messages.length > 0);
    expect(restarted.messages.map((m) => m.text)).toContain('after restart');
    await cli.ok(t('console', 'stop'));
  });
});

describe('network capture', () => {
  const read = (...args: string[]) => cli.ok<{ requests: RequestEntry[] }>(t('requests', ...args));

  it('records requests with status, method, type and timing', async () => {
    expect(await cli.ok(t('network', 'start', '--capture-bodies'))).toMatchObject({
      recording: true,
      driver: 'cdp',
    });
    await cli.ok(t('click', '#make-noise'));
    const api = await until(
      () => read('api/'),
      (r) => r.requests.length >= 2,
    );
    const ok = api.requests.find((r) => r.url.endsWith('/api/data.json'));
    expect(ok).toMatchObject({ method: 'GET', status: 200, type: 'fetch', failed: false });
    expect(ok?.mimeType).toBe('application/json');
    const missing = api.requests.find((r) => r.url.endsWith('/api/missing.json'));
    expect(missing).toMatchObject({ status: 404, failed: true });
  });

  it('filters by failure and resource type', async () => {
    const failed = await read('--failed');
    expect(failed.requests.length).toBeGreaterThan(0);
    expect(failed.requests.every((r) => r.failed)).toBe(true);
    const fetches = await read('--type', 'fetch');
    expect(fetches.requests.every((r) => r.type === 'fetch')).toBe(true);
  });

  it('exports HAR 1.2 with response bodies', async () => {
    const result = await cli.ok<{ path: string; entries: number }>(t('network', 'har', join(out, 's.har')));
    expect(result.entries).toBeGreaterThan(0);
    const har = JSON.parse(await readFile(result.path, 'utf8')) as {
      log: {
        version: string;
        entries: { request: { url: string }; response: { content: { text?: string } } }[];
      };
    };
    expect(har.log.version).toBe('1.2');
    const entry = har.log.entries.find((e) => e.request.url.endsWith('/api/data.json'));
    expect(entry?.response.content.text).toBe('{"ok":true,"items":[1,2,3]}');
  });

  it('network body returns what one request returned', async () => {
    const api = await read('api/data.json');
    const id = api.requests.find((r) => r.url.endsWith('/api/data.json'))?.id as string;
    expect(await cli.ok(t('network', 'body', id))).toMatchObject({
      id,
      status: 200,
      mimeType: 'application/json',
      base64: false,
      text: '{"ok":true,"items":[1,2,3]}',
      truncated: false,
    });
    const missing = await cli.fail(t('network', 'body', 'no-such-id'));
    expect(missing).toMatchObject({ code: 'E_BAD_REQUEST', exitCode: 2 });
  });

  it('block makes matching requests fail; unblock restores them', async () => {
    const fetchData = 'fetch("/api/data.json").then((r) => r.status, () => "blocked")';
    expect(await cli.ok(t('block', '*api/data.json*'))).toEqual({ blocked: ['*api/data.json*'] });
    expect(await value(fetchData)).toBe('blocked');
    expect(await cli.ok(t('unblock'))).toEqual({ blocked: [] });
    expect(await value(fetchData)).toBe(200);
    expect(await cli.ok(t('network', 'stop'))).toEqual({ recording: false });
  });

  it('network body fetches the body on demand when bodies were not captured', async () => {
    await cli.ok(t('network', 'start'));
    // The page reads the body (an unread body never finishes loading, and has none to give yet).
    expect(await value('fetch("/api/data.json?fresh=1").then((r) => r.text()).then((b) => b.length)')).toBe(
      27,
    );
    const api = await until(
      () => read('fresh=1'),
      (r) => typeof r.requests[0]?.durationMs === 'number', // finished loading
    );
    const id = api.requests[0]?.id as string;
    expect(await cli.ok(t('network', 'body', id))).toMatchObject({ text: '{"ok":true,"items":[1,2,3]}' });
    await cli.ok(t('network', 'stop'));
  });
});

describe('cookies and web storage', () => {
  beforeAll(() => goto('/index.html'));

  it('set, get (incl. httpOnly), clear by name and all', async () => {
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
    expect(await cli.ok(t('cookies', 'get', 'session'))).toMatchObject({ cookies: [{ value: 's3cret' }] });
    expect(await cli.ok(t('cookies', 'clear', 'theme'))).toEqual({ removed: 1 });
    expect(await value('document.cookie')).toBe('');
    expect(await cli.ok(t('cookies', 'clear'))).toEqual({ removed: 1 });
    expect((await cli.ok<{ cookies: unknown[] }>(t('cookies'))).cookies).toEqual([]);
  });

  it('URLs outside the controlled tabs need --any-url', async () => {
    const denied = await cli.fail(t('cookies', '--url', 'https://example.invalid/'));
    expect(denied).toMatchObject({ code: 'E_PERMISSION', exitCode: 11 });
    expect(await cli.ok(t('cookies', '--url', 'https://example.invalid/', '--any-url'))).toEqual({
      cookies: [],
    });
  });

  it('localStorage and sessionStorage get/set/clear', async () => {
    const origin = ctx.fixtureOrigin;
    expect(await cli.ok(t('storage', 'set', 'flag', 'on'))).toEqual({ origin, key: 'flag' });
    await cli.ok(t('storage', 'set', 'cart', '{"items":[1]}', '--area', 'session'));
    expect(await value('[localStorage.flag, sessionStorage.cart]')).toEqual(['on', '{"items":[1]}']);
    expect(await cli.ok(t('storage', 'get'))).toEqual({ origin, entries: { flag: 'on' } });
    expect(await cli.ok(t('storage', 'get', 'cart', '--area', 'session'))).toEqual({
      origin,
      key: 'cart',
      value: '{"items":[1]}',
    });
    expect(await cli.ok(t('storage', 'clear', 'flag'))).toEqual({ origin, removed: 1 });
    expect(await cli.ok(t('storage', 'clear', '--area', 'session'))).toEqual({ origin, removed: 1 });
    expect(await value('[localStorage.length, sessionStorage.length]')).toEqual([0, 0]);
  });
});

describe('emulation', () => {
  beforeAll(() => goto('/index.html'));
  afterAll(() => cli.ok(t('emulate', 'reset')));

  it('viewport changes window.innerWidth/innerHeight and devicePixelRatio', async () => {
    const before = await value<number>('innerWidth');
    expect(await cli.ok(t('viewport', '500', '600', '--device-scale-factor', '2'))).toMatchObject({
      width: 500,
      height: 600,
      deviceScaleFactor: 2,
    });
    expect(await value('[innerWidth, innerHeight, devicePixelRatio]')).toEqual([500, 600, 2]);
    await cli.ok(t('emulate', 'reset'));
    expect(await value('innerWidth')).toBe(before);
  });

  it('user agent applies to navigator and to requests', async () => {
    const ua = 'Mozilla/5.0 (X11; Linux x86_64) TabctlE2E/1.0';
    expect(await cli.ok(t('emulate', 'user-agent', ua))).toEqual({ ua });
    expect(await value('navigator.userAgent')).toBe(ua);
    expect(await value('fetch("/headers").then((r) => r.json()).then((h) => h["user-agent"])')).toBe(ua);
  });

  it('media: dark color scheme and print media type', async () => {
    await cli.ok(t('emulate', 'media', '--color-scheme', 'dark'));
    expect(await value('matchMedia("(prefers-color-scheme: dark)").matches')).toBe(true);
    await cli.ok(t('emulate', 'media', '--media', 'print'));
    expect(
      await value('[matchMedia("print").matches, matchMedia("(prefers-color-scheme: dark)").matches]'),
    ).toEqual([true, false]);
  });

  it('device preset, timezone, geolocation and offline', async () => {
    const device = await cli.ok<{ width: number; userAgent: string }>(t('device', 'iPhone 15'));
    expect(await value('[screen.width, navigator.maxTouchPoints > 0, navigator.userAgent]')).toEqual([
      device.width,
      true,
      device.userAgent,
    ]);
    await cli.ok(t('emulate', 'timezone', 'Asia/Tokyo'));
    expect(await value('Intl.DateTimeFormat().resolvedOptions().timeZone')).toBe('Asia/Tokyo');
    expect((await cli.fail(t('emulate', 'timezone', 'Mars/Base'))).code).toBe('E_INVALID_PARAMS');
    await cli.ok(t('emulate', 'geolocation', '48.8584', '2.2945'));
    expect(
      await value(
        'new Promise((ok, ko) => navigator.geolocation.getCurrentPosition((p) => ok([p.coords.latitude, p.coords.longitude]), (e) => ko(new Error(e.message))))',
      ),
    ).toEqual([48.8584, 2.2945]);
    await cli.ok(t('emulate', 'offline'));
    expect(await value('navigator.onLine')).toBe(false);
    expect(await value('fetch("/api/data.json").then(() => "online", () => "offline")')).toBe('offline');
    await cli.ok(t('emulate', 'offline', '--offline', 'false'));
    expect(await value('navigator.onLine')).toBe(true);
  });

  it('reset clears every override', async () => {
    await cli.ok(t('emulate', 'reset'));
    expect(
      await value(
        '[navigator.userAgent.includes("iPhone"), Intl.DateTimeFormat().resolvedOptions().timeZone === "Asia/Tokyo", navigator.onLine]',
      ),
    ).toEqual([false, false, true]);
  });
});

describe('dialogs', () => {
  beforeAll(() => goto('/dialog.html'));

  it('accept policy answers alert, confirm and prompt (with promptText)', async () => {
    expect(await cli.ok(t('dialog', 'policy', 'accept', '--prompt-text', 'Ada'))).toMatchObject({
      action: 'accept',
      promptText: 'Ada',
    });
    await cli.ok(t('click', '#alert'));
    await cli.ok(t('click', '#confirm'));
    await cli.ok(t('click', '#prompt'));
    expect(await value('[window.__alerted, window.__confirmed, window.__prompted]')).toEqual([
      true,
      true,
      'Ada',
    ]);
    const { dialogs } = await cli.ok<{ dialogs: { type: string; message: string; handled: string }[] }>(
      t('dialogs', '--clear'),
    );
    expect(dialogs.map((d) => [d.type, d.message, d.handled])).toEqual([
      ['alert', 'Hello alert', 'accepted'],
      ['confirm', 'Are you sure?', 'accepted'],
      ['prompt', 'Your name?', 'accepted'],
    ]);
    expect((await cli.ok<{ dialogs: unknown[] }>(t('dialogs'))).dialogs).toEqual([]);
  });

  it('dismiss policy cancels confirm and prompt', async () => {
    await cli.ok(t('dialog', 'policy', 'dismiss'));
    await cli.ok(t('click', '#confirm'));
    await cli.ok(t('click', '#prompt'));
    expect(await value('[window.__confirmed, window.__prompted]')).toEqual([false, null]);
    const { dialogs } = await cli.ok<{ dialogs: { handled: string }[] }>(t('dialogs'));
    expect(dialogs.map((d) => d.handled)).toEqual(['dismissed', 'dismissed']);
    await cli.ok(t('dialog', 'policy', 'none'));
  });

  it('without a policy an open dialog fails page commands with E_DIALOG_OPEN until dialog accept', async () => {
    await cli.ok(t('dialogs', '--clear'));
    const clicked = await cli.fail(t('click', '#confirm'));
    expect(clicked).toMatchObject({ code: 'E_DIALOG_OPEN', exitCode: 13 });
    expect(clicked.message).toMatch(/confirm\(\) dialog is open.*Are you sure\?/);
    expect(clicked.hint).toMatch(/tabctl dialog accept/);
    expect(await cli.ok(t('dialogs'))).toMatchObject({
      pending: { type: 'confirm', message: 'Are you sure?' },
    });
    expect(await cli.fail(t('eval', '1'))).toMatchObject({ code: 'E_DIALOG_OPEN' });
    expect(await cli.fail(t('map'))).toMatchObject({ code: 'E_DIALOG_OPEN' });
    expect(await cli.ok(t('dialog', 'accept'))).toEqual({
      handled: 'accepted',
      type: 'confirm',
      message: 'Are you sure?',
    });
    expect(await value('window.__confirmed')).toBe(true);

    expect(await cli.fail(t('click', '#prompt'))).toMatchObject({ code: 'E_DIALOG_OPEN' });
    await cli.ok(t('dialog', 'accept', '--prompt-text', 'Bob'));
    expect(await value('window.__prompted')).toBe('Bob');
    expect(await cli.fail(t('click', '#confirm'))).toMatchObject({ code: 'E_DIALOG_OPEN' });
    await cli.ok(t('dialog', 'dismiss'));
    expect(await value('window.__confirmed')).toBe(false);

    const { dialogs, pending } = await cli.ok<{ dialogs: { handled: string }[]; pending: unknown }>(
      t('dialogs'),
    );
    expect(pending).toBeNull();
    expect(dialogs.map((d) => d.handled)).toEqual(['accepted', 'accepted', 'dismissed']);
    expect(await cli.fail(t('dialog', 'dismiss'))).toMatchObject({ code: 'E_BAD_REQUEST' });
  });
});

describe('downloads', () => {
  interface Download {
    id: number;
    url: string;
    filename: string;
    state: string;
  }

  it('download url --wait saves the file in the browser download directory', async () => {
    const name = `tabctl-e2e-${process.pid}.txt`;
    const result = await cli.ok<{ id: number; state: string; filename: string; bytes: number }>([
      'download',
      url('/files/report.txt'),
      name,
      '--wait',
    ]);
    expect(result).toMatchObject({ state: 'complete', filename: join(ctx.downloadDir, name) });
    expect(await readFile(result.filename, 'utf8')).toBe('tabctl e2e report\n');
  });

  it('downloads started by clicking a link in a controlled tab are listed', async () => {
    await goto('/download.html');
    await cli.ok(t('click', '#dl'));
    const list = await until(
      () => cli.ok<{ downloads: Download[] }>(['downloads']),
      (r) =>
        r.downloads.filter((d) => d.url.endsWith('/files/report.txt') && d.state === 'complete').length >= 2,
    );
    const clicked = list.downloads.find(
      (d) => d.url.endsWith('/files/report.txt') && d.filename.endsWith('tabctl-e2e-report.txt'),
    );
    expect(clicked).toMatchObject({ state: 'complete' });
    expect(clicked?.filename.startsWith(ctx.downloadDir)).toBe(true);
  });

  it('download wait returns the file a click downloads', async () => {
    await goto('/download.html');
    const since = new Date().toISOString();
    await cli.ok(t('click', '#dl'));
    const done = await cli.ok<Download>(['download', 'wait', '--since', since]);
    expect(done).toMatchObject({ state: 'complete', url: expect.stringMatching(/\/files\/report\.txt$/) });
    expect(done.filename.startsWith(ctx.downloadDir)).toBe(true);
    expect(await readFile(done.filename, 'utf8')).toBe('tabctl e2e report\n');
    // It was handed out: the next wait has nothing to return.
    const none = await cli.fail(['download', 'wait', '--since', since, '--timeout-ms', '300']);
    expect(none).toMatchObject({ code: 'E_TIMEOUT', exitCode: 7 });
  });
});
