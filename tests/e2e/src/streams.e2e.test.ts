import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { cliFor, fixtureUrl } from './harness/context.js';
import { type CreatedGroup, closeGroup, createGroup } from './harness/fixtures.js';
import { imageInfo } from './harness/images.js';
import { CLI_BIN } from './harness/paths.js';

const ctx = inject('e2e');
const cli = cliFor(ctx);
const url = (path: string) => fixtureUrl(ctx, path);

interface EventLine {
  event: string;
  instanceId?: string;
  data: { tabId?: number; url?: string; status?: string; title?: string };
}

let group: CreatedGroup;
let tab: string;
beforeAll(async () => {
  group = await createGroup(cli, 'E2E Streams', url('/page-a.html'));
  tab = String(group.tabId);
});
afterAll(() => closeGroup(cli, group?.groupId));

/**
 * Runs the CLI with stdout piped to a reader that goes away after the first chunk (like `| head -c 1`).
 * Resolves with the exit code and stderr once the CLI exited.
 */
function runIntoClosedPipe(
  args: readonly string[],
): Promise<{ code: number | null; signal: NodeJS.Signals | null; stderr: string }> {
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('TABCTL_')),
  );
  env.TABCTL_CONFIG_DIR = ctx.configDir;
  const child = spawn(process.execPath, [CLI_BIN, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  child.stdout.once('data', () => {
    child.stdout.destroy(); // the reader is gone: further writes fail with EPIPE
  });
  return new Promise((resolve) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stderr });
    });
  });
}

describe('stdout closed early (| head)', () => {
  it('large outputs end quietly with exit 0 instead of an EPIPE stack trace', async () => {
    for (const args of [
      ['schema', '--json'],
      ['tools', '--format', 'openai'],
    ]) {
      const run = await runIntoClosedPipe(args);
      expect(run, args.join(' ')).toEqual({ code: 0, signal: null, stderr: '' });
    }
  });

  it('events -f stops at its next write and exits cleanly', async () => {
    let exited = false;
    const pending = runIntoClosedPipe(['events', 'tab.navigated', '-f']).finally(() => {
      exited = true;
    });
    // Subscribing is asynchronous, and the stream must write again after its reader went away:
    // keep navigating until it exited.
    for (let i = 0; i < 30 && !exited; i++) {
      await new Promise((r) => setTimeout(r, 300));
      await cli.ok(['goto', url(i % 2 ? '/page-a.html' : '/page-b.html'), '--tab', tab]);
    }
    const run = await pending;
    expect(run).toEqual({ code: 0, signal: null, stderr: '' });
  });
});

describe('events', () => {
  it('events -f streams tab.updated / tab.navigated as NDJSON until stopped', async () => {
    const stream = cli.stream(['events', 'tab.updated', 'tab.navigated', '-f']);
    try {
      // Subscription is asynchronous: keep navigating until the stream sees our tab change.
      const target = url('/page-b.html');
      const seen = (async () => {
        const navigated = await stream.waitFor<EventLine>(
          (e) => e.event === 'tab.navigated' && e.data.tabId === group.tabId && e.data.url === target,
          15_000,
        );
        const updated = await stream.waitFor<EventLine>(
          (e) => e.event === 'tab.updated' && e.data.tabId === group.tabId && e.data.status === 'complete',
          15_000,
        );
        return { navigated, updated };
      })();
      await new Promise((r) => setTimeout(r, 500));
      await cli.ok(['goto', target, '--tab', tab]);
      const { navigated, updated } = await seen;
      expect(navigated.instanceId).toBe(ctx.instance.instanceId);
      expect(updated.data).toMatchObject({ tabId: group.tabId, url: target, title: 'Page B' });
      expect(
        stream.lines.every((line) => ['tab.updated', 'tab.navigated'].includes(JSON.parse(line).event)),
      ).toBe(true);
    } finally {
      await stream.stop();
    }
  });

  it('events without -f exits after the first matching event', async () => {
    const stream = cli.stream(['events', 'tab.navigated', '--timeout', '20s']);
    await new Promise((r) => setTimeout(r, 500));
    await cli.ok(['goto', url('/page-a.html'), '--tab', tab]);
    expect(await stream.exited).toBe(0);
    expect(stream.lines).toHaveLength(1);
    expect(JSON.parse(stream.lines[0] as string)).toMatchObject({ event: 'tab.navigated' });
  });

  it('events --timeout fails with E_TIMEOUT (exit 7) when nothing happens', async () => {
    const run = await cli.run(['events', 'download.created', '--timeout', '700']);
    expect(run.exitCode).toBe(7);
    expect(run.envelope).toMatchObject({ ok: false, error: { code: 'E_TIMEOUT' } });
  });
});

