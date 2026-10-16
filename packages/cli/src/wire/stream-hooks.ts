import { unlinkSync } from 'node:fs';
import { MAX_TIMEOUT_MS, TabctlError } from '@tabctl/protocol';
import type { DaemonConnector } from '../connector.js';
import type { Io } from '../io.js';
import type { Outcome, Printer } from '../output/printer.js';
import { isAlive, readPidInfo } from '../pid.js';
import type { CommandHook, WireContext } from './types.js';

/**
 * `tabctl events [names…] [-f]`: prints NDJSON `{event, instanceId, data}` lines. Without `--follow`
 * it exits after the first matching event (`--timeout` bounds the wait); with it, it streams until
 * Ctrl-C or until the daemon goes away.
 */
export class EventsHook implements CommandHook {
  readonly #connector: DaemonConnector;
  readonly #printer: Printer;
  readonly #io: Io;

  constructor(connector: DaemonConnector, printer: Printer, io: Io) {
    this.#connector = connector;
    this.#printer = printer;
    this.#io = io;
  }

  async execute(ctx: WireContext): Promise<Outcome | undefined> {
    const client = await this.#connector.connect();
    const patterns = (ctx.params.events as string[] | undefined) ?? [];
    const stream = await client.subscribe(
      patterns,
      ctx.call.target === undefined ? {} : { target: ctx.call.target },
    );
    const follow = ctx.flags.follow === true;
    this.#printer.note(
      `Listening for ${patterns.length > 0 ? patterns.join(', ') : 'all events'}${follow ? ' (Ctrl-C to stop)' : ''}…`,
    );
    let timer: NodeJS.Timeout | undefined;
    let timedOut = false;
    if (!follow && ctx.call.timeoutMs !== undefined) {
      timer = setTimeout(
        () => {
          timedOut = true;
          stream.close();
        },
        Math.min(ctx.call.timeoutMs, MAX_TIMEOUT_MS),
      );
    }
    void this.#io.interrupted().then(() => stream.close());
    let received = 0;
    try {
      for await (const frame of stream) {
        received++;
        const line: Record<string, unknown> = { event: frame.event };
        if (frame.instanceId !== undefined) line.instanceId = frame.instanceId;
        line.data = frame.data;
        this.#printer.ndjson(line);
        if (!follow) break;
      }
    } finally {
      clearTimeout(timer);
    }
    if (timedOut) {
      throw new TabctlError('E_TIMEOUT', `No matching event within ${ctx.call.timeoutMs} ms`);
    }
    if (client.isClosed && (follow || received === 0)) {
      throw new TabctlError('E_DAEMON_UNAVAILABLE', 'The daemon connection closed');
    }
    return undefined;
  }
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * `tabctl daemon stop`: never auto-starts a daemon just to stop it, and waits (up to 3 s) until the
 * process has exited so a following `daemon start` does not race the old one.
 */
export class DaemonStopHook implements CommandHook {
  readonly #connector: DaemonConnector;

  constructor(connector: DaemonConnector) {
    this.#connector = connector;
  }

  async execute(ctx: WireContext): Promise<Outcome> {
    const method = ctx.command.method;
    let client: Awaited<ReturnType<DaemonConnector['connect']>>;
    try {
      client = await this.#connector.connect({ autostart: false });
    } catch (error) {
      if (error instanceof TabctlError && error.code === 'E_DAEMON_UNAVAILABLE') {
        const stale = await this.#removeStalePidFile();
        return {
          result: { stopping: false, running: false, ...(stale ? { removedStalePidFile: stale } : {}) },
          method,
          human: `The daemon is not running.${stale ? ` Removed the stale ${stale}.` : ''}`,
        };
      }
      throw error;
    }
    // The pid comes from the daemon this connection reached (--daemon-url may name another one than
    // this config dir's pid file); only a daemon on this machine has a process to wait for.
    const answer = (await client.call(method, {}, ctx.call)) as { pid?: unknown };
    const pid = typeof answer.pid === 'number' ? answer.pid : undefined;
    await Promise.race([client.closed, delay(3_000)]);
    if (pid !== undefined && client.endpoint?.local === true) {
      const deadline = Date.now() + 3_000;
      while (isAlive(pid) && Date.now() < deadline) await delay(25);
    }
    const result: Record<string, unknown> = { stopping: true };
    if (pid !== undefined) result.pid = pid;
    return { result, method, human: `Daemon stopped${pid === undefined ? '' : ` (pid ${pid})`}.` };
  }

  /**
   * A pid file whose process is gone, or is not the daemon that wrote it (pid reused), would only
   * mislead discovery: remove it. Returns its path when removed.
   */
  async #removeStalePidFile(): Promise<string | undefined> {
    const path = this.#connector.paths().pid;
    const info = readPidInfo(path);
    if (!info) return undefined;
    const { isPidFileDaemonRunning } = await import('@tabctl/client');
    if (isPidFileDaemonRunning(info)) return undefined;
    try {
      unlinkSync(path);
      return path;
    } catch {
      return undefined;
    }
  }
}
