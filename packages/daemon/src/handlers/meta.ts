import {
  batchStepParams,
  COMMANDS,
  canonicalMethod,
  getCommand,
  TabctlError,
  type ToolFormat,
  toToolDefinitions,
} from '@tabctl/protocol';
import { closest } from '../suggest.js';
import type { CommandContext, DaemonHandler, HandlerModule } from './types.js';

interface BatchStep {
  method: string;
  /** An object, or a JSON-encoded object string (the Gemini tool export sends those). */
  params?: Record<string, unknown> | string;
}

type StepResult =
  | { method: string; ok: true; result: unknown }
  | { method: string; ok: false; error: ReturnType<TabctlError['toWire']> };

/** Commands that make no sense as a batch step. */
const NOT_IN_BATCH = new Set(['batch', 'events.subscribe', 'daemon.stop']);

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(TabctlError.from(signal.reason));
    const onAbort = () => {
      clearTimeout(timer);
      reject(TabctlError.from(signal.reason));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });

/** batch, schema, tools, wait.time. */
export class MetaHandlers implements HandlerModule {
  handlers(): Record<string, DaemonHandler> {
    return {
      batch: (params: { steps: BatchStep[]; stopOnError: boolean }, ctx: CommandContext) =>
        this.#batch(params, ctx),
      schema: ({ method }: { method?: string }) => {
        if (method === undefined) return { commands: COMMANDS };
        const spec = getCommand(method);
        if (spec) return spec;
        const suggestion = closest(
          method,
          COMMANDS.map((c) => c.method),
        );
        throw new TabctlError('E_UNKNOWN_METHOD', `Unknown method "${method}"`, {
          hint: suggestion ? `Did you mean "${suggestion}"?` : 'Run `tabctl schema` for the full list.',
        });
      },
      tools: ({ format, methods }: { format: ToolFormat; methods?: string[] }) =>
        toToolDefinitions(format, methods ? { methods } : {}),
      'wait.time': async ({ ms }: { ms: number }, ctx: CommandContext) => {
        await sleep(ms, ctx.signal);
        return { waitedMs: ms };
      },
    };
  }

  async #batch(
    { steps, stopOnError }: { steps: BatchStep[]; stopOnError: boolean },
    ctx: CommandContext,
  ): Promise<{ results: StepResult[]; completed: number; failed: number }> {
    const results: StepResult[] = [];
    let failed = 0;
    for (const [i, step] of steps.entries()) {
      // Steps may name tool names (`tab_navigate`): MCP and tool-export users only ever see those.
      const method = canonicalMethod(step.method);
      try {
        if (NOT_IN_BATCH.has(method)) {
          throw new TabctlError('E_BAD_REQUEST', `${method} cannot be used as a batch step`);
        }
        const params = batchStepParams(step.params, `steps[${i}].params`);
        const result = await ctx.call(method, params, { inBatch: true });
        results.push({ method, ok: true, result });
      } catch (error) {
        failed++;
        results.push({ method, ok: false, error: TabctlError.from(error).toWire() });
        // A timed-out or aborted batch cannot continue whatever stopOnError says. Its results so far
        // still go back: the router waits briefly for them after aborting at the deadline.
        if (stopOnError || ctx.signal.aborted || Date.now() >= ctx.deadline) break;
      }
    }
    return { results, completed: results.length, failed };
  }
}