describe('tabctl mcp (MCP stdio server)', () => {
  let client: Client;
  beforeAll(async () => {
    client = new Client({ name: 'tabctl-e2e', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [CLI_BIN, 'mcp'],
        env: cli.env,
        stderr: 'pipe',
      }),
    );
  });
  afterAll(() => client?.close());

  type ToolResult = {
    isError?: boolean;
    content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
  };
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args }) as Promise<ToolResult>;
  const textOf = (r: ToolResult) => r.content.map((c) => (c.type === 'text' ? c.text : '')).join('');

  it('lists every registry tool with JSON-schema input', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(['tab_open', 'page_map', 'capture_screenshot', 'el_click', 'batch']),
    );
    expect(new Set(names).size).toBe(names.length);
    const open = tools.find((t) => t.name === 'tab_open');
    expect(open?.inputSchema).toMatchObject({ type: 'object', properties: { url: expect.any(Object) } });
  });

  it('tab_open → page_map → el_click → capture_screenshot', async () => {
    const opened = await call('tab_open', { url: url('/forms.html'), groupId: group.groupId });
    expect(opened.isError).toBeFalsy();
    const info = JSON.parse(textOf(opened)) as { id: number; title: string; groupId: number };
    expect(info).toMatchObject({ title: 'Forms', groupId: group.groupId });

    const map = await call('page_map', { tab: info.id });
    expect(map.isError).toBeFalsy();
    const outline = textOf(map);
    expect(outline).toMatch(/^# Forms — /);
    const ref = /\[(e\d+[a-z][a-z0-9]{2})\] textbox "Full name"/.exec(outline)?.[1];
    expect(ref, outline).toBeDefined();

    expect((await call('el_fill', { tab: info.id, locator: ref, value: 'Via MCP' })).isError).toBeFalsy();
    const value = await call('js_eval', {
      tab: info.id,
      expression: 'document.getElementById("name").value',
    });
    expect(JSON.parse(textOf(value))).toMatchObject({ value: 'Via MCP' });

    const shot = await call('capture_screenshot', { tab: info.id });
    expect(shot.isError).toBeFalsy();
    const image = shot.content.find((c) => c.type === 'image');
    expect(image).toMatchObject({ type: 'image', mimeType: 'image/png' });
    const size = imageInfo(Buffer.from((image as { data: string }).data, 'base64'));
    expect(size.format).toBe('png');
    expect(size.width).toBeGreaterThan(100);

    expect((await call('tab_close', { tab: info.id })).isError).toBeFalsy();
  });

  it('batch steps use the tool names the agent sees', async () => {
    const result = await call('batch', {
      steps: [
        { method: 'tab_navigate', params: { tab: group.tabId, url: url('/forms.html') } },
        { method: 'page_map', params: { tab: group.tabId } },
      ],
    });
    expect(result.isError, textOf(result)).toBeFalsy();
    const batch = JSON.parse(textOf(result)) as {
      completed: number;
      failed: number;
      results: { method: string; ok: boolean; result?: { text?: string } }[];
    };
    expect(batch).toMatchObject({ completed: 2, failed: 0 });
    expect(batch.results.map((r) => r.method)).toEqual(['tab.navigate', 'page.map']);
    expect(batch.results[1]?.result?.text).toMatch(/^# Forms — /);
  });

  it('failures come back as isError results with the code and a hint', async () => {
    const result = await call('el_click', { tab: group.tabId, locator: '#does-not-exist', timeoutMs: 200 });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/^E_ELEMENT_NOT_FOUND: /);
    const invalid = await call('tab_open', { url: 42, active: 'nope' });
    expect(invalid.isError).toBe(true);
    expect(textOf(invalid)).toMatch(/E_INVALID_PARAMS/);
  });
});
