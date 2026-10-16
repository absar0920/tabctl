/**
 * Identity of the process that owns `daemon.pid` (pure helpers; the I/O lives in daemon and client).
 *
 * A pid alone does not identify a daemon: after a crash, reboot or container restart the recorded pid
 * often belongs to an unrelated live process (or to the new daemon itself), and a pid-only liveness check
 * would then block the daemon and autostart forever. The daemon therefore records its process start
 * time (`/proc/<pid>/stat` field 22 on Linux), which differs for any reused pid.
 */

/** What is known about the process currently running under the recorded pid. */
export interface PidProbe {
  /**
   * A process of this user runs under the pid. One of another user (`kill(pid, 0)` fails with EPERM)
   * cannot be the daemon of our 0700 config dir, and is often invisible in `/proc` (hidepid).
   */
  alive: boolean;
  /** Start time of that process, when the platform tells (Linux). */
  startTime?: string;
  /** Its command line, when readable. */
  cmdline?: string;
}

/** Start time (clock ticks after boot) from the text of `/proc/<pid>/stat`, or undefined. */
export function procStatStartTime(stat: string): string | undefined {
  // The command name (field 2) may contain spaces and parentheses: fields restart after the last ')'.
  const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const value = rest[19];
  return value && /^\d+$/.test(value) ? value : undefined;
}

/**
 * True when the process recorded in the pid file (`owner`) still runs: same start time where both are
 * known, else a command line naming tabctld where readable (pid files of older versions), else the pid
 * being alive.
 */
export function isPidFileOwnerRunning(owner: { startTime?: string }, probe: PidProbe): boolean {
  if (!probe.alive) return false;
  if (owner.startTime !== undefined && probe.startTime !== undefined)
    return owner.startTime === probe.startTime;
  if (probe.cmdline !== undefined) return /tabctld/.test(probe.cmdline);
  return true;
}
