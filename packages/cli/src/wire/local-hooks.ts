import { COMMANDS, getCommand, TabctlError, type ToolFormat, toToolDefinitions } from '@tabctl/protocol';
import { closest } from '../argv/suggest.js';
import type { Outcome } from '../output/printer.js';
import type { CommandHook, WireContext } from './types.js';

/**
 * `schema` and `tools` describe the registry the CLI itself was built with, so they are answered
 * locally: no daemon round trip, and they work before anything is running.
 */
export class SchemaHook implements CommandHook {
  async execute(ctx: WireContext): Promise<Outcome> {
    const method = ctx.params.method as string | undefined;
    if (method === undefined) return { result: { commands: COMMANDS }, method: ctx.command.method };
    const spec = getCommand(method);
    if (!spec) {
      const suggestion = closest(
        method,
        COMMANDS.map((c) => c.method),
      );
      throw new TabctlError('E_UNKNOWN_METHOD', `Unknown method "${method}"`, {
        hint: suggestion ? `Did you mean "${suggestion}"?` : 'Run `tabctl schema` for the full list.',
      });
    }
    return { result: spec, method: ctx.command.method };
  }
}

export class ToolsHook implements CommandHook {
  async execute(ctx: WireContext): Promise<Outcome> {
    const format = (ctx.params.format as ToolFormat | undefined) ?? 'json-schema';
    const methods = ctx.params.methods as string[] | undefined;
    return {
      result: toToolDefinitions(format, methods ? { methods } : {}),
      method: ctx.command.method,
    };
  }
}
