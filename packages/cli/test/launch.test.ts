import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { type AddressInfo, connect, createServer } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Container } from '@tabctl/di';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserBinary, BrowserFinder, BrowserKind } from '../src/browsers/finder.js';
import {
  CHROMIUM_WORKER_CACHE,
  chromiumArgs,
  dropStaleWorker,
  EXTENSION_STAMP,
  extensionUrlFor,
  FIREFOX_WEBEXT_CACHE,
  HEADLESS_WINDOW_SIZE,
  profileOwner,
  snapReadable,
  webExtArgs,
} from '../src/commands/launch.js';
import { FileLocations } from '../src/locations.js';
import type { ChildHandle, ProcessRunner, SpawnOptions } from '../src/process.js';
import { BROWSER_FINDER, LOCATIONS, PROCESSES } from '../src/tokens.js';
import { FakeExtension, instanceInfo, type MemoryIo, startEnv, type TestEnv } from './helpers.js';

class FakeFinder implements BrowserFinder {
  sandbox = true;
  constructor(readonly binaries: BrowserBinary[]) {}
  findAll(): BrowserBinary[] {
    return this.binaries;
  }
  find(kind: BrowserKind): BrowserBinary | undefined {
    return this.binaries.find((b) => b.kind === kind);
  }
  chromiumSandbox(): boolean {
    return this.sandbox;
  }
}

interface Spawned {
  command: string;
  args: readonly string[];
  options: SpawnOptions;
}

/** Simulates browsers: each spawn runs `behaviour`, which may connect a fake extension or exit. */
class FakeRunner implements ProcessRunner {
  readonly spawned: Spawned[] = [];
  readonly extensions: FakeExtension[] = [];
  behaviour: (spawned: Spawned, child: FakeChild) => Promise<void> = async () => {};

  spawn(command: string, args: readonly string[], options: SpawnOptions): ChildHandle {
    const spawned = { command, args, options };
    this.spawned.push(spawned);
    const child = new FakeChild(4242 + this.spawned.length);
    void this.behaviour(spawned, child);
    return child;
  }
}

class FakeChild implements ChildHandle {
  hasExited = false;
  killed: string[] = [];
  unrefed = false;
  #resolve: (code: number | null) => void = () => {};
  readonly exited = new Promise<number | null>((resolve) => {
    this.#resolve = resolve;
  });
  constructor(readonly pid: number) {}
  exit(code: number): void {
    this.hasExited = true;
    this.#resolve(code);
  }
  kill(signal?: NodeJS.Signals): void {
    this.killed.push(signal ?? 'SIGTERM');
    this.exit(0);
  }
  unref(): void {
    this.unrefed = true;
  }
}

const chrome: BrowserBinary = {
  kind: 'chrome',
  name: 'Chrome for Testing',
  path: '/opt/cft/chrome',
  engine: 'chromium',
  loadsUnpacked: true,
};

