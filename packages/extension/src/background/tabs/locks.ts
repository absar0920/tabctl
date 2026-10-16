import { TabctlError } from '@tabctl/protocol';

export interface TabLockOptions {
  /** Longest wait for the lock (the request's remaining budget); then E_TIMEOUT. */
  timeoutMs: number;
  /** Stops waiting (rejecting with the signal's reason), e.g. on pause. */
  signal?: AbortSignal;
}

/**
 * Serializes commands that act on a tab (SPEC §6.1 "Serialized actions"). An element action locates its
 * target (scrolling it into view and reading viewport coordinates), then dispatches input at those
 * coordinates or into the focused element in separate steps; a concurrent action on the same tab could
 * scroll or move focus in between and make the first one hit something else. Reads stay concurrent.
 */
export interface TabLocks {
  run<T>(tabId: number, action: () => Promise<T>, options: TabLockOptions): Promise<T>;
}

/** FIFO lock per tab: a chain of promises, one link per waiting or running action. */
export class TabActionLocks implements TabLocks {
  readonly #tails = new Map<number, Promise<void>>();

  async run<T>(tabId: number, action: () => Promise<T>, options: TabLockOptions): Promise<T> {
    const previous = this.#tails.get(tabId) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The next action waits for this one *and* everything before it, even when this one gives up.
    const tail = previous.then(() => mine);
    this.#tails.set(tabId, tail);
    // Forget the tab once the whole chain up to this link is done (not when a waiter merely gives up:
    // the action it waited for may still be running).
    void tail.then(() => {
      if (this.#tails.get(tabId) === tail) this.#tails.delete(tabId);
    });
    try {
      await turn(previous, tabId, options);
      return await action();
    } finally {
      release();
    }
  }

  /** Tabs with an action running or queued (diagnostics, tests). */
  busy(tabId: number): boolean {
    return this.#tails.has(tabId);
  }
}

function turn(previous: Promise<void>, tabId: number, { timeoutMs, signal }: TabLockOptions): Promise<void> {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      done();
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      done();
      reject(
        new TabctlError(
          'E_TIMEOUT',
          `Timed out after ${timeoutMs} ms waiting for another command acting on tab ${tabId} to finish.`,
          { hint: 'Actions on one tab run one at a time; wait for the other command, or raise --timeout.' },
        ),
      );
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    void previous.then(() => {
      done();
      resolve();
    });
  });
}
