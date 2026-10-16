import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { procStatStartTime } from '@tabctl/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discover, isPidFileDaemonRunning, parseDaemonUrl } from '../src/discovery.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tabctl-discovery-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('parseDaemonUrl', () => {
  it('normalizes scheme and path', () => {
    expect(parseDaemonUrl('ws://127.0.0.1:5000')).toEqual({
      url: 'ws://127.0.0.1:5000/client',
      host: '127.0.0.1',
      port: 5000,
    });
    expect(parseDaemonUrl('localhost:7').url).toBe('ws://localhost:7/client');
    expect(parseDaemonUrl('http://h:8/custom').url).toBe('ws://h:8/custom');
    expect(parseDaemonUrl('https://h').url).toBe('wss://h/client');
    // host is the bare address (what a daemon binds); the URL keeps the brackets.
    expect(parseDaemonUrl('ws://[::1]:9')).toEqual({ url: 'ws://[::1]:9/client', host: '::1', port: 9 });
    expect(() => parseDaemonUrl('ftp://x')).toThrow(/scheme/);
    expect(() => parseDaemonUrl('ws://')).toThrow(/Invalid daemon URL/);
  });

  it('dials wildcard binds through loopback', () => {
    expect(parseDaemonUrl('ws://0.0.0.0:9')).toEqual({
      url: 'ws://127.0.0.1:9/client',
      host: '0.0.0.0',
      port: 9,
    });
    expect(parseDaemonUrl('ws://[::]:9')).toEqual({ url: 'ws://[::1]:9/client', host: '::', port: 9 });
  });
});

describe('discover (wildcard and IPv6 daemons)', () => {
  it('treats 0.0.0.0 and :: as local (autostart stays on) and dials them through loopback', () => {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ host: '0.0.0.0', port: 4000 }));
    expect(discover({ configDir: dir, env: {} })).toMatchObject({
      url: 'ws://127.0.0.1:4000/client',
      host: '0.0.0.0',
      local: true,
      source: 'config',
    });
    expect(discover({ configDir: dir, env: { TABCTL_HOST: '::' } })).toMatchObject({
      url: 'ws://[::1]:47321/client',
      host: '::',
      local: true,
    });
    expect(discover({ configDir: dir, env: { TABCTL_HOST: '::1' } }).url).toBe('ws://[::1]:47321/client');
    expect(discover({ configDir: dir, env: { TABCTL_HOST: '10.1.2.3' } }).local).toBe(false);
  });
});

describe('discover', () => {
  it('defaults to 127.0.0.1:47321 and reads the token file', () => {
    writeFileSync(join(dir, 'token'), 'abc\n');
    const endpoint = discover({ configDir: dir, env: {} });
    expect(endpoint).toMatchObject({
      url: 'ws://127.0.0.1:47321/client',
      host: '127.0.0.1',
      port: 47321,
      token: 'abc',
      source: 'default',
      local: true,
    });
    expect(endpoint.paths.dir).toBe(dir);
  });

  it('uses config.json, then a live pid file, then env, then the option', () => {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ port: 4000 }));
    expect(discover({ configDir: dir, env: {} })).toMatchObject({ port: 4000, source: 'config' });
    writeFileSync(
      join(dir, 'daemon.pid'),
      JSON.stringify({ pid: process.pid, host: '127.0.0.1', port: 4100 }),
    );
    expect(discover({ configDir: dir, env: {} })).toMatchObject({ port: 4100, source: 'pidfile' });
    expect(discover({ configDir: dir, env: { TABCTL_PORT: '4200' } })).toMatchObject({
      port: 4200,
      source: 'env',
    });
    expect(discover({ configDir: dir, env: { TABCTL_URL: 'ws://10.0.0.5:4300' } })).toMatchObject({
      port: 4300,
      source: 'env',
      local: false,
    });
    expect(
      discover({ configDir: dir, env: { TABCTL_URL: 'ws://x:1' }, url: 'ws://127.0.0.1:4400' }),
    ).toMatchObject({
      port: 4400,
      source: 'option',
    });
  });

  it('ignores a pid file of a dead daemon', () => {
    writeFileSync(join(dir, 'daemon.pid'), JSON.stringify({ pid: 2 ** 22 + 4321, port: 4100 }));
    expect(discover({ configDir: dir, env: {} }).source).toBe('default');
  });

  it.runIf(process.platform === 'linux')(
    'ignores a pid file whose pid was reused by another process',
    async () => {
      const sleeper = spawn('sleep', ['30'], { stdio: 'ignore' });
      try {
        const pid = sleeper.pid as number;
        for (const record of [{ pid: 1 }, { pid }, { pid, startTime: '1' }]) {
          writeFileSync(join(dir, 'daemon.pid'), JSON.stringify({ ...record, port: 4100 }));
          expect(discover({ configDir: dir, env: {} }).source, JSON.stringify(record)).toBe('default');
          expect(isPidFileDaemonRunning(record)).toBe(false);
        }
        // Same pid and start time: still the process that wrote the file.
        const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
        const startTime = procStatStartTime(stat);
        expect(startTime).toMatch(/^\d+$/);
        writeFileSync(join(dir, 'daemon.pid'), JSON.stringify({ pid, startTime, port: 4100 }));
        expect(discover({ configDir: dir, env: {} }).source).toBe('pidfile');
      } finally {
        sleeper.kill();
      }
    },
  );

  it('takes the token from option > env > file', () => {
    writeFileSync(join(dir, 'token'), 'file');
    expect(discover({ configDir: dir, env: { TABCTL_TOKEN: 'env' } }).token).toBe('env');
    expect(discover({ configDir: dir, env: { TABCTL_TOKEN: 'env' }, token: 'opt' }).token).toBe('opt');
    expect(discover({ configDir: join(dir, 'missing'), env: {} }).token).toBeUndefined();
  });

  it('honours TABCTL_CONFIG_DIR and XDG_CONFIG_HOME', () => {
    expect(discover({ env: { TABCTL_CONFIG_DIR: dir } }).paths.dir).toBe(dir);
    expect(discover({ env: { XDG_CONFIG_HOME: dir } }).paths.dir).toBe(join(dir, 'tabctl'));
  });
});