describe('tabctl launch', () => {
  let env: TestEnv;
  let extRoot: string;
  let runner: FakeRunner;
  let finder: FakeFinder;

  const configure = (c: Container) => {
    c.override(PROCESSES, { useValue: runner });
    c.override(BROWSER_FINDER, { useValue: finder });
    c.override(LOCATIONS, { useValue: new FileLocations({ TABCTL_EXTENSION_DIR: extRoot }) });
  };

  beforeAll(async () => {
    env = await startEnv();
    extRoot = await mkdtemp(join(tmpdir(), 'tabctl-ext-'));
    for (const target of ['chrome', 'firefox']) {
      await mkdir(join(extRoot, target), { recursive: true });
      await writeFile(join(extRoot, target, 'manifest.json'), '{"version":"0.1.0"}');
      await writeFile(join(extRoot, target, 'background.js'), '');
    }
  });

  afterEach(async () => {
    await Promise.all(runner.extensions.map((e) => e.close()));
  });

  afterAll(async () => {
    await env.cleanup();
  });

  const connectOnSpawn = (id: string) => async () => {
    runner.extensions.push(
      await FakeExtension.connect(
        env.daemon.url,
        env.daemon.token,
        instanceInfo({ instanceId: id, label: id }),
      ),
    );
  };

  it('starts Chromium with the extension and a persistent profile, then waits for the instance', async () => {
    runner = new FakeRunner();
    finder = new FakeFinder([chrome]);
    runner.behaviour = connectOnSpawn('launched-1');
    const { code, io } = await env.run(['launch', '--headless', '--label', 'agent', '--arg=--lang=en'], {
      configure,
    });
    expect(code).toBe(0);
    const result = io.json().result as Record<string, unknown>;
    const profile = join(env.dir, 'profiles', 'chrome');
    expect(result).toMatchObject({
      pid: 4243,
      browser: 'Chrome for Testing',
      profile,
      headless: true,
      sandbox: true,
      detached: true,
      instance: { instanceId: 'launched-1' },
    });
    expect(existsSync(profile)).toBe(true);
    const [spawned] = runner.spawned;
    expect(spawned?.command).toBe('/opt/cft/chrome');
    expect(spawned?.options).toMatchObject({
      detached: true,
      stdio: { logFile: join(env.dir, 'logs', 'browser-chrome.log') },
    });
    // The test daemon runs on a random port, so the extension gets a bootstrap copy with its URL, and
    // always the pairing token (SPEC §3: it proves it knows it, and checks the daemon does).
    const extension = join(profile, 'tabctl-extension-chrome');
    expect(result.extension).toBe(extension);
    expect(JSON.parse(readFileSync(join(extension, 'bootstrap.json'), 'utf8'))).toEqual({
      daemonUrl: `${env.daemon.url}/ext`,
      label: 'agent',
      token: env.daemon.token,
    });
    expect(spawned?.args).toEqual(
      expect.arrayContaining([
        `--user-data-dir=${profile}`,
        `--load-extension=${extension}`,
        `--disable-extensions-except=${extension}`,
        '--headless=new',
        '--lang=en',
      ]),
    );
    expect(spawned?.args).not.toContain('--no-sandbox');
  });

  it('points the extension at the address the CLI reached the daemon through (an SSH tunnel)', async () => {
    // A TCP forwarder stands in for `ssh -L <port>:127.0.0.1:<daemon port>`.
    const daemonPort = Number(new URL(env.daemon.url).port);
    const tunnel = createServer((socket) => {
      const upstream = connect(daemonPort, '127.0.0.1');
      socket.pipe(upstream).pipe(socket);
      socket.on('error', () => upstream.destroy());
      upstream.on('error', () => socket.destroy());
    });
    await new Promise<void>((r) => tunnel.listen(0, '127.0.0.1', r));
    const tunnelPort = (tunnel.address() as AddressInfo).port;
    try {
      runner = new FakeRunner();
      finder = new FakeFinder([chrome]);
      runner.behaviour = connectOnSpawn('tunneled-1');
      const profile = join(env.dir, 'p-tunnel');
      const { code } = await env.run(['launch', '--profile', profile], {
        configure,
        env: { TABCTL_URL: `ws://127.0.0.1:${tunnelPort}` },
      });
      expect(code).toBe(0);
      const bootstrap = JSON.parse(
        readFileSync(join(profile, 'tabctl-extension-chrome', 'bootstrap.json'), 'utf8'),
      );
      expect(bootstrap.daemonUrl).toBe(`ws://127.0.0.1:${tunnelPort}/ext`);
    } finally {
      tunnel.close();
    }
  });

  it('opens a URL in the new instance with --open', async () => {
    runner = new FakeRunner();
    finder = new FakeFinder([chrome]);
    runner.behaviour = async () => {
      const ext = await FakeExtension.connect(
        env.daemon.url,
        env.daemon.token,
        instanceInfo({ instanceId: 'launched-2' }),
      );
      ext.handler = (req) => ({ id: 5, url: (req.params as { url: string }).url, method: req.method });
      runner.extensions.push(ext);
    };
    const { code, io } = await env.run(
      ['launch', '--open', 'example.com', '--profile', join(env.dir, 'p2')],
      { configure },
    );
    expect(code).toBe(0);
    expect((io.json().result as { opened: unknown }).opened).toEqual({
      id: 5,
      url: 'example.com',
      method: 'tab.open',
    });
  });

  it('retries with --no-sandbox when Chromium reports no usable sandbox', async () => {
    runner = new FakeRunner();
    finder = new FakeFinder([chrome]);
    runner.behaviour = async (spawned, child) => {
      if (!spawned.args.includes('--no-sandbox')) {
        await writeFile(
          (spawned.options.stdio as { logFile: string }).logFile,
          'FATAL: No usable sandbox!\n',
        );
        child.exit(133);
        return;
      }
      await connectOnSpawn('launched-3')();
    };
    const { code, io } = await env.run(['launch', '--headless', '--profile', join(env.dir, 'p3')], {
      configure,
      tty: true,
    });
    expect(code).toBe(0);
    expect(io.stderr).toContain('retrying with --no-sandbox');
    expect(runner.spawned).toHaveLength(2);
    expect(io.stdout).toContain('instance launched-3');
  }, 15_000);

  it('passes --no-sandbox up front when the sandbox is known to be unavailable', async () => {
    runner = new FakeRunner();
    finder = new FakeFinder([chrome]);
    finder.sandbox = false;
    runner.behaviour = connectOnSpawn('launched-4');
    const { code, io } = await env.run(['launch', '--profile', join(env.dir, 'p4')], { configure });
    expect(code).toBe(0);
    expect(runner.spawned[0]?.args).toContain('--no-sandbox');
    expect(io.json().result).toMatchObject({ sandbox: false });
  });

  it('fails with the log tail when the browser exits without connecting', async () => {
    runner = new FakeRunner();
    finder = new FakeFinder([chrome]);
    runner.behaviour = async (spawned, child) => {
      await writeFile((spawned.options.stdio as { logFile: string }).logFile, 'profile in use\n');
      child.exit(21);
    };
    const { code, io } = await env.run(['launch', '--profile', join(env.dir, 'p5')], { configure });
    expect(code).toBe(4);
    const error = io.json().error as { code: string; message: string; data: { tail: string[] } };
    expect(error.code).toBe('E_NO_BROWSER');
    expect(error.data.tail).toEqual(['profile in use']);
  }, 15_000);

  it('times out (and kills the browser) when the extension never connects', async () => {
    runner = new FakeRunner();
    finder = new FakeFinder([chrome]);
    let child: FakeChild | undefined;
    runner.behaviour = async (_spawned, c) => {
      child = c;
    };
    const { code } = await env.run(['launch', '--profile', join(env.dir, 'p6'), '--timeout', '300'], {
      configure,
    });
    expect(code).toBe(7);
    expect(child?.killed).toEqual(['SIGTERM']);
  });

  it('starts Firefox through web-ext (headless), drops stale manifest caches, kills it on timeout', async () => {
    runner = new FakeRunner();
    const firefox: BrowserBinary = {
      kind: 'firefox',
      name: 'Firefox',
      path: '/opt/firefox/firefox',
      engine: 'gecko',
      loadsUnpacked: true,
    };
    finder = new FakeFinder([chrome, firefox]);
    class WebExtLocations extends FileLocations {
      override webExtBinary(): string {
        return '/opt/web-ext';
      }
    }
    const withWebExt = (c: Container) => {
      configure(c);
      c.override(LOCATIONS, { useValue: new WebExtLocations({ TABCTL_EXTENSION_DIR: extRoot }) });
    };
    const profile = join(env.dir, 'ff');
    const cache = join(profile, ...FIREFOX_WEBEXT_CACHE);
    await mkdir(join(cache, '..'), { recursive: true });
    await writeFile(cache, 'stale');
    runner.behaviour = connectOnSpawn('launched-ff');
    const { code, io } = await env.run(
      ['launch', '--browser', 'firefox', '--headless', '--profile', profile, '--label', 'fx'],
      { configure: withWebExt },
    );
    expect(code).toBe(0);
    expect(existsSync(cache)).toBe(false);
    expect(io.json().result).toMatchObject({
      kind: 'firefox',
      engine: 'gecko',
      executable: '/opt/firefox/firefox',
      extension: join(profile, 'tabctl-extension-firefox'),
      headless: true,
      sandbox: null,
    });
    const [spawned] = runner.spawned;
    expect(spawned?.command).toBe('/opt/web-ext');
    expect(spawned?.options.env?.MOZ_HEADLESS).toBe('1');
    expect(spawned?.args).toEqual(
      webExtArgs({
        extension: join(profile, 'tabctl-extension-firefox'),
        firefox: '/opt/firefox/firefox',
        profile,
        headless: true,
        extra: [],
      }),
    );

    let child: FakeChild | undefined;
    runner.behaviour = async (_spawned, c) => {
      child = c;
    };
    const timedOut = await env.run(
      ['launch', '--browser', 'firefox', '--profile', profile, '--timeout', '300'],
      { configure: withWebExt },
    );
    expect(timedOut.code).toBe(7);
    expect(child?.killed).toEqual(['SIGTERM']);
  });

  it('reports missing browsers with what was found', async () => {
    runner = new FakeRunner();
    finder = new FakeFinder([chrome]);
    const { code, io } = await env.run(['launch', '--browser', 'vivaldi'], { configure });
    expect(code).toBe(10);
    expect(io.json().error?.hint).toContain('chrome (/opt/cft/chrome)');
    const firefox = await env.run(['launch', '--browser', 'firefox'], { configure });
    expect(firefox.code).toBe(10);
    expect(firefox.io.json().error?.hint).toMatch(/setup:firefox.*TABCTL_FIREFOX/);
    expect((await env.run(['launch', '--browser', 'netscape'], { configure })).code).toBe(2);
  });

  it('stays attached with --detach false until interrupted, then closes the browser', async () => {
    runner = new FakeRunner();
    finder = new FakeFinder([chrome]);
    let child: FakeChild | undefined;
    runner.behaviour = async (_spawned, c) => {
      child = c;
      await connectOnSpawn('launched-7')();
    };
    let io: MemoryIo | undefined;
    const pending = env.run(['launch', '--detach', 'false', '--profile', join(env.dir, 'p7')], {
      configure,
      onIo: (i) => (io = i),
    });
    while (!io?.stdout) await new Promise((r) => setTimeout(r, 20));
    expect(JSON.parse(io.stdout).result).toMatchObject({ detached: false });
    io.interrupt();
    expect((await pending).code).toBe(0);
    expect(child?.killed).toContain('SIGTERM');
    expect(child?.unrefed).toBe(false);
  });

  it("keeps a snap browser's profile and extension copy where the snap can read them", async () => {
    runner = new FakeRunner();
    const home = await mkdtemp(join(tmpdir(), 'tabctl-home-'));
    finder = new FakeFinder([{ ...chrome, name: 'Chromium', path: '/snap/bin/chromium', snap: 'chromium' }]);
    runner.behaviour = connectOnSpawn('launched-snap');
    const { code, io } = await env.run(['launch', '--headless'], { configure, home });
    expect(code).toBe(0);
    const profile = join(home, 'snap', 'chromium', 'common', 'tabctl', 'profiles', 'chrome');
    expect(io.json().result).toMatchObject({
      profile,
      extension: join(profile, 'tabctl-extension-chrome'),
      snap: 'chromium',
    });
    expect(runner.spawned[0]?.args).toContain(`--user-data-dir=${profile}`);
    expect(io.stderr).not.toContain('is a snap');

    // An explicit profile the snap cannot read is used as asked, with a warning.
    runner = new FakeRunner();
    runner.behaviour = connectOnSpawn('launched-snap-2');
    const hidden = join(home, '.hidden-profile');
    const second = await env.run(['launch', '--profile', hidden], { configure, home, tty: true });
    expect(second.code).toBe(0);
    expect(second.io.stderr).toContain('is a snap and cannot read');
  });

  it('refuses a profile a running browser holds, before starting another one', async () => {
    runner = new FakeRunner();
    finder = new FakeFinder([chrome]);
    const profile = join(env.dir, 'p-locked');
    await mkdir(profile, { recursive: true });
    // A live process that names the profile on its command line, like the browser owning it.
    const owner = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', profile], {
      stdio: 'ignore',
    });
    try {
      await symlink(`${hostname()}-${owner.pid}`, join(profile, 'SingletonLock'));
      const { code, io } = await env.run(['launch', '--profile', profile], { configure });
      expect(code).toBe(2);
      expect(io.json().error).toMatchObject({ code: 'E_BAD_REQUEST', data: { profile, pid: owner.pid } });
      expect(runner.spawned).toHaveLength(0);
    } finally {
      owner.kill();
    }
  });

  it.runIf(process.platform === 'linux')('goes headless by itself where there is no display', async () => {
    runner = new FakeRunner();
    finder = new FakeFinder([chrome]);
    runner.behaviour = connectOnSpawn('launched-nodisplay');
    const auto = await env.run(['launch', '--profile', join(env.dir, 'p-nodisplay')], {
      configure,
      tty: true,
    });
    expect(auto.code).toBe(0);
    expect(auto.io.stderr).toContain('No display');
    expect(runner.spawned[0]?.args).toContain('--headless=new');

    // With a display it stays headed.
    runner = new FakeRunner();
    runner.behaviour = connectOnSpawn('launched-display');
    const headed = await env.run(['launch', '--profile', join(env.dir, 'p-display')], {
      configure,
      env: { DISPLAY: ':99' },
    });
    expect(headed.code).toBe(0);
    expect(headed.io.json().result).toMatchObject({ headless: false });
    expect(runner.spawned[0]?.args).not.toContain('--headless=new');

    // An explicitly headed browser without a display fails before starting anything.
    runner = new FakeRunner();
    const refused = await env.run(
      ['launch', '--headless', 'false', '--profile', join(env.dir, 'p-nodisplay')],
      {
        configure,
      },
    );
    expect(refused.code).toBe(2);
    expect(refused.io.json().error).toMatchObject({
      code: 'E_BAD_REQUEST',
      hint: expect.stringContaining('xvfb-run -a tabctl launch --headless false --detach false'),
    });
    expect(runner.spawned).toHaveLength(0);
  });

  it('says why the browser exited when its log tells', async () => {
    runner = new FakeRunner();
    finder = new FakeFinder([chrome]);
    runner.behaviour = async (spawned, child) => {
      await writeFile(
        (spawned.options.stdio as { logFile: string }).logFile,
        'ERROR:ozone_platform_x11.cc(257)] Missing X server or $DISPLAY\n',
      );
      child.exit(1);
    };
    const { code, io } = await env.run(['launch', '--profile', join(env.dir, 'p-x11')], {
      configure,
      env: { DISPLAY: ':99' },
    });
    expect(code).toBe(4);
    expect((io.json().error as { hint: string }).hint).toContain(
      'use --headless, or start Xvfb and set DISPLAY',
    );
  }, 15_000);

  it('rejects Chromium profile paths with a comma (--load-extension splits on commas)', async () => {
    runner = new FakeRunner();
    finder = new FakeFinder([chrome]);
    const { code, io } = await env.run(['launch', '--profile', join(env.dir, 'a,b')], { configure });
    expect(code).toBe(2);
    expect((io.json().error as { code: string }).code).toBe('E_INVALID_PARAMS');
    expect(runner.spawned).toHaveLength(0);
  });
});

