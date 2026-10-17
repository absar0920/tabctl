import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectOrStart, type DaemonSpawner, ensureDaemon } from '../src/autostart.js';

const FAKE_DAEMON = fileURLToPath(new URL('./fixtures/fake-daemon.mjs', import.meta.url));

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

let dir: string;
let port: number;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tabctl-autostart-'));
  port = await freePort();
});
afterEach(async () => {
  // A test that fails before `daemon.stop` must not leave its detached fake daemon running.
  try {
    const { pid } = JSON.parse(readFileSync(join(dir, 'daemon.pid'), 'utf8')) as { pid: number };
    if (pid !== process.pid) process.kill(pid);
  } catch {
    // No pid file, or the daemon already exited.
  }
  await rm(dir, { recursive: true, force: true });
});

describe('connectOrStart', () => {
  it('spawns a detached daemon and connects to it on the discovered address', async () => {
    const client = await connectOrStart({
      configDir: dir,
      env: { TABCTL_PORT: String(port) },
      daemonEntry: FAKE_DAEMON,
    });
    const info = await client.call<{ pid: number; args: string[] }>('daemon.status');
    expect(info.pid).not.toBe(process.pid);
    expect(info.args).toEqual(['--host', '127.0.0.1', '--port', String(port), '--config-dir', dir]);
    expect(client.daemonVersion).toBe('fake');
    // Already running: no second spawn.
    const spawner = vi.fn<DaemonSpawner>();
    const again = await connectOrStart({ configDir: dir, env: { TABCTL_PORT: String(port) }, spawner });
    expect(spawner).not.toHaveBeenCalled();
    await again.close();
    await client.call('daemon.stop');
    await client.closed;
  });

  it('does not spawn when autostart is off or the daemon is remote', async () => {
    const spawner = vi.fn<DaemonSpawner>();
    await expect(
      connectOrStart({ configDir: dir, env: { TABCTL_PORT: String(port) }, autostart: false, spawner }),
    ).rejects.toMatchObject({ code: 'E_DAEMON_UNAVAILABLE' });
    await expect(
      connectOrStart({ configDir: dir, env: {}, url: 'ws://tabctl-host.invalid:1', spawner }),
    ).rejects.toMatchObject({ code: 'E_DAEMON_UNAVAILABLE' });
    expect(spawner).not.toHaveBeenCalled();
  });

  it('reports a daemon that exits instead of starting', async () => {
    const spawner: DaemonSpawner = () => ({ exitCode: 1, error: undefined });
    const started = Date.now();
    const error = await connectOrStart({
      configDir: dir,
      env: { TABCTL_PORT: String(port) },
      spawner,
      daemonEntry: 'unused',
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'E_DAEMON_UNAVAILABLE', message: /exited with code 1/ });
    expect((error as { hint: string }).hint).toContain(join(dir, 'daemon.log'));
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('gives up after startTimeoutMs', async () => {
    const spawner: DaemonSpawner = () => ({ exitCode: undefined, error: undefined });
    const error = await connectOrStart({
      configDir: dir,
      env: { TABCTL_PORT: String(port) },
      spawner,
      daemonEntry: 'unused',
      startTimeoutMs: 200,
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'E_DAEMON_UNAVAILABLE', message: /within 200 ms/ });
  });
});

describe('ensureDaemon', () => {
  const stop = async (url: string) => {
    const client = await connectOrStart({ configDir: dir, env: {}, url, autostart: false });
    await client.call('daemon.stop');
    await client.closed;
  };

  it('starts a daemon on a wildcard host and reaches it through loopback', async () => {
    const result = await ensureDaemon({
      configDir: dir,
      env: {},
      url: `ws://0.0.0.0:${port}`,
      daemonEntry: FAKE_DAEMON,
      daemonArgs: ['--insecure-remote'],
    });
    expect(result.started).toBe(true);
    expect(result.endpoint).toMatchObject({ host: '0.0.0.0', port, local: true });
    expect(result.endpoint.url).toBe(`ws://127.0.0.1:${port}/client`);
    const client = await connectOrStart({
      configDir: dir,
      env: {},
      url: result.endpoint.url,
      autostart: false,
    });
    const info = await client.call<{ args: string[] }>('daemon.status');
    expect(info.args).toEqual([
      '--host',
      '0.0.0.0',
      '--port',
      String(port),
      '--config-dir',
      dir,
      '--insecure-remote',
    ]);
    await client.close();
    await stop(result.endpoint.url);
  });

  it('learns the port of a daemon started with port 0 from its pid file', async () => {
    const result = await ensureDaemon({
      configDir: dir,
      env: {},
      url: 'ws://127.0.0.1:0',
      daemonEntry: FAKE_DAEMON,
    });
    expect(result.started).toBe(true);
    expect(result.endpoint.port).toBeGreaterThan(0);
    expect(result.endpoint.url).toBe(`ws://127.0.0.1:${result.endpoint.port}/client`);
    await stop(result.endpoint.url);
  });

  it('ignores the pid file of another process while waiting for a port-0 daemon', async () => {
    writeFileSync(join(dir, 'daemon.pid'), JSON.stringify({ pid: process.pid, host: '127.0.0.1', port }));
    const spawner: DaemonSpawner = () => ({ pid: 999_999_999, exitCode: undefined, error: undefined });
    const error = await ensureDaemon({
      configDir: dir,
      env: {},
      url: 'ws://127.0.0.1:0',
      spawner,
      daemonEntry: 'unused',
      startTimeoutMs: 200,
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'E_DAEMON_UNAVAILABLE', message: /within 200 ms/ });
  });

  it('spawns any host when the start is explicit, only loopback/wildcard otherwise', async () => {
    const spawner = vi.fn<DaemonSpawner>(() => ({ exitCode: 2, error: undefined }));
    const options = {
      configDir: dir,
      env: {},
      url: 'ws://192.0.2.1:1',
      spawner,
      daemonEntry: 'unused',
      connectTimeoutMs: 200,
    };
    await expect(ensureDaemon(options)).rejects.toMatchObject({ code: 'E_DAEMON_UNAVAILABLE' });
    expect(spawner).not.toHaveBeenCalled();
    await expect(ensureDaemon({ ...options, explicitStart: true })).rejects.toMatchObject({
      message: /exited with code 2/,
    });
    expect(spawner).toHaveBeenCalledWith('unused', expect.arrayContaining(['--host', '192.0.2.1']), {});
  });

  it('reports whether it started the daemon', async () => {
    const options = { configDir: dir, env: { TABCTL_PORT: String(port) }, daemonEntry: FAKE_DAEMON };
    const first = await ensureDaemon(options);
    expect(first.started).toBe(true);
    expect(first.endpoint.port).toBe(port);
    const second = await ensureDaemon(options);
    expect(second.started).toBe(false);
    const client = await connectOrStart(options);
    await client.call('daemon.stop');
    await client.closed;
  });
});
