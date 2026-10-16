import { TabctlError } from '@tabctl/protocol';

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface PollOptions {
  timeoutMs: number;
  /** Delay between attempts (ms); a function gets the attempt number (0-based). */
  intervalMs: number | ((attempt: number) => number);
  /** Error message (E_TIMEOUT) when the budget runs out. */
  what: string;
  /** Stops polling (rejecting with the signal's reason), e.g. when the user pauses agent control. */
  signal?: AbortSignal;
}

/**
 * Calls `attempt` until it returns a value other than `undefined`, or throws E_TIMEOUT. Errors thrown by
 * `attempt` propagate immediately. Polling runs in the service worker, whose timers are not throttled
 * like those of background tabs.
 */
export async function poll<T>(
  attempt: () => Promise<T | undefined>,
  options: PollOptions,
): Promise<{ value: T; waitedMs: number }> {
  const started = Date.now();
  for (let i = 0; ; i++) {
    options.signal?.throwIfAborted();
    const value = await attempt();
    const waitedMs = Date.now() - started;
    if (value !== undefined) return { value, waitedMs };
    const interval = typeof options.intervalMs === 'function' ? options.intervalMs(i) : options.intervalMs;
    if (waitedMs + interval > options.timeoutMs) {
      throw new TabctlError(
        'E_TIMEOUT',
        `Timed out after ${options.timeoutMs} ms waiting for ${options.what}.`,
        {
          hint: 'Increase --timeout-ms, or check the condition with `tabctl map` / `tabctl text`.',
        },
      );
    }
    await sleep(interval);
  }
}

/** Fast first retries, then a steady 100 ms. */
export const backoffInterval = (attempt: number): number => (attempt < 2 ? 25 : attempt < 6 ? 50 : 100);

/** Errors worth retrying inside a wait loop: the document was replaced while a page script ran. */
export const isTransientPageError = (error: unknown): boolean =>
  error instanceof TabctlError && error.code === 'E_NAVIGATION';

/** Runs a page call, mapping transient navigation errors to `undefined` ("not yet"). */
export async function unlessNavigating<T>(call: () => Promise<T>): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    if (isTransientPageError(error)) return undefined;
    throw error;
  }
}