describe('profile locks', () => {
  // Reads /proc/<pid>/cmdline: elsewhere any live pid counts as the owner.
  it.runIf(process.platform === 'linux')(
    'names the live owner of a Chromium or Firefox profile, ignores stale and foreign locks',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'tabctl-lock-'));
      const owner = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', dir], { stdio: 'ignore' });
      const dead = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });
      await new Promise((r) => dead.once('exit', r));
      try {
        const at = async (name: string, engine: 'chromium' | 'gecko', target: string) => {
          const profile = await mkdtemp(join(dir, 'p-'));
          await symlink(target, join(profile, name));
          // The owner's command line names `dir`, a prefix of every profile here.
          return profileOwner(profile, engine);
        };
        expect(await profileOwner(dir, 'chromium')).toBeUndefined();
        const live = await mkdtemp(join(dir, 'live-'));
        const liveOwner = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', live], {
          stdio: 'ignore',
        });
        try {
          await symlink(`${hostname()}-${liveOwner.pid}`, join(live, 'SingletonLock'));
          expect(await profileOwner(live, 'chromium')).toBe(liveOwner.pid);
          const fx = await mkdtemp(join(dir, 'fx-'));
          await symlink(`127.0.1.1:+${liveOwner.pid}`, join(fx, 'lock'));
          // The pid is alive but its command line does not name this profile: a recycled pid.
          expect(await profileOwner(fx, 'gecko')).toBeUndefined();
        } finally {
          liveOwner.kill();
        }
        expect(await at('SingletonLock', 'chromium', `${hostname()}-${dead.pid}`)).toBeUndefined();
        expect(await at('SingletonLock', 'chromium', `another-host-${owner.pid}`)).toBeUndefined();
        expect(await at('lock', 'gecko', `127.0.1.1:+${dead.pid}`)).toBeUndefined();
      } finally {
        owner.kill();
      }
    },
  );

  it("drops Chromium's cached extension worker when the extension build changes", async () => {
    const profile = await mkdtemp(join(tmpdir(), 'tabctl-sw-'));
    const extension = await mkdtemp(join(tmpdir(), 'tabctl-sw-ext-'));
    await writeFile(join(extension, 'manifest.json'), '{"version":"0.1.0"}');
    await writeFile(join(extension, 'background.js'), 'old();');
    const seedCache = async () => {
      for (const parts of CHROMIUM_WORKER_CACHE) {
        await mkdir(join(profile, ...parts), { recursive: true });
        await writeFile(join(profile, ...parts, 'x'), 'cached');
      }
    };
    const cached = () => CHROMIUM_WORKER_CACHE.every((parts) => existsSync(join(profile, ...parts)));

    // A profile from before the stamp: its cache may hold any old build.
    await seedCache();
    expect(await dropStaleWorker(profile, extension)).toBe(true);
    expect(cached()).toBe(false);
    expect(existsSync(join(profile, EXTENSION_STAMP))).toBe(true);

    // Same build again: the browser's cache is kept.
    await seedCache();
    expect(await dropStaleWorker(profile, extension)).toBe(false);
    expect(cached()).toBe(true);

    // Same version, new code (a rebuild or upgrade): dropped.
    await writeFile(join(extension, 'background.js'), 'new();');
    expect(await dropStaleWorker(profile, extension)).toBe(true);
    expect(cached()).toBe(false);
  });

  it('knows which paths a snap can read', () => {
    expect(snapReadable('/home/u/snap/chromium/common/tabctl/p', '/home/u')).toBe(true);
    expect(snapReadable('/home/u/snap/chromium/common/.x/p', '/home/u')).toBe(true);
    expect(snapReadable('/home/u/profiles/p', '/home/u')).toBe(true);
    expect(snapReadable('/home/u/.config/tabctl/profiles/chrome', '/home/u')).toBe(false);
    expect(snapReadable('/tmp/p', '/home/u')).toBe(false);
    expect(snapReadable('/home/u', '/home/u')).toBe(false);
  });
});

