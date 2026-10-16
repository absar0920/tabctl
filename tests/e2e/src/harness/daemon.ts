import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DAEMON_BIN } from './paths.js';
import type { ManagedProcess, ProcessManager } from './processes.js';

export interface DaemonHandle {
  readonly process: ManagedProcess;
  readonly port: number;
  /** `ws://127.0.0.1:<port>` */
  readonly url: string;
  readonly configDir: string;
  readonly logFile: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Starts the real bundled `tabctld` in the foreground on a random port, with its own config dir,
 * and waits until its pid file (the discovery record clients use) names the bound port.
 */
export async function startDaemon(
  processes: ProcessManager,
  configDir: string,
  timeoutMs = 10_000,
): Promise<DaemonHandle> {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const logFile = join(configDir, 'tabctld.stdout.log');
  const proc = processes.spawn(
    'tabctld',
    process.execPath,
    [DAEMON_BIN, '--foreground', '--port', '0', '--config-dir', configDir, '--log-level', 'debug'],
    { logFile },
  );
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.hasExited()) {
      const log = await readFile(logFile, 'utf8').catch(() => '');
      throw new Error(`tabctld exited during startup (${await proc.exited}):\n${log}`);
    }
    const pidFile = await readFile(join(configDir, 'daemon.pid'), 'utf8').catch(() => '');
    if (pidFile) {
      const info = JSON.parse(pidFile) as { pid: number; port: number };
      if (info.pid === proc.pid && info.port > 0) {
        return { process: proc, port: info.port, url: `ws://127.0.0.1:${info.port}`, configDir, logFile };
      }
    }
    await sleep(25);
  }
  throw new Error(`tabctld did not write its pid file within ${timeoutMs} ms`);
}
