import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXIT_CODES, TabctlError, toToolDefinitions } from '@tabctl/protocol';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { FakeExtension, type MemoryIo, startEnv, type TestEnv, until } from './helpers.js';

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const TAB = {
  id: 12,
  title: 'Example',
  url: 'https://example.com/',
  active: true,
  status: 'complete',
  groupId: 3,
  windowId: 1,
  pinned: false,
  muted: false,
  current: true,
};

describe('CLI against a real daemon and a fake extension (in-process)', () => {
  let env: TestEnv;
  let ext: FakeExtension;
  let work: string;

  beforeAll(async () => {
    env = await startEnv();
    ext = await FakeExtension.connect(env.daemon.url, env.daemon.token);
    work = await mkdtemp(join(tmpdir(), 'tabctl-cli-work-'));
  });

  afterAll(async () => {
    await ext.close();
    await env.cleanup();
  });

  afterEach(() => {
    ext.handler = () => ({ ok: true });
    ext.requests.length = 0;
  });

  it('prints a JSON envelope when stdout is not a TTY', async () => {
    ext.handler = () => ({ tabs: [TAB] });
    const { code, io } = await env.run(['tab', 'list']);
    expect(code).toBe(0);
    expect(io.json()).toEqual({ ok: true, result: { tabs: [TAB] } });
    expect(ext.requests[0]?.method).toBe('tab.list');
  });

  it('prints tables for lists on a TTY', async () => {
    ext.handler = () => ({ tabs: [TAB] });
    const { code, io } = await env.run(['tabs'], { tty: true });
    expect(code).toBe(0);
    expect(io.stdout).toMatch(/TAB\s+GROUP\s+STATUS\s+TITLE\s+URL/);
    expect(io.stdout).toContain('https://example.com/');
  });

  it('sends coerced params and the --browser target', async () => {
    ext.handler = () => ({ ok: true, locator: 'e3', driver: 'cdp' });
    const { code } = await env.run(['click', 'e3', '-t', '12', '--click-count', '2', '-b', 'work']);
    expect(code).toBe(0);
    expect(ext.requests[0]?.params).toMatchObject({ locator: 'e3', tab: 12, clickCount: 2 });
  });

  it('sends the named agent group from --group or TABCTL_GROUP, and rejects bad names', async () => {
    ext.handler = () => ({ ok: true });
    expect((await env.run(['tab', 'info', '--group', 'shop'])).code).toBe(0);
    expect(ext.requests[0]).toMatchObject({ method: 'tab.info', group: 'shop' });
    expect((await env.run(['tab', 'info'], { env: { TABCTL_GROUP: 'zap' } })).code).toBe(0);
    expect(ext.requests[1]).toMatchObject({ group: 'zap' });
    expect((await env.run(['tab', 'info'])).code).toBe(0);
    expect(ext.requests[2]).not.toHaveProperty('group');
    const bad = await env.run(['tab', 'info', '--group', 'x'.repeat(41)]);
    expect(bad.code).toBe(2);
    expect(bad.io.json()).toMatchObject({ ok: false, error: { code: 'E_INVALID_PARAMS' } });
  });

  it('prints raw text with --raw', async () => {
    ext.handler = () => ({ text: 'Hello world', length: 11, truncated: false });
    const { io } = await env.run(['text', '--raw']);
    expect(io.stdout).toBe('Hello world\n');
  });

  it('prints page.map text verbatim on a TTY', async () => {
    ext.handler = () => ({
      url: 'u',
      title: 't',
      count: 1,
      truncated: false,
      text: '# t — u\n[e1] link "More"',
    });
    const { io } = await env.run(['map'], { tty: true });
    expect(io.stdout).toBe('# t — u\n[e1] link "More"\n');
  });

  it('maps extension errors to exit codes and keeps hints', async () => {
    ext.handler = () => {
      throw new TabctlError('E_REF_NOT_FOUND', 'No element e9');
    };
    const json = await env.run(['click', 'e9']);
    expect(json.code).toBe(EXIT_CODES.E_REF_NOT_FOUND);
    expect(json.io.json().error).toMatchObject({
      code: 'E_REF_NOT_FOUND',
      hint: expect.stringContaining('tabctl map'),
    });
    const human = await env.run(['click', 'e9'], { tty: true });
    expect(human.io.stdout).toBe('');
    expect(human.io.stderr).toContain('error: No element e9 [E_REF_NOT_FOUND]');
    expect(human.io.stderr).toContain('hint: ');
  });

  it('fails validation locally before contacting the daemon', async () => {
    const { code, io } = await env.run(['fill', 'e1']);
    expect(code).toBe(2);
    expect(io.json().error?.code).toBe('E_INVALID_PARAMS');
    expect(ext.requests).toHaveLength(0);
  });

  it('writes screenshots to files and prints the path', async () => {
    ext.handler = () => ({ data: PNG_1PX, format: 'png', width: 1, height: 1, driver: 'cdp' });
    const target = join(work, 'shots', 'a.png');
    const { code, io } = await env.run(['screenshot', target, '--full-page']);
    expect(code).toBe(0);
    expect(io.json().result).toMatchObject({ path: target, format: 'png', width: 1, height: 1 });
    expect(readFileSync(target).subarray(1, 4).toString()).toBe('PNG');
    expect(ext.requests[0]?.params).toMatchObject({ fullPage: true });
  });

  it('defaults the screenshot path to ./screenshot-<ts>.<ext> and supports --base64', async () => {
    ext.handler = () => ({ data: PNG_1PX, format: 'jpeg', width: 1, height: 1, driver: 'cdp' });
    const { io } = await env.run(['shot', '--format', 'jpeg'], { cwd: work });
    const path = (io.json().result as { path: string }).path;
    expect(path.startsWith(join(work, 'screenshot-'))).toBe(true);
    expect(path.endsWith('.jpg')).toBe(true);
    expect(existsSync(path)).toBe(true);
    const raw = await env.run(['screenshot', '--base64', '--raw']);
    expect(raw.io.stdout).toBe(`${PNG_1PX}\n`);
  });

  it('writes PDFs and HAR files', async () => {
    ext.handler = (req) =>
      req.method === 'capture.pdf'
        ? { data: Buffer.from('%PDF-1.4').toString('base64'), bytes: 8 }
        : { har: { log: { entries: [] } }, entries: 0 };
    const pdf = await env.run(['pdf', join(work, 'p.pdf')]);
    expect(readFileSync(join(work, 'p.pdf'), 'utf8')).toBe('%PDF-1.4');
    expect(pdf.io.json().result).toEqual({ path: join(work, 'p.pdf'), bytes: 8 });
    const har = await env.run(['network', 'har', join(work, 'n.har')]);
    expect(JSON.parse(readFileSync(join(work, 'n.har'), 'utf8'))).toEqual({ log: { entries: [] } });
    expect(har.io.json().result).toEqual({ path: join(work, 'n.har'), entries: 0 });
  });

  it('reads js.run code from --file and from stdin', async () => {
    ext.handler = (req) => ({ value: (req.params as { code: string }).code, type: 'string', driver: 'cdp' });
    await writeFile(join(work, 'x.js'), 'return 1 + 1;');
    const file = await env.run(['js', 'run', '--file', join(work, 'x.js'), '--raw']);
    expect(file.io.stdout).toBe('return 1 + 1;\n');
    const stdin = await env.run(['js', 'run', '--file', '-', '--raw'], { stdin: 'return 2;' });
    expect(stdin.io.stdout).toBe('return 2;\n');
    const both = await env.run(['js', 'run', 'x', '--file', join(work, 'x.js')]);
    expect(both.code).toBe(2);
  });

  it('runs batch steps from -e command lines with per-step post-processing', async () => {
    ext.handler = (req) =>
      req.method === 'capture.screenshot'
        ? { data: PNG_1PX, format: 'png', width: 1, height: 1 }
        : { url: 'https://x.com/', title: 'X' };
    const shot = join(work, 'batch.png');
    const { code, io } = await env.run(['batch', '-e', 'goto x.com', '-e', `screenshot ${shot}`]);
    expect(code).toBe(0);
    const result = io.json().result as {
      results: { method: string; ok: boolean; result: unknown }[];
      completed: number;
    };
    expect(result.completed).toBe(2);
    expect(result.results[1]?.result).toMatchObject({ path: shot });
    expect(existsSync(shot)).toBe(true);
    expect(ext.requests.map((r) => r.method)).toEqual(['tab.navigate', 'capture.screenshot']);
    expect(ext.requests[0]?.params).toMatchObject({ url: 'x.com' });
  });

  it('runs batch steps from stdin (JSON array, NDJSON and command lines)', async () => {
    ext.handler = () => ({ ok: true });
    const json = await env.run(['batch'], {
      stdin: '[{"method":"tab_reload"},{"method":"el.click","params":{"locator":"e1","tab":"3"}}]',
    });
    expect(json.code).toBe(0);
    expect(ext.requests.map((r) => r.method)).toEqual(['tab.reload', 'el.click']);
    expect(ext.requests[1]?.params).toMatchObject({ tab: 3 });
    ext.requests.length = 0;
    const lines = await env.run(['batch'], {
      stdin: '# comment\nreload\n\n{"method":"tab.back"}\nclick e2\n',
    });
    expect(lines.code).toBe(0);
    expect(ext.requests.map((r) => r.method)).toEqual(['tab.reload', 'tab.back', 'el.click']);
  });

  it('decodes JSON-string step params, as a Gemini tool call sends them', async () => {
    ext.handler = () => ({ ok: true });
    const args = { steps: [{ method: 'el_click', params: '{"locator":"e1","tab":"3"}' }] };
    const run = await env.run(['batch', '--params', JSON.stringify(args)]);
    expect(run.code).toBe(0);
    expect(ext.requests[0]).toMatchObject({ method: 'el.click', params: { locator: 'e1', tab: 3 } });
    const bad = await env.run(['batch', '--params', '{"steps":[{"method":"tab.reload","params":"[1]"}]}']);
    expect(bad.code).toBe(2);
    expect(bad.io.json().error?.message).toBe('steps[0].params must be an object');
  });

  it('reads a {steps, stopOnError} document from stdin whatever its key order', async () => {
    ext.handler = (req) => {
      if (req.method === 'tab.reload') throw new TabctlError('E_TIMEOUT', 'slow');
      return { ok: true };
    };
    const doc = { stopOnError: false, steps: [{ method: 'tab.reload' }, { method: 'tab.back' }] };
    const run = await env.run(['batch'], { stdin: JSON.stringify(doc, null, 2) });
    expect(run.code).toBe(EXIT_CODES.E_TIMEOUT);
    expect(ext.requests.map((r) => r.method)).toEqual(['tab.reload', 'tab.back']);
    expect(run.io.json().result).toMatchObject({ completed: 2, failed: 1 });
    expect((await env.run(['batch'], { stdin: '[{"method":' })).io.json().error?.message).toMatch(
      /not valid JSON/,
    );
  });

  it('exits with the first failed step code and stops on error', async () => {
    ext.handler = (req) => {
      if (req.method === 'el.click') throw new TabctlError('E_ELEMENT_NOT_FOUND', 'nope');
      return { ok: true };
    };
    const { code, io } = await env.run(['batch', '-e', 'click e1', '-e', 'reload'], { tty: true });
    expect(code).toBe(EXIT_CODES.E_ELEMENT_NOT_FOUND);
    expect(io.stdout).toContain('✗ 1 el.click  E_ELEMENT_NOT_FOUND: nope');
    expect(io.stdout).toContain('1 step(s) run, 1 failed');
  });

  it('rejects invalid batch steps early', async () => {
    expect((await env.run(['batch', '-e', 'events -f'])).code).toBe(2);
    expect((await env.run(['batch', '-e', 'doctor'])).code).toBe(2);
    expect((await env.run(['batch', '-e', 'click e1 -b x'])).code).toBe(2);
    // A per-step --timeout used to be dropped silently.
    const timeout = await env.run(['batch', '-e', 'wait text foo --timeout 45s']);
    expect(timeout.code).toBe(2);
    expect(timeout.io.json().error?.message).toMatch(/--timeout applies to the whole batch/);
    expect((await env.run(['batch'])).io.json().error?.message).toBe('batch needs steps');
  });

  it('streams events as NDJSON: the first match, or all of them with -f until interrupted', async () => {
    const first = env.run(['events', 'tab.']);
    // The subscription is asynchronous: keep emitting until the command has seen an event.
    const timer = setInterval(() => {
      ext.emit('console.message', { text: 'ignored' });
      ext.emit('tab.created', { tabId: 1 });
    }, 20);
    const one = await first.finally(() => clearInterval(timer));
    expect(one.code).toBe(0);
    expect(
      one.io.stdout
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l)),
    ).toEqual([{ event: 'tab.created', instanceId: 'inst-0001', data: { tabId: 1 } }]);

    let io: MemoryIo | undefined;
    const lines = () => (io?.stdout ?? '').split('\n').filter(Boolean);
    const follow = env.run(['events', '-f'], { onIo: (i) => (io = i) });
    await until(() => {
      ext.emit('tab.updated', { tabId: 1 });
      return lines().length > 0;
    });
    ext.emit('tab.removed', { tabId: 1 });
    await until(() => lines().some((l) => l.includes('tab.removed')));
    io?.interrupt();
    const done = await follow;
    expect(done.code).toBe(0);
    const events = lines().map((l) => (JSON.parse(l) as { event: string }).event);
    expect(events[0]).toBe('tab.updated');
    expect(events.at(-1)).toBe('tab.removed');
  });

  it('times out waiting for an event with --timeout', async () => {
    const { code, io } = await env.run(['events', 'download.changed', '--timeout', '100']);
    expect(code).toBe(EXIT_CODES.E_TIMEOUT);
    expect(io.json().error?.code).toBe('E_TIMEOUT');
  });

  it('answers schema and tools locally', async () => {
    const tools = await env.run(['tools', '--format', 'openai', 'tab.']);
    expect(tools.io.json().result).toEqual(toToolDefinitions('openai', { methods: ['tab.'] }));
    const schema = await env.run(['schema', 'el.click']);
    expect((schema.io.json().result as { method: string }).method).toBe('el.click');
    const bad = await env.run(['schema', 'el.clik']);
    expect(bad.io.json().error).toMatchObject({ code: 'E_UNKNOWN_METHOD', hint: 'Did you mean "el.click"?' });
  });

  it('reports daemon status and browsers', async () => {
    const status = await env.run(['status'], { tty: true });
    expect(status.io.stdout).toContain('tabctld 0.1.1');
    expect(status.io.stdout).toContain('inst-0001');
    const browsers = await env.run(['browsers']);
    expect((browsers.io.json().result as { instances: unknown[] }).instances).toHaveLength(1);
  });

  it('prints help for commands, namespaces and the root', async () => {
    const cmd = await env.run(['tab', 'open', '--help']);
    expect(cmd.io.stdout).toContain('Usage: tabctl tab open [url] [flags]');
    const ns = await env.run(['tab']);
    expect(ns.io.stdout).toContain('Tabs commands:');
    const root = await env.run(['help']);
    expect(root.io.stdout).toContain('Quick start:');
    const json = await env.run(['help', 'tab', 'open', '--json']);
    expect((json.io.json().result as { help: string }).help).toContain('tabctl tab open');
    expect((await env.run(['help', 'nope'])).code).toBe(2);
  });

  it('prints the version', async () => {
    const { io } = await env.run(['--version']);
    expect(io.stdout).toBe('0.1.1\n');
  });

  it('gets and sets config keys', async () => {
    const set = await env.run(['config', 'set', 'logLevel', 'debug']);
    expect(set.code).toBe(0);
    expect(JSON.parse(readFileSync(join(env.dir, 'config.json'), 'utf8'))).toMatchObject({
      logLevel: 'debug',
    });
    const get = await env.run(['config', 'get', 'logLevel', '--raw']);
    expect(get.io.stdout).toContain('debug');
    const all = await env.run(['config', 'get'], { tty: true });
    expect(all.io.stdout).toContain('port = 47321  (default)');
    expect((await env.run(['config', 'set', 'port', 'abc'])).code).toBe(2);
    const typo = await env.run(['config', 'set', 'prot', '1']);
    expect(typo.io.json().error?.hint).toContain('port');
    const unset = await env.run(['config', 'unset', 'logLevel']);
    expect(unset.io.json().result).toMatchObject({ removed: true });
  });

  it('prints completion scripts as plain text even when piped', async () => {
    const { io } = await env.run(['completion', 'bash']);
    expect(io.stdout.startsWith('# tabctl bash completion')).toBe(true);
    expect((await env.run(['completion', 'tcsh'])).code).toBe(2);
  });

  it('reads the daemon log', async () => {
    const { code, io } = await env.run(['daemon', 'logs', '-n', '5'], { tty: true });
    expect(code).toBe(0);
    expect(io.stdout.split('\n').filter(Boolean).length).toBeLessThanOrEqual(5);
    expect(io.stdout).toMatch(/INFO|DEBUG/);
    const json = await env.run(['daemon', 'logs', '-n', '2', '--json']);
    expect((json.io.json().result as { lines: unknown[] }).lines).toHaveLength(2);
  });

  it('runs doctor checks', async () => {
    ext.handler = (req) =>
      req.method === 'group.list'
        ? { groups: [{ groupId: 1, native: true, tabs: [TAB, TAB] }] }
        : { ok: true };
    const { io } = await env.run(['doctor', '--json']);
    const result = io.json().result as { checks: { name: string; status: string; detail: string }[] };
    const byName = Object.fromEntries(result.checks.map((c) => [c.name, c.status]));
    expect(byName).toMatchObject({ node: 'ok', token: 'ok', daemon: 'ok', browsers: 'ok' });
    // Every connected instance gets one round trip.
    const probe = result.checks.find((c) => c.name.startsWith('browser '));
    expect(probe).toMatchObject({ status: 'ok', detail: 'answers; 1 agent group(s), 2 tab(s)' });
    expect(ext.requests.map((r) => r.method)).toEqual(['group.list']);
  });

  it('doctor warns about a paused or unresponsive browser', async () => {
    ext.handler = () => {
      throw new TabctlError('E_PERMISSION', 'Agent control is paused in the tabctl extension.');
    };
    const paused = await env.run(['doctor', '--json']);
    expect(paused.code).toBe(0);
    const checks = (paused.io.json().result as { checks: { name: string; status: string; fix?: string }[] })
      .checks;
    expect(checks.find((c) => c.name.startsWith('browser '))).toMatchObject({
      status: 'warn',
      fix: expect.stringContaining('Resume agent control'),
    });

    ext.handler = () => {
      throw new TabctlError('E_INTERNAL', 'background crashed');
    };
    const broken = await env.run(['doctor', '--json']);
    const check = (
      broken.io.json().result as { checks: { name: string; status: string; detail: string }[] }
    ).checks.find((c) => c.name.startsWith('browser '));
    expect(check).toMatchObject({ status: 'warn', detail: 'does not answer: background crashed' });
  });
});

