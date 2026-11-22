import {
  batchStepParams,
  COMMANDS,
  type CommandSpec,
  canonicalMethod,
  decodeFrame,
  encodeFrame,
  errorResponse,
  formatIssues,
  getCommand,
  MAX_TIMEOUT_MS,
  methodFromToolName,
  okResponse,
  type RequestFrame,
  TabctlError,
  validate,
  type WireError,
} from '@tabctl/protocol';
import type { Cancelable, ClientSession, ExtensionSession } from './connection.js';
import type { CommandContext, HandlerTable } from './handlers/types.js';
import type { InstanceRegistry } from './instances.js';
import type { Logger } from './logger.js';
import { closest } from './suggest.js';
import { readUploadFiles } from './upload-files.js';

/** Extra time granted over a command's own `timeoutMs`/`ms` param so its own error wins. */
const TIMEOUT_MARGIN_MS = 1_000;
/** The command whose files the daemon reads and sends along (see {@link readUploadFiles}). */
const UPLOAD_METHOD = 'el.upload';
/** Frame fields the daemon adds to a request it forwards to an extension. */
type ForwardExtra = Pick<RequestFrame, 'files'>;
/**
 * Daemon commands are aborted (`ctx.signal`) at their deadline and get this long to answer with what
 * they have (a batch returns the results of the steps that ran) before a bare E_TIMEOUT is sent.
 */
export const JOB_ABORT_GRACE_MS = 250;
/** Responses at least this large are forwarded without being parsed (SPEC §9). */
export const FAST_PATH_MIN_BYTES = 16 * 1024;
const RES_PREFIX = '{"t":"res","id":"';

const METHOD_NAMES = COMMANDS.map((c) => c.method);

/**
 * How long after the daemon starts a request that finds no matching browser waits for one to connect.
 * A freshly (auto)started daemon has no browsers yet: extensions find it on their next dial (every
 * ≤ 2 s for a local daemon, plus up to 5 s Chromium throttling of failing WebSocket connects), so the
 * first command after a restart works instead of failing with E_NO_BROWSER.
 */
export const RECONNECT_GRACE_MS = 8_000;

export interface RouterOptions {
  defaultTimeoutMs: number;
  /** When the daemon started (epoch ms); the reconnect grace counts from here. Default: construction. */
  startedAt?: number;
  /** Default {@link RECONNECT_GRACE_MS}; 0 disables the wait. */
  reconnectGraceMs?: number;
}

/** Where the response of a forwarded request goes. */
type Sink =
  | { kind: 'client'; session: ClientSession; clientId: string }
  | { kind: 'promise'; resolve: (value: unknown) => void; reject: (error: TabctlError) => void };

interface PendingEntry extends Cancelable {
  readonly id: string;
  readonly ext: ExtensionSession;
  readonly method: string;
  readonly sink: Sink;
  timer: NodeJS.Timeout | undefined;
}

interface Job extends Cancelable {
  fail(error: TabctlError): void;
}

export interface Router {
  /** Handles a request frame from a client; always produces exactly one response (unless the client leaves). */
  handleClientRequest(session: ClientSession, frame: RequestFrame): void;
  /** Handles a `res` frame (raw text) from an extension. */
  handleExtensionResponse(session: ExtensionSession, text: string): void;
  /** Fails everything pending on that instance with E_BROWSER_DISCONNECTED. */
  extensionClosed(session: ExtensionSession): void;
  /** Abandons everything in flight for that client. */
  clientClosed(session: ClientSession): void;
  /** Fails every pending request (daemon shutdown). */
  failAll(error: TabctlError): void;
  /** Number of requests waiting for an extension. */
  readonly pendingCount: number;
}

export class DefaultRouter implements Router {
  readonly #pending = new Map<string, PendingEntry>();
  readonly #jobs = new Set<Job>();
  readonly #instances: InstanceRegistry;
  readonly #handlers: HandlerTable;
  readonly #log: Logger;
  readonly #defaultTimeoutMs: number;
  readonly #graceEndsAt: number;
  #seq = 0;

  constructor(instances: InstanceRegistry, handlers: HandlerTable, log: Logger, options: RouterOptions) {
    this.#instances = instances;
    this.#handlers = handlers;
    this.#log = log;
    this.#defaultTimeoutMs = options.defaultTimeoutMs;
    this.#graceEndsAt = (options.startedAt ?? Date.now()) + (options.reconnectGraceMs ?? RECONNECT_GRACE_MS);
  }

