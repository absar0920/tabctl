import { TabctlError } from '@tabctl/protocol';
import type { CliInvocation } from '../argv/parser.js';
import type { Outcome } from '../output/printer.js';

/** A CLI-only command (`CLI_COMMANDS` in @tabctl/protocol). */
export interface CliCommandHandler {
  /** Command words joined by a space, e.g. `daemon start`. */
  readonly path: string;
  /** Returns what to print, or undefined when the command printed its own output. */
  run(invocation: CliInvocation): Promise<Outcome | undefined>;
}

/** Checks the positional count of a CLI-only command. */
export function positionals(invocation: CliInvocation, min: number, max: number): string[] {
  const args = invocation.positionals;
  if (args.length < min || args.length > max) {
    throw new TabctlError(
      'E_INVALID_PARAMS',
      args.length < min
        ? `Missing argument for ${invocation.command.path.join(' ')}`
        : `Unexpected argument "${args[max]}"`,
      { hint: `Usage: ${invocation.command.usage}` },
    );
  }
  return args;
}

export const stringFlag = (invocation: CliInvocation, name: string): string | undefined => {
  const v = invocation.flags[name];
  return typeof v === 'string' ? v : undefined;
};

export const listFlag = (invocation: CliInvocation, name: string): string[] => {
  const v = invocation.flags[name];
  return Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
};
