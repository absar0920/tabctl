import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { InstanceInfo } from '@tabctl/protocol';
import { describe, expect, inject, it } from 'vitest';
import { Cli } from './harness/cli.js';
import { cliFor, fixtureUrl } from './harness/context.js';
import { closeGroup } from './harness/fixtures.js';

const ctx = inject('e2e');
const cli = cliFor(ctx);

/** A loopback port nobody listens on. */
async function unusedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  await new Promise((r) => server.close(r));
  return port;
}

describe('daemon', () => {
  it('status reports the daemon and the connected instance', async () => {
    const status = await cli.ok<{
      version: string;
      protocol: number;
      pid: number;
      port: number;
      host: string;
      uptimeMs: number;
      instances: InstanceInfo[];
    }>(['status']);
    expect(status).toMatchObject({
      pid: ctx.daemonPid,
      port: ctx.daemonPort,
      host: '127.0.0.1',
      protocol: 1,
    });
    expect(status.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(status.uptimeMs).toBeGreaterThan(0);
    expect(status.instances.map((i) => i.instanceId)).toContain(ctx.instance.instanceId);
  });

  it('--version answers without the daemon', async () => {
    const status = await cli.ok<{ version: string }>(['status']);
    expect(await cli.ok(['--version'])).toEqual({ version: status.version });
  });

  it('browsers lists the extension instance with its label and capabilities', async () => {
    const { instances } = await cli.ok<{ instances: (InstanceInfo & { default: boolean })[] }>(['browsers']);
    const main = instances.find((i) => i.instanceId === ctx.instance.instanceId);
    expect(main).toMatchObject({
      label: ctx.label,
      browser: { engine: 'chromium', version: expect.stringMatching(/^\d+\./) },
      extensionVersion: expect.any(String),
    });
    expect(main?.capabilities).toEqual(expect.arrayContaining(['debugger', 'tabGroups', 'scripting']));
  });

  it('doctor passes every check with a connected browser', async () => {
    const run = await cli.run(['doctor']);
    expect(run.exitCode, run.stdout).toBe(0);
    const result = (run.envelope as { result: { ok: boolean; checks: { name: string; status: string }[] } })
      .result;
    expect(result.ok).toBe(true);
    expect(result.checks.filter((c) => c.status === 'fail')).toEqual([]);
    expect(result.checks.find((c) => c.name === 'daemon')?.status).toBe('ok');
    expect(result.checks.find((c) => c.name === 'browsers')).toMatchObject({ status: 'ok' });
  });

  it('daemon logs reads the JSON-lines log', async () => {
    // The daemon is shared by every e2e file and logs at debug level. Vitest orders files by its
    // cache of earlier runs, so in a fresh clone other files may run first and push an early line
    // such as "browser instance connected" out of any fixed tail. Make a request this test can
    // recognise and look for it at the end of the log instead.
    const marker = `logs-probe-${process.pid}-${Date.now()}`;
    expect((await cli.run(['tabs', '--browser', marker])).exitCode).not.toBe(0);
    type Line = { level: string; msg: string; target?: string };
    let logs: { path: string; lines: Line[] } | undefined;
    for (let attempt = 0; attempt < 20; attempt++) {
      logs = await cli.ok<{ path: string; lines: Line[] }>(['daemon', 'logs', '-n', '500']);
      if (logs.lines.some((l) => l.msg === 'request' && l.target === marker)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(logs?.path).toBe(ctx.daemonLog);
    expect(logs?.lines.every((l) => typeof l.level === 'string' && typeof l.msg === 'string')).toBe(true);
    expect(logs?.lines.some((l) => l.msg === 'request' && l.target === marker)).toBe(true);
  });

  it('wait.time runs in the daemon', async () => {
    const run = await cli.run(['wait', 'time', '250']);
    expect(run.envelope).toEqual({ ok: true, result: { waitedMs: 250 } });
    expect(run.durationMs).toBeGreaterThanOrEqual(250);
  });

  it('streams events to subscribers', async () => {
    let groupId: number | undefined;
    const events = cli.run(['events', 'tab.created', '--timeout', '15s'], { noJson: true });
    let settled = false;
    void events.finally(() => {
      settled = true;
    });
    try {
      // The subscription is asynchronous: keep triggering until the first event arrives.
      for (let i = 0; i < 10 && !settled; i++) {
        await new Promise((r) => setTimeout(r, 400));
        const created = await cli.ok<{ groupId: number; tabId: number }>([
          'group',
          'create',
          'E2E Events',
          '--url',
          fixtureUrl(ctx, '/page-a.html'),
        ]);
        await closeGroup(cli, groupId);
        groupId = created.groupId;
      }
      const run = await events;
      expect(run.exitCode).toBe(0);
      const event = JSON.parse(run.stdout.trim().split('\n')[0] as string);
      expect(event).toMatchObject({
        event: 'tab.created',
        instanceId: ctx.instance.instanceId,
        data: { id: expect.any(Number) },
      });
    } finally {
      await closeGroup(cli, groupId);
    }
  });
});

describe('errors and auth', () => {
  it('unknown commands fail with a did-you-mean hint (exit 2)', async () => {
    const error = await cli.fail(['tabz']);
    expect(error).toMatchObject({ code: 'E_UNKNOWN_METHOD', exitCode: 2 });
    expect(error.hint).toContain('tab');
    expect(await cli.fail(['tab', 'open', '--bogus-flag', 'x'])).toMatchObject({
      code: 'E_INVALID_PARAMS',
      exitCode: 2,
    });
  });

  it('a wrong token is refused (exit 3)', async () => {
    expect(await cli.fail(['status', '--token', 'not-the-token'])).toMatchObject({
      code: 'E_UNAUTHORIZED',
      exitCode: 3,
    });
  });

  it('--no-autostart reports an unavailable daemon (exit 12)', async () => {
    const port = await unusedPort();
    const lonely = new Cli({
      TABCTL_CONFIG_DIR: `${ctx.root}/no-daemon`,
      TABCTL_URL: `ws://127.0.0.1:${port}`,
    });
    expect(await lonely.fail(['status', '--no-autostart'])).toMatchObject({
      code: 'E_DAEMON_UNAVAILABLE',
      exitCode: 12,
    });
  });
});

describe('stale daemon.pid', () => {
  it('a pid file naming a reused pid does not block autostart; daemon stop clears a stale file', async () => {
    const sleeper = spawn('sleep', ['60'], { stdio: 'ignore' });
    let daemonPid: number | undefined;
    try {
      // pid 1 (another user's process) and a live process of ours that is not tabctld.
      for (const [i, stalePid] of [1, sleeper.pid as number].entries()) {
        const dir = `${ctx.root}/stale-pid-${i}`;
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const port = await unusedPort();
        await writeFile(`${dir}/config.json`, JSON.stringify({ port }));
        await writeFile(`${dir}/daemon.pid`, JSON.stringify({ pid: stalePid, port: await unusedPort() }));
        const isolated = new Cli({ TABCTL_CONFIG_DIR: dir });
        const status = await isolated.ok<{ pid: number; port: number }>(['status']);
        daemonPid = status.pid;
        expect(status.port).toBe(port);
        expect(status.pid).not.toBe(stalePid);
        expect(JSON.parse(await readFile(`${dir}/daemon.pid`, 'utf8'))).toMatchObject({
          pid: status.pid,
          port,
        });
        expect(await isolated.ok(['daemon', 'stop'])).toMatchObject({ stopping: true, pid: status.pid });
        daemonPid = undefined;

        // A stale file left behind is removed by `daemon stop` instead of misleading discovery.
        await writeFile(`${dir}/daemon.pid`, JSON.stringify({ pid: stalePid, port }));
        expect(await isolated.ok(['daemon', 'stop', '--no-autostart'])).toMatchObject({
          stopping: false,
          running: false,
          removedStalePidFile: `${dir}/daemon.pid`,
        });
      }
    } finally {
      sleeper.kill();
      if (daemonPid !== undefined) process.kill(daemonPid, 'SIGTERM');
    }
  });
});

describe('schema and tools (agent discovery)', () => {
  it('schema lists every command, or one', async () => {
    const all = await cli.ok<{ commands: { method: string; params: unknown }[] }>(['schema']);
    expect(all.commands.length).toBeGreaterThanOrEqual(100);
    const methods = all.commands.map((c) => c.method);
    for (const m of ['tab.open', 'page.map', 'js.eval', 'script.exec', 'batch', 'group.adopt'])
      expect(methods).toContain(m);
    const one = await cli.ok<{ method: string; params: { required: string[] } }>(['schema', 'el.click']);
    expect(one.method).toBe('el.click');
    expect(one.params.required).toContain('locator');
    expect(await cli.fail(['schema', 'nope.nope'])).toMatchObject({ code: 'E_UNKNOWN_METHOD' });
  });

  it('exports tool definitions in every provider format', async () => {
    const openai = await cli.ok<{ type: string; function: { name: string; parameters: { type: string } } }[]>(
      ['tools', '--format', 'openai'],
    );
    expect(openai.length).toBeGreaterThan(80);
    expect(openai.find((t) => t.function.name === 'tab_open')).toMatchObject({
      type: 'function',
      function: { parameters: { type: 'object' } },
    });
    const anthropic = await cli.ok<{ name: string; input_schema: object }[]>([
      'tools',
      '--format',
      'anthropic',
      'tab.open',
    ]);
    expect(anthropic).toEqual([
      expect.objectContaining({ name: 'tab_open', input_schema: expect.any(Object) }),
    ]);
    const gemini = await cli.ok<{ functionDeclarations: { name: string }[] }[]>([
      'tools',
      '--format',
      'gemini',
      'tab.',
    ]);
    const names = gemini[0]?.functionDeclarations.map((d) => d.name) ?? [];
    expect(names.length).toBeGreaterThan(5);
    expect(names.every((n) => n.startsWith('tab_'))).toBe(true);
    const mcp = await cli.ok<{ name: string; inputSchema: object }[]>([
      'tools',
      '--format',
      'mcp',
      'page.map',
    ]);
    expect(mcp).toEqual([expect.objectContaining({ name: 'page_map', inputSchema: expect.any(Object) })]);
    // Tool names round-trip: an agent can run a tool call by its name.
    expect(await cli.ok(['wait_time', '--params', '{"ms": 10}'])).toEqual({ waitedMs: 10 });
  });
});
