import { TabctlError } from '@tabctl/protocol';
import type { CliInvocation } from '../argv/parser.js';
import { renderCompletion } from '../completion.js';
import { renderHelp } from '../help.js';
import type { Io } from '../io.js';
import { EXTENSION_TARGETS, type ExtensionTarget, type Locations } from '../locations.js';
import type { Outcome } from '../output/printer.js';
import { type CliCommandHandler, positionals, stringFlag } from './types.js';

/** `tabctl help [command…]`. */
export class HelpCommand implements CliCommandHandler {
  readonly path = 'help';
  readonly #io: Io;

  constructor(io: Io) {
    this.#io = io;
  }

  async run(invocation: CliInvocation): Promise<Outcome> {
    const text = renderHelp(invocation.positionals, this.#io.columns);
    return { result: { help: text }, text };
  }
}

/** `tabctl completion bash|zsh|fish`. */
export class CompletionCommand implements CliCommandHandler {
  readonly path = 'completion';

  async run(invocation: CliInvocation): Promise<Outcome> {
    const [shell] = positionals(invocation, 1, 1);
    const script = renderCompletion(shell as string);
    return { result: { shell, script }, text: script };
  }
}

/** `tabctl extension path [--target chrome|firefox]`. */
export class ExtensionPathCommand implements CliCommandHandler {
  readonly path = 'extension path';
  readonly #locations: Locations;

  constructor(locations: Locations) {
    this.#locations = locations;
  }

  async run(invocation: CliInvocation): Promise<Outcome> {
    positionals(invocation, 0, 0);
    const requested =
      invocation.flags.firefox === true ? 'firefox' : (stringFlag(invocation, 'target') ?? 'chrome');
    if (!EXTENSION_TARGETS.includes(requested as ExtensionTarget)) {
      throw new TabctlError('E_INVALID_PARAMS', `Unknown extension target "${requested}"`, {
        hint: `One of ${EXTENSION_TARGETS.join(', ')}.`,
      });
    }
    const target = requested as ExtensionTarget;
    const path = this.#locations.extensionDir(target);
    return { result: { target, path }, text: path };
  }
}