describe('extensionUrlFor', () => {
  const status = { host: '127.0.0.1', port: 47321 };
  it('swaps /client for /ext in the URL the CLI used', () => {
    expect(extensionUrlFor('ws://127.0.0.1:47322/client', status)).toBe('ws://127.0.0.1:47322/ext');
    expect(extensionUrlFor('wss://tabctl.example.com/agent/client', status)).toBe(
      'wss://tabctl.example.com/agent/ext',
    );
    expect(extensionUrlFor('ws://[::1]:47321/client', status)).toBe('ws://[::1]:47321/ext');
  });
  it("falls back to the daemon's own address", () => {
    expect(extensionUrlFor('ws://127.0.0.1:47321/elsewhere', { host: '0.0.0.0', port: 5000 })).toBe(
      'ws://127.0.0.1:5000/ext',
    );
    expect(extensionUrlFor('not a url', { host: '::1', port: 5000 })).toBe('ws://[::1]:5000/ext');
  });
});

describe('browser command lines', () => {
  it('builds Chromium args', () => {
    expect(
      chromiumArgs({ profile: '/p', extension: '/e', headless: false, noSandbox: true, extra: [] }),
    ).toEqual([
      '--user-data-dir=/p',
      '--load-extension=/e',
      '--disable-extensions-except=/e',
      '--disable-features=DisableLoadExtensionCommandLineSwitch',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-search-engine-choice-screen',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--no-sandbox',
    ]);
    const headless = chromiumArgs({
      profile: '/p',
      extension: '/e',
      headless: true,
      noSandbox: false,
      extra: ['--window-size=800,600'],
    });
    expect(headless).toContain('--headless=new');
    expect(
      chromiumArgs({ profile: '/p', extension: '/e', headless: true, noSandbox: false, extra: [] }),
    ).toContain(`--window-size=${HEADLESS_WINDOW_SIZE}`);
    expect(headless.filter((a) => a.startsWith('--window-size'))).toEqual(['--window-size=800,600']);
  });

  it('builds web-ext args for Firefox', () => {
    expect(
      webExtArgs({ extension: '/e', firefox: '/ff', profile: '/p', headless: true, extra: ['-devtools'] }),
    ).toEqual([
      'run',
      '--source-dir=/e',
      '--firefox=/ff',
      '--firefox-profile=/p',
      '--profile-create-if-missing',
      '--keep-profile-changes',
      '--no-reload',
      '--no-input',
      '--arg=--headless',
      '--arg=-devtools',
    ]);
  });
});
