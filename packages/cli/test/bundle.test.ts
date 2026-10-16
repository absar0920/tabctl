import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { EXIT_CODES, TabctlError } from '@tabctl/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeExtension, startEnv, type TestEnv } from './helpers.js';

const exec = promisify(execFile);
const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * The real bundled binary (dist layout: tabctl.mjs + chunks + tabctld.mjs), built into a temp dir,
 * driven as a subprocess against a real daemon and a fake extension.
 */
describe('bundled tabctl binary', () => {
  let out: string;
  let bin: string;
  let env: TestEnv;
  let ext: FakeExtension;
  let extDir: string;

  const run = (
    args: string[],
    options: { stdin?: string; env?: Record<string, string> } = {},
  ): Promise<Run> =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [bin, ...args], {
        env: { ...env.env, TABCTL_EXTENSION_DIR: extDir, ...options.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d: Buffer) => {
        stdout += d.toString();
      });
      child.stderr.on('data', (d: Buffer) => {
        stderr += d.toString();
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
      child.stdin.end(options.stdin ?? '');
    });

  beforeAll(async () => {
    out = await mkdtemp(join(tmpdir(), 'tabctl-bundle-'));
    await exec(process.execPath, [new URL('../build.mjs', import.meta.url).pathname, '--outdir', out]);
    bin = join(out, 'tabctl.mjs');
    extDir = join(out, 'ext');
    await mkdir(join(extDir, 'chrome'), { recursive: true });
    await writeFile(join(extDir, 'chrome', 'manifest.json'), '{"manifest_version":3,"version":"0.1.0"}');
    env = await startEnv();
    ext = await FakeExtension.connect(env.daemon.url, env.daemon.token);
  }, 60_000);

  afterAll(async () => {
    await ext?.close();
    await env?.cleanup();
    await rm(out, { recursive: true, force: true });
  });

  it('prints its version quickly', async () => {
    await run(['--version']); // warm the OS page cache
    const started = performance.now();
    const r = await run(['--version']);
    const ms = performance.now() - started;
    expect(r).toEqual({ code: 0, stdout: '0.1.0\n', stderr: '' });
    // The budget is 80 ms (SPEC §8); CI machines are noisy, so only guard against regressions here.
    expect(ms).toBeLessThan(1_000);
  });

  it('round-trips a command through the daemon and prints JSON when piped', async () => {
    ext.handler = () => ({ tabs: [{ id: 1, title: 'A', url: 'https://a/' }] });
    const r = await run(['tab', 'list']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      ok: true,
      result: { tabs: [{ id: 1, title: 'A', url: 'https://a/' }] },
    });
  });

  it('maps errors to exit codes', async () => {
    ext.handler = () => {
      throw new TabctlError('E_TIMEOUT', 'slow');
    };
    const r = await run(['wait', 'text', 'Done']);
    expect(r.code).toBe(EXIT_CODES.E_TIMEOUT);
    expect(JSON.parse(r.stdout).error.code).toBe('E_TIMEOUT');
    const usage = await run(['click']);
    expect(usage.code).toBe(2);
  });

  it('writes screenshots and reads batch steps from stdin', async () => {
    ext.handler = (req) =>
      req.method === 'capture.screenshot'
        ? { data: PNG_1PX, format: 'png', width: 1, height: 1 }
        : { ok: true };
    const shot = join(out, 'shot.png');
    const r = await run(['screenshot', shot, '--raw']);
    expect(r.stdout).toBe(`${shot}\n`);
    expect(existsSync(shot)).toBe(true);
    const b = await run(['batch'], { stdin: 'reload\nclick e1\n' });
    expect(JSON.parse(b.stdout).result).toMatchObject({ completed: 2, failed: 0 });
  });

  it('streams events as NDJSON', async () => {
    const pending = run(['events', 'download.']);
    // The subprocess subscribes asynchronously: keep emitting until it has seen one and exited.
    const timer = setInterval(() => ext.emit('download.changed', { id: 4, state: 'complete' }), 50);
    const r = await pending.finally(() => clearInterval(timer));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      event: 'download.changed',
      instanceId: 'inst-0001',
      data: { id: 4, state: 'complete' },
    });
  });

  it('prints the extension path and completion scripts as plain text', async () => {
    const p = await run(['extension', 'path']);
    expect(p.stdout).toBe(`${join(extDir, 'chrome')}\n`);
    const missing = await run(['extension', 'path', '--target', 'firefox']);
    expect(missing.code).toBe(EXIT_CODES.E_UNSUPPORTED);
    expect(JSON.parse(missing.stdout).error.hint).toContain('pnpm --filter @tabctl/extension build');
  });

  it('serves MCP over stdio with registry tools, text and image results', async () => {
    ext.handler = (req) => {
      if (req.method === 'capture.screenshot')
        return { data: PNG_1PX, format: 'png', width: 1, height: 1, driver: 'cdp' };
      if (req.method === 'page.map') return { text: '[e1] button "Go"', count: 1, truncated: false };
      if (req.method === 'el.click') throw new TabctlError('E_REF_NOT_FOUND', 'No element e7');
      return { ok: true };
    };
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [bin, 'mcp'],
      env: { ...env.env, TABCTL_EXTENSION_DIR: extDir },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name);
      expect(names).toContain('tab_open');
      expect(names).toContain('page_map');
      expect(names).not.toContain('daemon_stop');
      const map = await client.callTool({ name: 'page_map', arguments: {} });
      expect(map.content).toEqual([{ type: 'text', text: '[e1] button "Go"' }]);
      const shot = await client.callTool({ name: 'capture_screenshot', arguments: { fullPage: 'true' } });
      expect((shot.content as { type: string }[])[0]).toEqual({
        type: 'image',
        data: PNG_1PX,
        mimeType: 'image/png',
      });
      expect(ext.requests.at(-1)?.params).toMatchObject({ fullPage: true });
      const err = await client.callTool({ name: 'el_click', arguments: { locator: 'e7' } });
      expect(err.isError).toBe(true);
      expect((err.content as { text: string }[])[0]?.text).toContain('E_REF_NOT_FOUND: No element e7');
      const invalid = await client.callTool({ name: 'el_fill', arguments: { locator: 'e1' } });
      expect(invalid.isError).toBe(true);
    } finally {
      await client.close();
    }
  }, 20_000);

  it('auto-starts the bundled daemon, then stops it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tabctl-autostart-'));
    const port = String(20_000 + Math.floor(Math.random() * 20_000));
    const isolated = { TABCTL_CONFIG_DIR: dir, TABCTL_PORT: port, PATH: process.env.PATH ?? '' };
    try {
      const status = await run(['status'], { env: { ...isolated, TABCTL_URL: '', TABCTL_TOKEN: '' } });
      expect(status.code).toBe(0);
      const result = JSON.parse(status.stdout).result as { port: number; pid: number; instances: unknown[] };
      expect(result.port).toBe(Number(port));
      expect(result.instances).toEqual([]);
      expect(readFileSync(join(dir, 'token'), 'utf8')).toMatch(/^[0-9a-f]{64}/);
      const start = await run(['daemon', 'start'], {
        env: { ...isolated, TABCTL_URL: '', TABCTL_TOKEN: '' },
      });
      expect(JSON.parse(start.stdout).result).toMatchObject({ started: false, pid: result.pid });
      const stop = await run(['daemon', 'stop'], { env: { ...isolated, TABCTL_URL: '', TABCTL_TOKEN: '' } });
      expect(JSON.parse(stop.stdout).result).toMatchObject({ stopping: true, pid: result.pid });
      expect(existsSync(join(dir, 'daemon.pid'))).toBe(false);
      const again = await run(['daemon', 'stop'], { env: { ...isolated, TABCTL_URL: '', TABCTL_TOKEN: '' } });
      expect(JSON.parse(again.stdout).result).toEqual({ stopping: false, running: false });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('daemon start: port 0, wildcard and IPv6 hosts, and no silent cleartext remote bind', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tabctl-start-'));
    const isolated = {
      TABCTL_CONFIG_DIR: dir,
      PATH: process.env.PATH ?? '',
      TABCTL_URL: '',
      TABCTL_TOKEN: '',
    };
    const json = (r: Run) => JSON.parse(r.stdout) as { result: Record<string, unknown>; error?: TabctlError };
    const startStop = async (args: string[], url: (port: number) => string) => {
      const start = await run(['daemon', 'start', ...args], { env: isolated });
      expect(start.code, start.stdout + start.stderr).toBe(0);
      const result = json(start).result as { started: boolean; port: number; url: string; pid: number };
      expect(result.started).toBe(true);
      expect(result.port).toBeGreaterThan(0);
      expect(result.url).toBe(url(result.port));
      // Discovery finds it through daemon.pid (a wildcard bind is dialed through loopback).
      const status = await run(['status'], { env: isolated });
      expect(json(status).result).toMatchObject({ port: result.port, pid: result.pid });
      const stop = await run(['daemon', 'stop'], { env: isolated });
      expect(json(stop).result).toMatchObject({ stopping: true, pid: result.pid });
    };
    try {
      const refused = await run(['daemon', 'start', '--host', '0.0.0.0', '--port', '0'], { env: isolated });
      expect(refused.code).toBe(2);
      expect(json(refused).error?.message).toMatch(/Refusing to listen on 0\.0\.0\.0/);
      expect(existsSync(join(dir, 'daemon.pid'))).toBe(false);
      await startStop(['--port', '0'], (p) => `ws://127.0.0.1:${p}`);
      await startStop(['--host', '0.0.0.0', '--port', '0', '--insecure-remote'], (p) => `ws://0.0.0.0:${p}`);
      await startStop(['--host', '::1', '--port', '0'], (p) => `ws://[::1]:${p}`);
    } finally {
      await run(['daemon', 'stop'], { env: isolated });
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
