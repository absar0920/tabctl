import type { CallOptions } from '@tabctl/client';
import type { CommandSpec } from '@tabctl/protocol';
import type { FlagValues, GlobalOptions } from '../argv/parser.js';
import type { Outcome } from '../output/printer.js';

/** State of one wire command execution, shared by the runner and the command's hook. */
export interface WireContext {
  command: CommandSpec;
  /** Params; hooks may fill them in `prepare` (e.g. `code` from `--file`). Validated after prepare. */
  params: Record<string, unknown>;
  flags: FlagValues;
  globals: GlobalOptions;
  call: CallOptions;
}

/**
 * Per-method CLI behaviour on top of "send params, print result": reading inputs the CLI owns
 * (files, stdin, `-e` steps), writing outputs (screenshots, PDFs, HAR), or replacing execution
 * entirely (event streams, local commands).
 */
export interface CommandHook {
  /** Before validation: fill params from CLI-only flags. */
  prepare?(ctx: WireContext): Promise<void>;
  /** Replaces the daemon call. Returns undefined when it printed its own output (streams). */
  execute?(ctx: WireContext): Promise<Outcome | undefined>;
  /** After a successful call: post-process the result. */
  finish?(result: unknown, ctx: WireContext): Promise<Outcome>;
}

export type HookTable = ReadonlyMap<string, CommandHook>;
