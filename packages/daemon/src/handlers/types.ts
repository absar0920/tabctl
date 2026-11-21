import type { ClientSession } from '../connection.js';

/** Context handed to daemon-executed commands. */
export interface CommandContext {
  /** Instance selector of the request (`--browser`). */
  readonly target: string | undefined;
  /** Named agent group of the request (`--group`); every call made on its behalf uses it too. */
  readonly group: string | undefined;
  /** The client connection that issued the request (absent for internal calls without a client). */
  readonly session: ClientSession | undefined;
  /** Aborted on timeout, client disconnect or daemon shutdown. */
  readonly signal: AbortSignal;
  /** Absolute deadline (Date.now() based) of the request. */
  readonly deadline: number;
  /** True while running as a step of `batch`. */
  readonly inBatch: boolean;
  /** Validates and runs another command (daemon or extension) within the remaining time budget. */
  call(method: string, params?: Record<string, unknown>, options?: { inBatch?: boolean }): Promise<unknown>;
}

// biome-ignore lint/suspicious/noExplicitAny: params were validated against the registry schema.
export type DaemonHandler = (params: any, ctx: CommandContext) => unknown;

/** Wire method → implementation, for every command with `executor: 'daemon'`. */
export type HandlerTable = ReadonlyMap<string, DaemonHandler>;

/** A module contributing daemon command implementations. */
export interface HandlerModule {
  handlers(): Readonly<Record<string, DaemonHandler>>;
}
