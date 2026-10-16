import type { WireInvocation } from '../argv/parser.js';
import type { DaemonConnector } from '../connector.js';
import type { Io } from '../io.js';
import type { Outcome } from '../output/printer.js';
import { callOptionsFor, validateParams } from './params.js';
import type { HookTable, WireContext } from './types.js';

/** Executes registry (wire) commands: hook prepare -> validate -> call (or hook execute) -> hook finish. */
export interface WireRunner {
  run(invocation: WireInvocation): Promise<Outcome | undefined>;
}

export class DefaultWireRunner implements WireRunner {
  readonly #connector: DaemonConnector;
  readonly #hooks: HookTable;
  readonly #io: Io;

  constructor(connector: DaemonConnector, hooks: HookTable, io: Io) {
    this.#connector = connector;
    this.#hooks = hooks;
    this.#io = io;
  }

  async run(invocation: WireInvocation): Promise<Outcome | undefined> {
    const { command } = invocation;
    const hook = this.#hooks.get(command.method);
    const ctx: WireContext = {
      command,
      params: invocation.params,
      flags: invocation.flags,
      globals: invocation.globals,
      call: callOptionsFor(invocation.globals, this.#io.env),
    };
    await hook?.prepare?.(ctx);
    ctx.params = validateParams(command, ctx.params);
    if (hook?.execute) return hook.execute(ctx);
    const client = await this.#connector.connect();
    const result = await client.call(command.method, ctx.params, ctx.call);
    return hook?.finish ? hook.finish(result, ctx) : { result, method: command.method };
  }
}
