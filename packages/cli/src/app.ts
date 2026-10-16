import { TABCTL_VERSION, TabctlError } from '@tabctl/protocol';
import type { Invocation } from './argv/parser.js';
import type { CliCommandHandler } from './commands/types.js';
import { renderHelp } from './help.js';
import type { Io } from './io.js';
import type { Outcome, Printer } from './output/printer.js';
import type { WireRunner } from './wire/runner.js';

export type HandlerTable = ReadonlyMap<string, CliCommandHandler>;

/** Dispatches a parsed invocation: version, help, wire command or CLI-only command. */
export class App {
  readonly #printer: Printer;
  readonly #wire: WireRunner;
  readonly #handlers: HandlerTable;
  readonly #io: Io;

  constructor(printer: Printer, wire: WireRunner, handlers: HandlerTable, io: Io) {
    this.#printer = printer;
    this.#wire = wire;
    this.#handlers = handlers;
    this.#io = io;
  }

  /** Runs the invocation and returns the process exit code. */
  async run(invocation: Invocation): Promise<number> {
    const outcome = await this.#execute(invocation);
    if (outcome) this.#printer.print(outcome);
    return outcome?.exitCode ?? 0;
  }

  async #execute(invocation: Invocation): Promise<Outcome | undefined> {
    const { globals } = invocation;
    if (globals.version) return { result: { version: TABCTL_VERSION }, text: TABCTL_VERSION };
    if (invocation.kind === 'help' || globals.help) {
      const words =
        invocation.kind === 'help'
          ? invocation.words
          : invocation.kind === 'wire'
            ? [...invocation.command.cli.path]
            : invocation.command.path[0] === 'help'
              ? invocation.positionals
              : [...invocation.command.path];
      const text = renderHelp(words, this.#io.columns);
      return { result: { help: text }, text };
    }
    if (invocation.kind === 'wire') return this.#wire.run(invocation);
    const key = invocation.command.path.join(' ');
    const handler = this.#handlers.get(key);
    if (!handler) throw new TabctlError('E_INTERNAL', `No handler for "tabctl ${key}"`);
    return handler.run(invocation);
  }
}
