import type { BatchResult, BatchStep } from '@tabctl/client';
import { exitCodeFor, getCommand, methodFromToolName, TabctlError } from '@tabctl/protocol';
import { parseArgv } from '../argv/parser.js';
import { shellSplit } from '../argv/shell-split.js';
import type { Io } from '../io.js';
import type { Outcome } from '../output/printer.js';
import { validateParams } from './params.js';
import type { CommandHook, HookTable, WireContext } from './types.js';

/** Commands that cannot be batch steps (the daemon rejects them too; failing early is clearer). */
const NOT_IN_BATCH = new Set(['batch', 'events.subscribe', 'daemon.stop']);

/** A step plus the CLI post-processing of its result (e.g. writing a screenshot from `-e "shot a.png"`). */
interface CompiledStep {
  step: BatchStep;
  finish?: (result: unknown) => Promise<unknown>;
}

const invalid = (message: string, hint?: string) => new TabctlError('E_INVALID_PARAMS', message, { hint });

/**
 * `tabctl batch`: steps come from repeated `-e "<command line>"`, from `--params '{"steps":…}'`, or
 * from stdin as a JSON array / `{steps}` object / one step per line (NDJSON `{method, params}` or a
 * tabctl command line; blank lines and `#` comments are skipped).
 */
export class BatchHook implements CommandHook {
  readonly #io: Io;
  readonly #hooks: () => HookTable;
  /** Compiled steps per execution (keyed by context, so the hook itself stays stateless). */
  readonly #compiled = new WeakMap<WireContext, CompiledStep[]>();

  constructor(io: Io, hooks: () => HookTable) {
    this.#io = io;
    this.#hooks = hooks;
  }

  async prepare(ctx: WireContext): Promise<void> {
    const exec = ctx.flags.exec;
    const lines = Array.isArray(exec) ? exec : typeof exec === 'string' ? [exec] : [];
    let compiled: CompiledStep[];
    if (lines.length > 0) {
      if (ctx.params.steps !== undefined)
        throw invalid('Give steps either with -e or with --params/--steps, not both');
      compiled = await this.#compileLines(lines, ctx);
    } else if (ctx.params.steps === undefined) {
      if (this.#io.stdinIsTTY) {
        throw invalid(
          'batch needs steps',
          'Use -e "<command>" (repeatable), pipe JSON/NDJSON steps on stdin, or --params \'{"steps":[…]}\'.',
        );
      }
      compiled = await this.#parseStdin(await this.#io.readStdin(), ctx);
    } else {
      compiled = this.#compileObjects(ctx.params.steps);
    }
    if (compiled.length === 0) throw invalid('batch has no steps');
    this.#compiled.set(ctx, compiled);
    ctx.params.steps = compiled.map((c) => c.step);
  }

