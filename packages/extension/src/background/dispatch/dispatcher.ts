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
  type UploadFile,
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
/**
 * A handler still running this long before the deadline is answered with E_TIMEOUT by the dispatcher
 * itself: after the handlers' own waits (which end {@link SAFETY_MARGIN_MS} before it), before the
 * daemon's bare timeout.
 */
const OVERDUE_MARGIN_MS = SAFETY_MARGIN_MS / 2;

class Context implements HandlerContext {
  constructor(
    readonly method: string,
    readonly requestId: string,
    private readonly tab: number | undefined,
    readonly group: string | undefined,
    readonly deadline: number,
    readonly signal: AbortSignal,
    readonly files: readonly UploadFile[] | undefined,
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
    if (spec.evaluatesCode && !this.settings.get().allowJsEvaluation) {
      throw new TabctlError(
        'E_PERMISSION',
        `${spec.method} runs JavaScript in the page, which is turned off.`,
        {
          hint: 'The user can turn on "Allow JavaScript evaluation" in the tabctl extension options.',
        },
      );
    }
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
      const tabId = spec.tabScoped
        ? await this.guard.resolve(params.tab as number | undefined, request.group)
        : undefined;
      if (tabId !== undefined && !spec.method.startsWith('dialog.')) {
        unsubscribes.push(
          this.dialogs.onOpen((event) => {
            if (event.tabId === tabId) abort.abort(dialogOpenError(tabId, event.dialog));
          }),
        );
      }
      abort.signal.throwIfAborted();
      const budget = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const deadline = started + budget;
      // A handler stuck at its deadline (a page that does not answer) gets an E_TIMEOUT that says why,
      // and its loops stop at their next step.
      const overdue = setTimeout(
        () => abort.abort(this.#overdueError(spec.method, budget, tabId)),
        Math.max(0, deadline - OVERDUE_MARGIN_MS - Date.now()),
      );
      unsubscribes.push(() => clearTimeout(overdue));
      const running = Promise.resolve(
        handler(
          params,
          new Context(spec.method, request.id, tabId, request.group, deadline, abort.signal, request.files),
        ),
      );
      return await Promise.race([running, aborted(abort.signal)]);
    } finally {
      for (const unsubscribe of unsubscribes) unsubscribe();
    }
  }

  #overdueError(method: string, budget: number, tabId: number | undefined): TabctlError {
    const debuggerUsable = this.env.has('debugger') && this.settings.get().debugger !== 'never';
    const hint =
      tabId !== undefined && !debuggerUsable
        ? 'The page may be blocked by an alert/confirm/prompt dialog, which tabctl cannot see without the debugger: set `tabctl dialog policy accept|dismiss` before actions that open one, or close it in the browser. Otherwise raise --timeout.'
        : 'The browser did not answer in time: raise --timeout, or check the tab with `tabctl tab info`.';
    return new TabctlError('E_TIMEOUT', `${method} did not finish within ${budget} ms.`, { hint });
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
