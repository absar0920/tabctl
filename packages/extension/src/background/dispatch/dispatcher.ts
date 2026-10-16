import {
  type CommandSpec,
  DEFAULT_TIMEOUT_MS,
  errorResponse,
  formatIssues,
  getCommand,
  okResponse,
  type RequestFrame,
  type ResponseFrame,
  TabctlError,
  validate,
} from '@tabctl/protocol';
import type { Logger } from '../../shared/logger.js';
import type { SettingsStore } from '../../shared/settings-store.js';
import type { RequestHandler } from '../connection/connection.js';
import type { ControlState } from '../control.js';
import { dialogOpenError, type PendingDialogs } from '../devtools/pending-dialogs.js';
import type { Environment } from '../env/instance.js';
import { pausedError } from '../tabs/access.js';
import type { TabGuard } from '../tabs/guard.js';
import { toWireError } from './errors.js';
import type { HandlerContext } from './handler.js';
import type { HandlerRegistry } from './registry.js';

/** Responses must reach the daemon before its own timeout fires. */
const SAFETY_MARGIN_MS = 250;

class Context implements HandlerContext {
  constructor(
    readonly method: string,
    readonly requestId: string,
    private readonly tab: number | undefined,
    readonly deadline: number,
    readonly signal: AbortSignal,
  ) {}

  get tabId(): number {
    if (this.tab === undefined) throw new TabctlError('E_INTERNAL', `${this.method} is not tab-scoped.`);
    return this.tab;
  }

  remainingMs(): number {
    return Math.max(0, this.deadline - SAFETY_MARGIN_MS - Date.now());
  }
}

/**
 * Turns daemon requests into handler calls: lookup → validate (with registry defaults) → capability and
 * pause checks → tab guard → handler. Every failure becomes a structured WireError response.
 */
export class Dispatcher implements RequestHandler {
  constructor(
    private readonly registry: HandlerRegistry,
    private readonly guard: TabGuard,
    private readonly control: ControlState,
    private readonly env: Environment,
    private readonly settings: SettingsStore,
    private readonly logger: Logger,
    private readonly dialogs: PendingDialogs,
  ) {}

  async handle(request: RequestFrame): Promise<ResponseFrame> {
    const started = Date.now();
    try {
      const result = await this.#run(request, started);
      this.logger.debug(`${request.method} ok in ${Date.now() - started} ms`);
      return okResponse(request.id, result ?? null);
    } catch (error) {
      const wire = toWireError(error);
      if (wire.code === 'E_INTERNAL') this.logger.error(`${request.method} failed`, error);
      else this.logger.debug(`${request.method} failed: ${wire.code} ${wire.message}`);
      return errorResponse(request.id, wire);
    }
  }

  async #run(request: RequestFrame, started: number): Promise<unknown> {
    const spec = getCommand(request.method);
    if (spec?.executor !== 'extension') {
      throw new TabctlError('E_UNKNOWN_METHOD', `The extension does not execute "${request.method}".`, {
        hint: 'See `tabctl schema` for the list of commands.',
      });
    }
    const handler = this.registry.get(spec.method);
    if (!handler) {
      throw new TabctlError('E_UNSUPPORTED', `${spec.method} is not implemented by this extension version.`, {
        hint: 'Update the tabctl extension (`tabctl extension path`) and reload it.',
      });
    }
    const checked = validate<Record<string, unknown>>(spec.params, request.params ?? {}, { coerce: true });
    if (!checked.ok) {
      throw new TabctlError('E_INVALID_PARAMS', `${spec.method}: ${formatIssues(checked.errors)}`, {
        data: checked.errors,
        hint: `See \`tabctl schema ${spec.method}\`.`,
      });
    }
    this.#checkRequirements(spec);
    if (this.control.isPaused()) throw pausedError();
    // The kill switch also stops commands already running: the response is E_PERMISSION at once, and
    // every further page step of the handler is refused (TabAccess), so loops end at their next step.
    // Likewise a JavaScript dialog opening in the command's tab (the page is blocked): E_DIALOG_OPEN.
    const abort = new AbortController();
    const unsubscribes = [
      this.control.onChange((paused) => {
        if (paused) abort.abort(pausedError());
      }),
    ];
    try {
      const params = checked.value;
      const tabId = spec.tabScoped ? await this.guard.resolve(params.tab as number | undefined) : undefined;
      if (tabId !== undefined && !spec.method.startsWith('dialog.')) {
        unsubscribes.push(
          this.dialogs.onOpen((event) => {
            if (event.tabId === tabId) abort.abort(dialogOpenError(tabId, event.dialog));
          }),
        );
      }
      abort.signal.throwIfAborted();
      const deadline = started + (request.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      const running = Promise.resolve(
        handler(params, new Context(spec.method, request.id, tabId, deadline, abort.signal)),
      );
      return await Promise.race([running, aborted(abort.signal)]);
    } finally {
      for (const unsubscribe of unsubscribes) unsubscribe();
    }
  }

  #checkRequirements(spec: CommandSpec): void {
    for (const capability of spec.requires ?? []) {
      if (!this.env.has(capability)) {
        throw new TabctlError(
          'E_UNSUPPORTED',
          `${spec.method} needs the "${capability}" capability, which ${this.env.browser.name} does not provide.`,
          {
            hint:
              capability === 'debugger' ? 'Use a Chromium-based browser for CDP-only commands.' : undefined,
          },
        );
      }
      if (capability === 'debugger' && this.settings.get().debugger === 'never') {
        throw new TabctlError('E_UNSUPPORTED', `${spec.method} needs the debugger, which is disabled.`, {
          hint: 'Set "Debugger usage" to auto or always in the tabctl extension options.',
        });
      }
    }
  }
}

/** Rejects with the signal's reason once it aborts (never settles otherwise). */
function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}