  async finish(result: unknown, ctx: WireContext): Promise<Outcome> {
    const batch = result as BatchResult;
    const results = Array.isArray(batch?.results) ? batch.results : [];
    const compiled = this.#compiled.get(ctx) ?? [];
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      const finish = compiled[i]?.finish;
      if (r?.ok && finish) {
        try {
          r.result = await finish(r.result);
        } catch (error) {
          results[i] = { method: r.method, ok: false, error: TabctlError.from(error).toWire() };
          batch.failed++;
        }
      }
    }
    const firstFailure = results.find((r) => !r.ok);
    const outcome: Outcome = { result: batch, method: ctx.command.method };
    if (firstFailure && !firstFailure.ok) outcome.exitCode = exitCodeFor(firstFailure.error.code);
    return outcome;
  }

  async #compileLines(lines: readonly string[], batch: WireContext): Promise<CompiledStep[]> {
    const out: CompiledStep[] = [];
    for (const line of lines) out.push(await this.#compileLine(line, batch));
    return out;
  }

  async #compileLine(line: string, batch: WireContext): Promise<CompiledStep> {
    const words = shellSplit(line);
    if (words[0] === 'tabctl') words.shift();
    let invocation: ReturnType<typeof parseArgv>;
    try {
      invocation = parseArgv(words);
    } catch (error) {
      const e = TabctlError.from(error);
      throw new TabctlError(e.code, `batch step "${line}": ${e.message}`, { hint: e.hint });
    }
    if (invocation.kind !== 'wire') throw invalid(`batch step "${line}" is not a browser command`);
    const { command, globals } = invocation;
    if (NOT_IN_BATCH.has(command.method)) throw invalid(`${command.method} cannot be a batch step`);
    if (globals.browser !== undefined || globals.daemonUrl !== undefined || globals.token !== undefined) {
      throw invalid(
        `batch step "${line}": --browser/--daemon-url/--token apply to the whole batch`,
        'Put them on the batch command itself.',
      );
    }
    if (globals.timeout !== undefined) {
      // Steps share the batch's time budget; a step-level request timeout cannot exist on the wire.
      throw invalid(
        `batch step "${line}": --timeout applies to the whole batch`,
        "Put --timeout on the batch command, or use the step's own --timeout-ms where it has one.",
      );
    }
    const hook = this.#hooks().get(command.method);
    const ctx: WireContext = {
      command,
      params: invocation.params,
      flags: invocation.flags,
      globals,
      call: batch.call,
    };
    await hook?.prepare?.(ctx);
    const params = validateParams(command, ctx.params);
    ctx.params = params;
    const compiled: CompiledStep = { step: { method: command.method, params } };
    const finish = hook?.finish;
    if (finish) compiled.finish = async (result) => (await finish.call(hook, result, ctx)).result;
    return compiled;
  }

  #compileObjects(steps: unknown): CompiledStep[] {
    if (!Array.isArray(steps)) throw invalid('steps must be an array of {method, params}');
    return steps.map((raw, i) => {
      if (typeof raw !== 'object' || raw === null)
        throw invalid(`steps[${i}] must be an object {method, params}`);
      const { method: name, params } = raw as { method?: unknown; params?: unknown };
      if (typeof name !== 'string') throw invalid(`steps[${i}].method must be a string`);
      const method = getCommand(name) ? name : (methodFromToolName(name) ?? name);
      const command = getCommand(method);
      // Unknown methods are left to the daemon, which answers with a "did you mean" hint.
      if (!command) return { step: { method, params: (params ?? {}) as Record<string, unknown> } };
      if (NOT_IN_BATCH.has(method)) throw invalid(`${method} cannot be a batch step`);
      if (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params))) {
        throw invalid(`steps[${i}].params must be an object`);
      }
      return { step: { method, params: validateParams(command, (params ?? {}) as Record<string, unknown>) } };
    });
  }

  async #parseStdin(text: string, ctx: WireContext): Promise<CompiledStep[]> {
    const trimmed = text.trim();
    if (trimmed === '')
      throw invalid(
        'batch: stdin is empty',
        'Pipe a JSON array of {method, params} or one command per line.',
      );
    if (trimmed.startsWith('[')) {
      try {
        return this.#compileObjects(JSON.parse(trimmed));
      } catch (error) {
        if (error instanceof SyntaxError) throw invalid(`batch: stdin is not valid JSON: ${error.message}`);
        throw error;
      }
    }
    const document = trimmed.startsWith('{') ? batchDocument(trimmed) : undefined;
    if (document) {
      if (typeof document.stopOnError === 'boolean' && ctx.params.stopOnError === undefined) {
        ctx.params.stopOnError = document.stopOnError;
      }
      return this.#compileObjects(document.steps);
    }
    const out: CompiledStep[] = [];
    for (const rawLine of trimmed.split('\n')) {
      const line = rawLine.trim();
      if (line === '' || line.startsWith('#')) continue;
      if (line.startsWith('{')) {
        let step: unknown;
        try {
          step = JSON.parse(line);
        } catch (error) {
          throw invalid(`batch: invalid JSON step ${line}: ${(error as Error).message}`);
        }
        out.push(...this.#compileObjects([step]));
      } else {
        out.push(await this.#compileLine(line, ctx));
      }
    }
    return out;
  }
}

/**
 * A whole-stdin `{steps, stopOnError?}` document (keys in any order, pretty-printed or not), or
 * undefined when the text is something else (e.g. NDJSON with one `{method, params}` per line).
 */
function batchDocument(text: string): { steps: unknown; stopOnError?: unknown } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !('steps' in value))
    return undefined;
  return value as { steps: unknown; stopOnError?: unknown };
}
