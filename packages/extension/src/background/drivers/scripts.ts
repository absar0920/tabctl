import { TabctlError } from '@tabctl/protocol';
import type { BrowserApi, ExecutionWorld, InjectionResult } from '../browser/api.js';
import type { TabAccess } from '../tabs/access.js';

export interface RunOptions {
  /** Default `ISOLATED` (the page cannot tamper with tabctl's helpers there). */
  world?: ExecutionWorld;
  /** Default: the top frame (0). */
  frameId?: number;
  /** Run as soon as possible instead of waiting for the document to be idle. */
  injectImmediately?: boolean;
  /**
   * Undoes the agent's own effects (restoring dialog functions, draining hooks): allowed even when the
   * tab just left agent control or the user paused. Everything else is checked with {@link TabAccess}.
   */
  cleanup?: boolean;
}

/**
 * Runs serializable functions inside a tab via `scripting.executeScript`. This is the portable
 * primitive every page-level feature builds on (both drivers use it for DOM work).
 */
export interface PageScripts {
  run<A extends unknown[], R>(
    tabId: number,
    func: (...args: A) => R,
    args: A,
    options?: RunOptions,
  ): Promise<Awaited<R>>;
}

export class ScriptingPageScripts implements PageScripts {
  constructor(
    private readonly api: BrowserApi,
    private readonly access: TabAccess,
  ) {}

  async run<A extends unknown[], R>(
    tabId: number,
    func: (...args: A) => R,
    args: A,
    options: RunOptions = {},
  ): Promise<Awaited<R>> {
    const scripting = this.api.scripting;
    if (!scripting) {
      throw new TabctlError('E_UNSUPPORTED', 'The scripting API is unavailable in this browser.');
    }
    if (!options.cleanup) this.access.assert(tabId);
    let results: InjectionResult<Awaited<R>>[];
    try {
      results = await scripting.executeScript<A, R>({
        target: { tabId, frameIds: [options.frameId ?? 0] },
        func,
        args,
        world: options.world ?? 'ISOLATED',
        ...(options.injectImmediately ? { injectImmediately: true } : {}),
      });
    } catch (error) {
      throw scriptFailure(error);
    }
    const first = results[0];
    if (!first) throw new TabctlError('E_NAVIGATION', 'The page went away while the script was running.');
    if (first.error !== undefined) throw scriptFailure(first.error);
    return first.result as Awaited<R>;
  }
}

/** Page exceptions become E_SCRIPT_ERROR; access problems keep their mapping (see dispatch/errors). */
export function scriptFailure(error: unknown): Error {
  if (error instanceof TabctlError) return error;
  const message =
    error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error);
  if (/cannot access|cannot be scripted|missing host permission|no tab with|frame with id/i.test(message)) {
    return error instanceof Error ? error : new Error(message);
  }
  return new TabctlError('E_SCRIPT_ERROR', message);
}
