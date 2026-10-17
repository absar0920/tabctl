export interface BackoffOptions {
  /** First retry delay (default 500 ms). */
  baseMs?: number;
  /** Upper bound of the delay before jitter (default 30 s). */
  maxMs?: number;
  /** Growth per attempt (default 2). */
  factor?: number;
}

/**
 * Exponential back-off with "equal jitter": attempt n waits between d/2 and d where
 * d = min(max, base * factor^n). Jitter keeps many extension instances from reconnecting in lockstep
 * after a daemon restart; the d/2 floor keeps the delay meaningful.
 */
export class Backoff {
  readonly #base: number;
  readonly #max: number;
  readonly #factor: number;
  #attempt = 0;

  constructor(
    options: BackoffOptions = {},
    private readonly random: () => number = Math.random,
  ) {
    this.#base = options.baseMs ?? 500;
    this.#max = options.maxMs ?? 30_000;
    this.#factor = options.factor ?? 2;
  }

  /** Number of delays handed out since the last reset. */
  get attempt(): number {
    return this.#attempt;
  }

  /** The next delay; `capMs` lowers the configured maximum for this one (e.g. for a local daemon). */
  next(capMs?: number): number {
    const max = capMs === undefined ? this.#max : Math.min(this.#max, capMs);
    const ceiling = Math.min(max, this.#base * this.#factor ** this.#attempt);
    this.#attempt++;
    const half = ceiling / 2;
    return Math.round(half + this.random() * half);
  }

  reset(): void {
    this.#attempt = 0;
  }
}