describe('CLI without a browser or daemon', () => {
  let env: TestEnv;

  beforeAll(async () => {
    env = await startEnv();
  });

  afterAll(async () => {
    await env.cleanup();
  });

  it('explains how to connect a browser on E_NO_BROWSER', async () => {
    const { code, io } = await env.run(['tab', 'list'], { tty: true });
    expect(code).toBe(EXIT_CODES.E_NO_BROWSER);
    expect(io.stderr).toContain('tabctl launch --headless');
    expect(io.stderr).toContain('tabctl extension path');
  });

  it('reports an unreachable daemon with --no-autostart', async () => {
    const io = await env.run(['status', '--no-autostart', '--daemon-url', 'ws://127.0.0.1:1']);
    expect(io.code).toBe(EXIT_CODES.E_DAEMON_UNAVAILABLE);
    expect(io.io.json().error?.hint).toContain('tabctl daemon start');
  });

  it('does not start a daemon just to stop it', async () => {
    const { code, io } = await env.run(['daemon', 'stop', '--daemon-url', 'ws://127.0.0.1:1']);
    expect(code).toBe(0);
    expect(io.json().result).toEqual({ stopping: false, running: false });
  });

  it('fails doctor when no browser is connected', async () => {
    const { code, io } = await env.run(['doctor']);
    expect(code).toBe(1);
    const checks = (io.json().result as { checks: { name: string; status: string }[] }).checks;
    expect(checks.find((c) => c.name === 'browsers')?.status).toBe('fail');
  });
});
