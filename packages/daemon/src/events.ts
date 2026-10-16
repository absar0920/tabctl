import { encodeFrame } from '@tabctl/protocol';
import type { ClientSession, EventFilter } from './connection.js';
import type { Logger } from './logger.js';

export interface EventBus {
  subscribe(session: ClientSession, filter: EventFilter): void;
  /** Drops every subscription of the session (connection closed). */
  unsubscribeAll(session: ClientSession): void;
  /** Fans an event out to matching subscribers; the frame is serialized at most once. */
  publish(event: string, instanceId: string | undefined, data: unknown): void;
  readonly subscriberCount: number;
}

/** Subscribers with more than this many bytes queued miss events instead of growing memory. */
export const MAX_SUBSCRIBER_BUFFER = 8 * 1024 * 1024;

export const matchesEvent = (filter: EventFilter, event: string, instanceId: string | undefined): boolean => {
  if (filter.instanceId !== undefined && filter.instanceId !== instanceId) return false;
  if (filter.patterns.length === 0) return true;
  for (const p of filter.patterns) {
    if (p === event || p === '*' || (p.endsWith('.') && event.startsWith(p))) return true;
  }
  return false;
};

export class FanoutEventBus implements EventBus {
  readonly #subscribers = new Set<ClientSession>();
  readonly #log: Logger;

  constructor(log: Logger) {
    this.#log = log;
  }

  get subscriberCount(): number {
    return this.#subscribers.size;
  }

  subscribe(session: ClientSession, filter: EventFilter): void {
    session.subscriptions.push(filter);
    this.#subscribers.add(session);
  }

  unsubscribeAll(session: ClientSession): void {
    session.subscriptions.length = 0;
    this.#subscribers.delete(session);
  }

  publish(event: string, instanceId: string | undefined, data: unknown): void {
    if (this.#subscribers.size === 0) return;
    let text: string | undefined;
    for (const session of this.#subscribers) {
      if (!session.subscriptions.some((f) => matchesEvent(f, event, instanceId))) continue;
      if (session.conn.bufferedAmount > MAX_SUBSCRIBER_BUFFER) {
        this.#log.warn('dropping event for slow subscriber', { event, conn: session.conn.id });
        continue;
      }
      text ??= encodeFrame(
        instanceId === undefined ? { t: 'evt', event, data } : { t: 'evt', event, instanceId, data },
      );
      session.conn.send(text);
    }
  }
}
