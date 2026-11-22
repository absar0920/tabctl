/**
 * Handler registration pattern
 * ----------------------------
 * Every extension-executed command (registry entries with `executor: 'extension'`) is implemented by a
 * function in a *handler module*: a class whose constructor receives its services (via DI) and which
 * exposes `handlers`, a map of wire method → {@link Handler}. To add a command family:
 *
 *   1. Create `src/background/handlers/<family>.ts` exporting a class implementing {@link HandlerModule}
 *      (use {@link defineHandlers} for typed params) and a token (`token<HandlerModule>('...Handlers')`).
 *   2. Register the class in `src/background/container.ts` and append its token to `HANDLER_MODULE_TOKENS`.
 *
 * The dispatcher does everything generic before a handler runs: method lookup, param validation and
 * defaults (registry schema), capability checks (`requires`), the pause switch, and for tab-scoped
 * commands it resolves `ctx.tabId` through the TabGuard (so handlers never see uncontrolled tabs).
 * Handlers throw {@link TabctlError}s (or let browser errors propagate; they are mapped to codes).
 */

import type { UploadFile } from '@tabctl/protocol';

export interface HandlerContext {
  readonly method: string;
  readonly requestId: string;
  /**
   * The controlled tab to act on. Set for tab-scoped commands (explicit `tab` param or the current tab);
   * reading it in a non-tab-scoped handler throws.
   */
  readonly tabId: number;
  /** Named agent group of the request (`--group`, `TABCTL_GROUP`), if any. */
  readonly group: string | undefined;
  /** `el.upload`: the file contents the daemon read (absent when too large; see `MAX_UPLOAD_BYTES`). */
  readonly files?: readonly UploadFile[];
  /** Absolute time (ms epoch) by which the response must be sent; waits should finish before it. */
  readonly deadline: number;
  /** Milliseconds left until {@link deadline} (minus a small safety margin), never negative. */
  remainingMs(): number;
  /**
   * Aborts when the command can no longer proceed: the user paused agent control (reason E_PERMISSION)
   * or a JavaScript dialog blocks the command's tab (E_DIALOG_OPEN). The dispatcher answers at once;
   * page steps are refused anyway, long waits may also check it.
   */
  readonly signal: AbortSignal;
}

export type Handler<P = Record<string, unknown>, R = unknown> = (
  params: P,
  ctx: HandlerContext,
) => Promise<R> | R;

/** A map of wire methods to handlers. Params are already validated and defaulted. */
export type HandlerMap = Readonly<Record<string, Handler<never>>>;

export interface HandlerModule {
  readonly handlers: HandlerMap;
}

/** Identity helper that keeps each handler's own param type while producing a {@link HandlerMap}. */
export const defineHandlers = <const M extends HandlerMap>(map: M): M => map;
