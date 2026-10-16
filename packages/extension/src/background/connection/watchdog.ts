import type { Alarm, AlarmsApi } from '../browser/api.js';
import type { Connection } from './connection.js';

export const WATCHDOG_ALARM = 'tabctl-watchdog';

/**
 * MV3 service workers are killed when idle; timers die with them. A periodic alarm wakes the worker
 * (which re-runs startup and dials) and nudges a connection stuck in back-off to retry now.
 * The `onAlarm` listener itself is registered synchronously by the entry point (MV3 requirement) and
 * forwards to {@link handleAlarm}.
 */
export class ConnectionWatchdog {
  constructor(
    private readonly alarms: AlarmsApi | undefined,
    private readonly connection: Connection,
    private readonly periodMinutes = 0.5,
  ) {}

  /** Creates the periodic alarm unless it already exists (alarms outlive the worker). */
  async start(): Promise<void> {
    if (!this.alarms) return;
    if (!(await this.alarms.get(WATCHDOG_ALARM))) {
      this.alarms.create(WATCHDOG_ALARM, { periodInMinutes: this.periodMinutes });
    }
  }

  handleAlarm(alarm: Alarm): void {
    if (alarm.name === WATCHDOG_ALARM) this.connection.ensure();
  }
}
