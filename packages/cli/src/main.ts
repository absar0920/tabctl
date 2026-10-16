import type { Container } from '@tabctl/di';
import { TabctlError } from '@tabctl/protocol';
import { parseArgv, scanOutputFlags } from './argv/parser.js';
import { buildContainer } from './container.js';
import { type Io, ProcessIo } from './io.js';
import { type Printer, resolveOutput, StdPrinter } from './output/printer.js';
import { APP, PRINTER } from './tokens.js';

export interface MainOptions {
  io?: Io;
  /** Adjusts the container before use (tests override tokens with fakes). */
  configure?: (container: Container) => void;
}

/** Runs one `tabctl` invocation and resolves with the process exit code. Never throws. */
export async function main(argv: readonly string[], options: MainOptions = {}): Promise<number> {
  const io = options.io ?? new ProcessIo();
  const early = scanOutputFlags(argv);
  let printer: Printer = new StdPrinter(io, resolveOutput(early, io.stdoutIsTTY));
  let container: Container | undefined;
  try {
    const invocation = parseArgv(argv);
    container = buildContainer(io, invocation.globals);
    options.configure?.(container);
    printer = container.resolve(PRINTER);
    return await container.resolve(APP).run(invocation);
  } catch (error) {
    const e = TabctlError.from(error);
    printer.error(e);
    if (printer.options.verbose && !(error instanceof TabctlError) && error instanceof Error) {
      io.err(`${error.stack ?? error.message}\n`);
    }
    return e.exitCode;
  } finally {
    await container?.dispose();
    await io.flush();
  }
}
