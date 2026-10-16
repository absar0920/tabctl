import { readFileSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { ENV, remoteBindError, TabctlError, urlHost } from '@tabctl/protocol';
import type { CliInvocation } from '../argv/parser.js';
import type { DaemonConnector } from '../connector.js';
import type { Io } from '../io.js';
import type { Locations } from '../locations.js';
import type { Outcome, Printer } from '../output/printer.js';
import { readPid } from '../pid.js';
import type { ProcessRunner } from '../process.js';
import { type CliCommandHandler, positionals, stringFlag } from './types.js';

/** `config.json` says a non-loopback bind is wanted although unencrypted. */
function configAllowsInsecureRemote(path: string): boolean {
  try {
    return (JSON.parse(readFileSync(path, 'utf8')) as { insecureRemote?: unknown }).insecureRemote === true;
  } catch {
    return false;
  }
}

/** `tabctl daemon start [--foreground] [--host] [--port] [--log-level] [--insecure-remote]`. */
export class DaemonStartCommand implements CliCommandHandler {
  readonly path = 'daemon start';
  readonly #connector: DaemonConnector;
  readonly #locations: Locations;
  readonly #processes: ProcessRunner;
  readonly #io: Io;

  constructor(connector: DaemonConnector, locations: Locations, processes: ProcessRunner, io: Io) {
    this.#connector = connector;
    this.#locations = locations;
    this.#processes = processes;
    this.#io = io;
  }

  async run(invocation: CliInvocation): Promise<Outcome | undefined> {
    positionals(invocation, 0, 0);
    const host = stringFlag(invocation, 'host');
    const port = stringFlag(invocation, 'port');
    const logLevel = stringFlag(invocation, 'logLevel');
    const insecureRemote = invocation.flags.insecureRemote === true;
    if (port !== undefined && !/^\d+$/.test(port)) {
      throw new TabctlError('E_INVALID_PARAMS', `Invalid --port "${port}"`, {
        hint: '0-65535 (0 = a free port).',
      });
    }
    if (invocation.flags.foreground === true) return this.#foreground(host, port, logLevel, insecureRemote);

    // Fail here rather than with "did not become ready" from a background daemon that refused.
    const refused =
      host === undefined
        ? undefined
        : remoteBindError(host, insecureRemote || configAllowsInsecureRemote(this.#connector.paths().config));
    if (refused) throw refused;

    const env = { ...this.#io.env };
    if (logLevel !== undefined) env[ENV.logLevel] = logLevel;
    const extra: Parameters<DaemonConnector['clientOptions']>[0] = {
      env,
      autostart: true,
      explicitStart: true,
    };
    if (insecureRemote) extra.daemonArgs = ['--insecure-remote'];
    if (host !== undefined || port !== undefined) {
      const current = await this.#connector.endpoint();
      if (current.source === 'pidfile' && port === '0' && (host === undefined || host === current.host)) {
        // Any free port was asked for and this config dir's daemon already has one.
        extra.url = current.url;
      } else {
        extra.url = `ws://${urlHost(host ?? current.host)}:${port ?? current.port}`;
      }
    }
    const { ensureDaemon } = await import('@tabctl/client');
    const { started, endpoint } = await ensureDaemon(this.#connector.clientOptions(extra));
    const pid = readPid(endpoint.paths.pid);
    const url = `ws://${urlHost(endpoint.host)}:${endpoint.port}`;
    return {
      result: { started, url, port: endpoint.port, pid: pid ?? null },
      human: `${started ? 'Daemon started' : 'Daemon already running'} at ${url}${pid === undefined ? '' : ` (pid ${pid})`}`,
    };
  }

  /** Runs tabctld attached to this terminal (for systemd/docker) and exits with its exit code. */
  async #foreground(
    host: string | undefined,
    port: string | undefined,
    logLevel: string | undefined,
    insecureRemote: boolean,
  ): Promise<Outcome | undefined> {
    const entry = this.#locations.daemonEntry() ?? (await import('@tabctl/client')).resolveDaemonEntry();
    const args = [entry, '--foreground'];
    if (host !== undefined) args.push('--host', host);
    if (port !== undefined) args.push('--port', port);
    if (logLevel !== undefined) args.push('--log-level', logLevel);
    if (insecureRemote) args.push('--insecure-remote');
    const child = this.#processes.spawn(process.execPath, args, { stdio: 'inherit', env: this.#io.env });
    void this.#io.interrupted().then((signal) => child.kill(signal as NodeJS.Signals));
    const code = await child.exited;
    return code === 0 || code === null
      ? undefined
      : { result: { exitCode: code }, exitCode: code, human: '' };
  }
}

interface LogRecord {
  ts?: string;
  level?: string;
  msg?: string;
  [key: string]: unknown;
}

/** Pretty form of a JSON log line: `ts LEVEL msg key=value…`. */
export function prettyLogLine(line: string): string {
  let record: LogRecord;
  try {
    record = JSON.parse(line) as LogRecord;
  } catch {
    return line;
  }
  const { ts, level, msg, ...rest } = record;
  const extra = Object.entries(rest)
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' ');
  return `${ts ?? ''} ${(level ?? '').toUpperCase().padEnd(5)} ${msg ?? ''}${extra ? `  ${extra}` : ''}`.trim();
}

/** Last `count` lines of a file, reading backwards in chunks (log files can be 10 MiB). */
export async function tailLines(path: string, count: number): Promise<{ lines: string[]; size: number }> {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    if (count <= 0) return { lines: [], size };
    const chunk = 64 * 1024;
    let position = size;
    let text = '';
    while (position > 0) {
      const length = Math.min(chunk, position);
      position -= length;
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, position);
      text = buffer.toString('utf8') + text;
      if (text.split('\n').length > count + 1) break;
    }
    const lines = text.split('\n').filter((l) => l !== '');
    return { lines: lines.slice(-count), size };
  } finally {
    await handle.close();
  }
}

/** `tabctl daemon logs [-f] [-n <lines>]`. */
export class DaemonLogsCommand implements CliCommandHandler {
  readonly path = 'daemon logs';
  readonly #connector: DaemonConnector;
  readonly #printer: Printer;
  readonly #io: Io;

  constructor(connector: DaemonConnector, printer: Printer, io: Io) {
    this.#connector = connector;
    this.#printer = printer;
    this.#io = io;
  }

  async run(invocation: CliInvocation): Promise<Outcome | undefined> {
    positionals(invocation, 0, 0);
    const count = Number(stringFlag(invocation, 'lines') ?? 100);
    if (!Number.isInteger(count) || count < 0) {
      throw new TabctlError('E_INVALID_PARAMS', '--lines must be a non-negative integer');
    }
    const path = this.#connector.paths().log;
    let tail: { lines: string[]; size: number };
    try {
      tail = await tailLines(path, count);
    } catch {
      throw new TabctlError('E_DAEMON_UNAVAILABLE', `No daemon log at ${path}`, {
        hint: 'The daemon has not run with this config dir yet (or logs with --log-level silent).',
      });
    }
    const follow = invocation.flags.follow === true;
    const { mode, explicitJson } = this.#printer.options;
    if (explicitJson && !follow) {
      const records = tail.lines.map((l) => {
        try {
          return JSON.parse(l) as unknown;
        } catch {
          return { msg: l };
        }
      });
      return { result: { path, lines: records } };
    }
    const pretty = mode === 'human';
    const emit = (line: string) => this.#io.out(`${pretty ? prettyLogLine(line) : line}\n`);
    tail.lines.forEach(emit);
    if (follow) await this.#follow(path, tail.size, emit);
    return undefined;
  }

  async #follow(path: string, start: number, emit: (line: string) => void): Promise<void> {
    let offset = start;
    let partial = '';
    let stopped = false;
    void this.#io.interrupted().then(() => {
      stopped = true;
    });
    while (!stopped) {
      await new Promise((r) => setTimeout(r, 250));
      const size = await stat(path).then(
        (s) => s.size,
        () => 0,
      );
      if (size < offset) offset = 0; // rotated or truncated
      if (size === offset) continue;
      const handle = await open(path, 'r');
      try {
        const buffer = Buffer.alloc(size - offset);
        await handle.read(buffer, 0, buffer.length, offset);
        offset = size;
        const lines = (partial + buffer.toString('utf8')).split('\n');
        partial = lines.pop() ?? '';
        lines.filter((l) => l !== '').forEach(emit);
      } finally {
        await handle.close();
      }
    }
  }
}
