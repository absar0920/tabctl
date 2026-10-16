import { readFileSync } from 'node:fs';

/** The daemon pid from its pid file, if the file exists and is valid. */
export function readPid(path: string): number | undefined {
  try {
    const info = JSON.parse(readFileSync(path, 'utf8')) as { pid?: unknown };
    return typeof info.pid === 'number' ? info.pid : undefined;
  } catch {
    return undefined;
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
