import { createHmac, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDaemon, type Daemon } from '@tabctl/daemon';
import {
  decodeFrame,
  encodeFrame,
  extensionProofInput,
  type Frame,
  type HelloFrame,
  type InstanceInfo,
  type RequestFrame,
  TabctlError,
} from '@tabctl/protocol';
import { WebSocket } from 'ws';
import type { Io } from '../src/io.js';
import { type MainOptions, main } from '../src/main.js';

/** In-memory {@link Io}: captures stdout/stderr, serves stdin from a string. */
export class MemoryIo implements Io {
  stdout = '';
  stderr = '';
  stdoutIsTTY: boolean;
  stdinIsTTY: boolean;
  stderrIsTTY = false;
  columns = 120;
  env: Record<string, string | undefined>;
  cwd: string;
  home: string;
  stdin: string;
  #interrupt: (signal: string) => void = () => {};
  readonly #interrupted: Promise<string>;

  constructor(
    options: {
      tty?: boolean;
      stdin?: string;
      env?: Record<string, string | undefined>;
      cwd?: string;
      home?: string;
    } = {},
  ) {
    this.stdoutIsTTY = options.tty ?? false;
    this.stdinIsTTY = options.stdin === undefined;
    this.stdin = options.stdin ?? '';
    this.env = options.env ?? {};
    this.cwd = options.cwd ?? process.cwd();
    this.home = options.home ?? '/nonexistent-home';
    this.#interrupted = new Promise((resolve) => {
      this.#interrupt = resolve;
    });
  }

  out(text: string): void {
    this.stdout += text;
  }

  err(text: string): void {
    this.stderr += text;
  }

  async readStdin(): Promise<string> {
    return this.stdin;
  }

  async flush(): Promise<void> {}

  interrupted(): Promise<string> {
    return this.#interrupted;
  }

  /** Simulates Ctrl-C. */
  interrupt(): void {
    this.#interrupt('SIGINT');
  }

  /** stdout parsed as one JSON document. */
  json<T = { ok: boolean; result?: unknown; error?: { code: string; message: string; hint?: string } }>(): T {
    return JSON.parse(this.stdout) as T;
  }
}

export const instanceInfo = (overrides: Partial<InstanceInfo> = {}): InstanceInfo => ({
  instanceId: 'inst-0001',
  label: 'work',
  browser: { name: 'chrome', version: '156.0', engine: 'chromium' },
  extensionVersion: '0.1.0',
  capabilities: ['tabGroups', 'scripting', 'debugger', 'pageCapture'],
  ...overrides,
});

export type ExtHandler = (req: RequestFrame) => unknown;

/** A browser extension stand-in: dials /ext with an extension Origin and answers requests. */
export class FakeExtension {
  readonly requests: RequestFrame[] = [];
  handler: ExtHandler = () => ({ ok: true });
  readonly #socket: WebSocket;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.on('message', (data) => void this.#onMessage((data as Buffer).toString('utf8')));
  }

  /** Dials /ext and pairs like the real extension (HMAC proof of the daemon's `token`). */
  static async connect(
    url: string,
    token: string,
    info: InstanceInfo = instanceInfo(),
  ): Promise<FakeExtension> {
    const socket = new WebSocket(`${url}/ext`, {
      headers: { Origin: 'chrome-extension://test' },
      perMessageDeflate: false,
    });
    const ext = new FakeExtension(socket);
    const nextFrame = () =>
      new Promise<Frame | undefined>((resolve) => {
        socket.once('message', (data) => resolve(decodeFrame((data as Buffer).toString('utf8'))));
      });
    const challenge = nextFrame();
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });
    const first = await challenge;
    if (first?.t !== 'challenge') throw new Error(`unexpected handshake frame ${JSON.stringify(first)}`);
    const nonce = randomBytes(32).toString('hex');
    const proof = createHmac('sha256', token).update(extensionProofInput(first.nonce, nonce)).digest('hex');
    const welcome = nextFrame();
    const hello: HelloFrame = { t: 'hello', v: 1, role: 'extension', instance: info, nonce, proof };
    socket.send(encodeFrame(hello));
    const second = await welcome;
    if (second?.t !== 'welcome') throw new Error(`unexpected handshake frame ${JSON.stringify(second)}`);
    return ext;
  }

  emit(event: string, data: unknown): void {
    this.#socket.send(encodeFrame({ t: 'evt', event, data }));
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      this.#socket.once('close', () => resolve());
      this.#socket.close();
    });
  }

  async #onMessage(text: string): Promise<void> {
    const frame = decodeFrame(text);
    if (frame?.t !== 'req') return;
    this.requests.push(frame);
    try {
      const result = await this.handler(frame);
      this.#socket.send(encodeFrame({ t: 'res', id: frame.id, ok: true, result }));
    } catch (error) {
      this.#socket.send(
        encodeFrame({ t: 'res', id: frame.id, ok: false, error: TabctlError.from(error).toWire() }),
      );
    }
  }
}

export interface TestEnv {
  daemon: Daemon;
  dir: string;
  /** Environment that points the CLI at this daemon (config dir, URL, token). */
  env: Record<string, string>;
  /** Runs the CLI in-process and returns the exit code and captured output. */
  run(
    argv: string[],
    options?: {
      tty?: boolean;
      stdin?: string;
      cwd?: string;
      home?: string;
      /** Extra environment variables for this run. */
      env?: Record<string, string>;
      onIo?: (io: MemoryIo) => void;
    } & Pick<MainOptions, 'configure'>,
  ): Promise<{ code: number; io: MemoryIo }>;
  cleanup(): Promise<void>;
}

/** A real daemon on a random port with an isolated config dir. */
export async function startEnv(): Promise<TestEnv> {
  const dir = await mkdtemp(join(tmpdir(), 'tabctl-cli-test-'));
  const daemon = await createDaemon({
    port: 0,
    env: {},
    logLevel: 'debug',
    configDir: dir,
    // E_NO_BROWSER at once instead of waiting for a browser to connect to the fresh daemon.
    reconnectGraceMs: 0,
  });
  // A stand-in extension build, so `doctor` and friends do not depend on `pnpm build` having run.
  const extensionDir = join(dir, 'extension');
  for (const target of ['chrome', 'firefox']) {
    await mkdir(join(extensionDir, target), { recursive: true });
    await writeFile(join(extensionDir, target, 'manifest.json'), JSON.stringify({ version: '0.0.0-test' }));
  }
  const env = {
    TABCTL_CONFIG_DIR: dir,
    TABCTL_EXTENSION_DIR: extensionDir,
    TABCTL_URL: daemon.url,
    TABCTL_TOKEN: daemon.token,
    PATH: process.env.PATH ?? '',
  };
  return {
    daemon,
    dir,
    env,
    async run(argv, options = {}) {
      const io = new MemoryIo({ ...options, env: { ...env, ...options.env } });
      options.onIo?.(io);
      const mainOptions: MainOptions = { io };
      if (options.configure) mainOptions.configure = options.configure;
      const code = await main(argv, mainOptions);
      return { code, io };
    },
    async cleanup() {
      await daemon.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export const until = async (test: () => boolean | Promise<boolean>, timeoutMs = 3_000): Promise<void> => {
  const end = Date.now() + timeoutMs;
  while (!(await test())) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 10));
  }
};
