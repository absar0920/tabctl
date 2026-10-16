import type { EventFrame } from '@tabctl/protocol';

/** Buffered events kept per stream before the oldest are dropped (consumer too slow). */
const MAX_QUEUE = 10_000;

/** True if the event matches one of the patterns (exact name, `prefix.`, `*`; empty = everything). */
export const eventMatches = (patterns: readonly string[], event: string): boolean =>
  patterns.length === 0 ||
  patterns.some((p) => p === '*' || p === event || (p.endsWith('.') && event.startsWith(p)));

/**
 * An async-iterable stream of events from the daemon. Ends when closed or when the connection
 * drops; `for await` loops can `break` to close it.
 */
export class EventStream implements AsyncIterableIterator<EventFrame> {
  readonly patterns: readonly string[];
  #instanceId: string | undefined;
  /** Number of events dropped because the consumer fell behind. */
  dropped = 0;
  readonly #queue: EventFrame[] = [];
  #waiter: ((result: IteratorResult<EventFrame>) => void) | undefined;
  #done = false;
  readonly #onClose: (stream: EventStream) => void;

  constructor(
    patterns: readonly string[],
    instanceId: string | undefined,
    onClose: (stream: EventStream) => void,
  ) {
    this.patterns = patterns;
    this.#instanceId = instanceId;
    this.#onClose = onClose;
  }

  /** The browser instance this stream is limited to (the subscription's `target`), if any. */
  get instanceId(): string | undefined {
    return this.#instanceId;
  }

  get closed(): boolean {
    return this.#done;
  }

  /**
   * @internal Limits the stream to one instance once the subscription answered (events can arrive in
   * the same read as that answer, so the stream exists, and buffers, before it). Drops buffered events
   * of other instances.
   */
  bind(instanceId: string | undefined): void {
    this.#instanceId = instanceId;
    if (instanceId === undefined) return;
    const kept = this.#queue.filter((frame) => frame.instanceId === instanceId);
    this.#queue.splice(0, this.#queue.length, ...kept);
  }

  /** @internal Called by the client for every event frame. */
  push(frame: EventFrame): void {
    if (this.#done) return;
    if (this.#instanceId !== undefined && frame.instanceId !== this.#instanceId) return;
    if (!eventMatches(this.patterns, frame.event)) return;
    if (this.#waiter) {
      const waiter = this.#waiter;
      this.#waiter = undefined;
      waiter({ value: frame, done: false });
      return;
    }
    if (this.#queue.length >= MAX_QUEUE) {
      this.#queue.shift();
      this.dropped++;
    }
    this.#queue.push(frame);
  }

  next(): Promise<IteratorResult<EventFrame>> {
    const value = this.#queue.shift();
    if (value) return Promise.resolve({ value, done: false });
    if (this.#done) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => {
      this.#waiter = resolve;
    });
  }

  /** Stops the stream and discards buffered events; pending `next()` calls resolve as done. */
  close(): void {
    this.#queue.length = 0;
    this.end();
  }

  /** @internal Ends the stream (connection closed) but still delivers already buffered events. */
  end(): void {
    if (this.#done) return;
    this.#done = true;
    const waiter = this.#waiter;
    this.#waiter = undefined;
    waiter?.({ value: undefined, done: true });
    this.#onClose(this);
  }

  return(): Promise<IteratorResult<EventFrame>> {
    this.close();
    return Promise.resolve({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<EventFrame> {
    return this;
  }
}