  get pendingCount(): number {
    return this.#pending.size;
  }

  handleClientRequest(session: ClientSession, frame: RequestFrame): void {
    const clientId = frame.id;
    if (this.#log.enabled('debug')) {
      this.#log.debug('request', {
        conn: session.conn.id,
        id: clientId,
        method: frame.method,
        target: frame.target,
        group: frame.group,
      });
    }
    let spec: CommandSpec;
    let params: Record<string, unknown>;
    let timeoutMs: number;
    try {
      spec = this.#lookup(frame.method);
      params = this.#validate(spec, frame.params);
      timeoutMs = this.#timeoutFor(spec, params, frame.timeoutMs);
      if (spec.executor === 'extension') {
        if (spec.method === UPLOAD_METHOD) {
          // The files are read first (an async step): this request is answered from there.
          this.#withUploadFiles(params).then(
            (extra) => this.#routeToExtension(session, clientId, spec, params, frame, timeoutMs, extra),
            (error: unknown) =>
              session.conn.send(encodeFrame(errorResponse(clientId, this.#toWire(error, frame.method)))),
          );
          return;
        }
        this.#routeToExtension(session, clientId, spec, params, frame, timeoutMs, {});
        return;
      }
    } catch (error) {
      session.conn.send(encodeFrame(errorResponse(clientId, this.#toWire(error, frame.method))));
      return;
    }
    this.#runClientJob(session, clientId, spec, params, frame.target, timeoutMs, frame.group);
  }

  #routeToExtension(
    session: ClientSession,
    clientId: string,
    spec: CommandSpec,
    params: Record<string, unknown>,
    frame: RequestFrame,
    timeoutMs: number,
    extra: ForwardExtra,
  ): void {
    let ext: ExtensionSession;
    try {
      ext = this.#selectFor(spec, frame.target);
    } catch (error) {
      if (!this.#mayWait(error)) {
        session.conn.send(encodeFrame(errorResponse(clientId, this.#toWire(error, frame.method))));
        return;
      }
      this.#parkUntilInstance(session, clientId, spec, params, frame.target, timeoutMs, frame.group, extra);
      return;
    }
    this.#forward(
      ext,
      spec.method,
      params,
      timeoutMs,
      { kind: 'client', session, clientId },
      frame.group,
      extra,
    );
  }

  /** `el.upload`: the file contents, for an extension that sets them without the debugger. */
  async #withUploadFiles(params: Record<string, unknown>): Promise<ForwardExtra> {
    const paths = Array.isArray(params.files) ? params.files.filter((f) => typeof f === 'string') : [];
    const files = await readUploadFiles(paths);
    return files ? { files } : {};
  }

  /** E_NO_BROWSER while the daemon is young: the browser is probably about to (re)connect. */
  #mayWait(error: unknown): boolean {
    return error instanceof TabctlError && error.code === 'E_NO_BROWSER' && Date.now() < this.#graceEndsAt;
  }

  /**
   * Holds an extension request that found no browser until a matching instance connects, the reconnect
   * grace ends or its own budget runs out, then routes it (or answers with the selection error).
   */
  #parkUntilInstance(
    session: ClientSession,
    clientId: string,
    spec: CommandSpec,
    params: Record<string, unknown>,
    target: string | undefined,
    timeoutMs: number,
    group: string | undefined,
    extra: ForwardExtra,
  ): void {
    const deadline = Date.now() + timeoutMs;
    let timer: NodeJS.Timeout | undefined;
    let unsubscribe = () => {};
    const finish = () => {
      clearTimeout(timer);
      unsubscribe();
      session.inflight.delete(job);
      this.#jobs.delete(job);
    };
    const job: Job = {
      cancel: finish,
      fail: (error) => {
        finish();
        session.conn.send(encodeFrame(errorResponse(clientId, error.toWire())));
      },
    };
    const attempt = (final: boolean) => {
      let ext: ExtensionSession;
      try {
        ext = this.#selectFor(spec, target);
      } catch (error) {
        if (!final && this.#mayWait(error)) return; // not the instance this request wants: keep waiting
        finish();
        session.conn.send(encodeFrame(errorResponse(clientId, this.#toWire(error, spec.method))));
        return;
      }
      finish();
      const left = deadline - Date.now();
      if (left <= 0) {
        session.conn.send(
          encodeFrame(
            errorResponse(clientId, new TabctlError('E_TIMEOUT', `${spec.method} timed out`).toWire()),
          ),
        );
        return;
      }
      this.#forward(ext, spec.method, params, left, { kind: 'client', session, clientId }, group, extra);
    };
    // The hub sends `welcome` after registering an instance: route on the next turn, behind it.
    unsubscribe = this.#instances.onAdded(() => setImmediate(() => this.#jobs.has(job) && attempt(false)));
    timer = setTimeout(() => attempt(true), Math.max(0, Math.min(this.#graceEndsAt, deadline) - Date.now()));
    session.inflight.add(job);
    this.#jobs.add(job);
    if (this.#log.enabled('debug')) {
      this.#log.debug('waiting for a browser to connect', { id: clientId, method: spec.method, target });
    }
  }

  handleExtensionResponse(session: ExtensionSession, text: string): void {
    if (text.length >= FAST_PATH_MIN_BYTES && text.startsWith(RES_PREFIX)) {
      const end = text.indexOf('"', RES_PREFIX.length);
      const entry = end === -1 ? undefined : this.#pending.get(text.slice(RES_PREFIX.length, end));
      if (entry && entry.ext === session && entry.sink.kind === 'client') {
        const { session: client, clientId } = entry.sink;
        this.#release(entry);
        // Rewrite only the id; the (possibly huge) result is passed through untouched.
        client.conn.send(`{"t":"res","id":${JSON.stringify(clientId)}${text.slice(end + 1)}`);
        return;
      }
    }
    const frame = decodeFrame(text);
    if (frame?.t !== 'res') {
      this.#log.warn('malformed response from extension', {
        instanceId: session.info.instanceId,
        sample: text.slice(0, 200),
      });
      return;
    }
    const entry = this.#pending.get(frame.id);
    if (!entry || entry.ext !== session) {
      this.#log.debug('late or unknown response dropped', { id: frame.id });
      return;
    }
    this.#settle(entry, frame.ok ? { ok: true, result: frame.result } : { ok: false, error: frame.error });
  }

  extensionClosed(session: ExtensionSession): void {
    if (session.pending.size === 0) return;
    const error = new TabctlError(
      'E_BROWSER_DISCONNECTED',
      `Browser instance "${session.info.label}" (${session.info.instanceId}) disconnected`,
      { hint: 'The browser or its extension went away; retry once it reconnects (`tabctl browsers`).' },
    ).toWire();
    for (const id of [...session.pending]) {
      const entry = this.#pending.get(id);
      if (entry) this.#settle(entry, { ok: false, error });
    }
  }

  clientClosed(session: ClientSession): void {
    for (const item of [...session.inflight]) item.cancel();
    session.inflight.clear();
  }

  failAll(error: TabctlError): void {
    const wire = error.toWire();
    for (const entry of [...this.#pending.values()]) this.#settle(entry, { ok: false, error: wire });
    for (const job of [...this.#jobs]) job.fail(error);
  }

  // ---------------------------------------------------------------------------------------------

  #lookup(method: string): CommandSpec {
    const spec = getCommand(method);
    if (spec) return spec;
    const suggestion = methodFromToolName(method) ?? closest(method, METHOD_NAMES);
    throw new TabctlError('E_UNKNOWN_METHOD', `Unknown method "${method}"`, {
      hint: suggestion ? `Did you mean "${suggestion}"? See \`tabctl schema\`.` : 'See `tabctl schema`.',
    });
  }

  #validate(spec: CommandSpec, params: object | undefined): Record<string, unknown> {
    const result = validate<Record<string, unknown>>(spec.params, params ?? {});
    if (result.ok) return result.value;
    throw new TabctlError('E_INVALID_PARAMS', `${spec.method}: ${formatIssues(result.errors)}`, {
      hint: `See \`tabctl schema ${spec.method}\`.`,
      data: { errors: result.errors },
    });
  }

  /**
   * Explicit request timeouts win. Otherwise the default, stretched so that commands with their own
   * wait budget (`timeoutMs` param, `wait.time` ms) fail with their own error first. A batch gets the
   * sum of its steps' own budgets: its steps share one budget, and each must be able to use its own.
   */
  #timeoutFor(spec: CommandSpec, params: Record<string, unknown>, requested: number | undefined): number {
    if (requested !== undefined) return Math.min(Math.max(1, Math.floor(requested)), MAX_TIMEOUT_MS);
    const wanted = spec.method === 'batch' ? this.#batchBudget(params.steps) : ownBudget(params);
    return Math.min(Math.max(this.#defaultTimeoutMs, wanted), MAX_TIMEOUT_MS);
  }

  /** Sum of the steps' own budgets, with their defaults applied (e.g. the 5 s auto-wait of el.click). */
  #batchBudget(steps: unknown): number {
    if (!Array.isArray(steps)) return 0;
    let total = 0;
    for (const step of steps as { method?: unknown; params?: unknown }[]) {
      const spec = typeof step?.method === 'string' ? getCommand(canonicalMethod(step.method)) : undefined;
      if (!spec) continue;
      let raw: object = {};
      try {
        raw = batchStepParams(step.params) ?? {};
      } catch {
        // A malformed step fails when it runs; it adds no budget.
      }
      const checked = validate<Record<string, unknown>>(spec.params, raw);
      total += ownBudget(checked.ok ? checked.value : (raw as Record<string, unknown>));
    }
    return total;
  }

  /** {@link #selectFor} for daemon-side calls, waiting out the reconnect grace like client requests. */
  async #selectWaiting(spec: CommandSpec, ctx: CommandContext): Promise<ExtensionSession> {
    for (;;) {
      try {
        return this.#selectFor(spec, ctx.target);
      } catch (error) {
        const waitMs = Math.min(this.#graceEndsAt, ctx.deadline) - Date.now();
        if (!this.#mayWait(error) || waitMs <= 0 || ctx.signal.aborted) throw error;
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            unsubscribe();
            ctx.signal.removeEventListener('abort', done);
            resolve();
          };
          const timer = setTimeout(done, waitMs);
          const unsubscribe = this.#instances.onAdded(() => setImmediate(done));
          ctx.signal.addEventListener('abort', done, { once: true });
        });
      }
    }
  }

  #selectFor(spec: CommandSpec, target: string | undefined): ExtensionSession {
    const ext = this.#instances.select(target);
    if (spec.requires) {
      const missing = spec.requires.filter((c) => !ext.info.capabilities.includes(c));
      if (missing.length > 0) {
        throw new TabctlError(
          'E_UNSUPPORTED',
          `${spec.method} needs ${missing.join(', ')}, which ${ext.info.browser.name} ("${ext.info.label}") does not provide`,
          { hint: 'Use a Chromium-based browser for this command (--browser).', data: { missing } },
        );
      }
    }
    return ext;
  }

  #forward(
    ext: ExtensionSession,
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    sink: Sink,
    group?: string,
    extra: ForwardExtra = {},
  ): PendingEntry {
    const id = (++this.#seq).toString(36);
    const entry: PendingEntry = {
      id,
      ext,
      method,
      sink,
      timer: undefined,
      cancel: () => this.#release(entry),
    };
    entry.timer = setTimeout(() => {
      this.#settle(entry, {
        ok: false,
        error: new TabctlError('E_TIMEOUT', `${method} timed out after ${timeoutMs} ms`, {
          hint: 'Increase --timeout, or check the page/browser state (`tabctl tab info`).',
        }).toWire(),
      });
    }, timeoutMs);
    this.#pending.set(id, entry);
    ext.pending.add(id);
    if (sink.kind === 'client') sink.session.inflight.add(entry);
    ext.conn.send(
      encodeFrame({ t: 'req', id, method, params, timeoutMs, ...(group ? { group } : {}), ...extra }),
    );
    return entry;
  }

  /** Removes the entry from every index. Returns false if it was already settled. */
  #release(entry: PendingEntry): boolean {
    if (!this.#pending.delete(entry.id)) return false;
    clearTimeout(entry.timer);
    entry.ext.pending.delete(entry.id);
    if (entry.sink.kind === 'client') entry.sink.session.inflight.delete(entry);
    return true;
  }

  #settle(
    entry: PendingEntry,
    outcome: { ok: true; result: unknown } | { ok: false; error: WireError },
  ): void {
    if (!this.#release(entry)) return;
    const { sink } = entry;
    if (sink.kind === 'client') {
      sink.session.conn.send(
        encodeFrame(
          outcome.ok
            ? okResponse(sink.clientId, outcome.result)
            : errorResponse(sink.clientId, outcome.error),
        ),
      );
    } else if (outcome.ok) {
      sink.resolve(outcome.result);
    } else {
      sink.reject(TabctlError.fromWire(outcome.error));
    }
  }

  #runClientJob(
    session: ClientSession,
    clientId: string,
    spec: CommandSpec,
    params: Record<string, unknown>,
    target: string | undefined,
    timeoutMs: number,
    group: string | undefined,
  ): void {
    const controller = new AbortController();
    let done = false;
    const finish = (frame: string | undefined): void => {
      if (done) return;
      done = true;
      clearTimeout(deadlineTimer);
      clearTimeout(timer);
      session.inflight.delete(job);
      this.#jobs.delete(job);
      if (frame !== undefined) session.conn.send(frame);
    };
    const job: Job = {
      cancel: () => {
        controller.abort(new TabctlError('E_INTERNAL', 'Client disconnected'));
        finish(undefined);
      },
      fail: (error) => {
        controller.abort(error);
        finish(encodeFrame(errorResponse(clientId, error.toWire())));
      },
    };
    const timedOut = () => new TabctlError('E_TIMEOUT', `${spec.method} timed out after ${timeoutMs} ms`);
    // At the deadline the handler is aborted and may still answer (a batch with its partial results);
    // one that does not gets a bare E_TIMEOUT shortly after.
    const deadlineTimer = setTimeout(() => controller.abort(timedOut()), timeoutMs);
    const timer = setTimeout(
      () => job.fail(timedOut()),
      Math.min(timeoutMs + JOB_ABORT_GRACE_MS, MAX_TIMEOUT_MS),
    );
    session.inflight.add(job);
    this.#jobs.add(job);
    const ctx = this.#context(target, group, session, controller.signal, Date.now() + timeoutMs, false);
    this.#runHandler(spec, params, ctx).then(
      (result) => finish(encodeFrame(okResponse(clientId, result))),
      (error: unknown) => finish(encodeFrame(errorResponse(clientId, this.#toWire(error, spec.method)))),
    );
  }

  #context(
    target: string | undefined,
    group: string | undefined,
    session: ClientSession | undefined,
    signal: AbortSignal,
    deadline: number,
    inBatch: boolean,
  ): CommandContext {
    return {
      target,
      group,
      session,
      signal,
      deadline,
      inBatch,
      call: (method, params, options) =>
        this.#call(
          method,
          params,
          this.#context(target, group, session, signal, deadline, options?.inBatch ?? inBatch),
        ),
    };
  }

  /** Internal call on behalf of a daemon command (batch steps, script.exec). */
  async #call(
    method: string,
    rawParams: Record<string, unknown> | undefined,
    ctx: CommandContext,
  ): Promise<unknown> {
    if (ctx.signal.aborted) throw TabctlError.from(ctx.signal.reason);
    const spec = this.#lookup(method);
    const params = this.#validate(spec, rawParams);
    const remaining = ctx.deadline - Date.now();
    if (remaining <= 0) throw new TabctlError('E_TIMEOUT', `${method}: request deadline exceeded`);
    if (spec.executor === 'daemon') return this.#runHandler(spec, params, ctx);
    const extra = spec.method === UPLOAD_METHOD ? await this.#withUploadFiles(params) : {};
    const ext = await this.#selectWaiting(spec, ctx);
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (this.#release(entry)) reject(TabctlError.from(ctx.signal.reason));
      };
      const entry = this.#forward(
        ext,
        method,
        params,
        Math.min(remaining, MAX_TIMEOUT_MS),
        {
          kind: 'promise',
          resolve: (value) => {
            ctx.signal.removeEventListener('abort', onAbort);
            resolve(value);
          },
          reject: (error) => {
            ctx.signal.removeEventListener('abort', onAbort);
            reject(error);
          },
        },
        ctx.group,
        extra,
      );
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async #runHandler(
    spec: CommandSpec,
    params: Record<string, unknown>,
    ctx: CommandContext,
  ): Promise<unknown> {
    const handler = this.#handlers.get(spec.method);
    if (!handler) throw new TabctlError('E_INTERNAL', `No daemon handler for ${spec.method}`);
    return handler(params, ctx);
  }

  #toWire(error: unknown, method: string): WireError {
    const e = TabctlError.from(error);
    if (e.code === 'E_INTERNAL') this.#log.error('command failed', { method, error });
    return e.toWire();
  }
}

/** A command's own wait budget (`timeoutMs` param, `wait.time` ms) plus margin, or 0. */
function ownBudget(params: Record<string, unknown>): number {
  const own = typeof params.timeoutMs === 'number' ? params.timeoutMs : params.ms;
  return typeof own === 'number' ? own + TIMEOUT_MARGIN_MS : 0;
}
