import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CliInvocation } from '../argv/parser.js';
import type { DaemonConnector } from '../connector.js';
import type { Io } from '../io.js';
import type { Outcome } from '../output/printer.js';
import { callOptionsFor } from '../wire/params.js';
import { type CliCommandHandler, positionals } from './types.js';

/**
 * `tabctl mcp`: MCP stdio server. The SDK is imported lazily (a separate bundle chunk), so it costs
 * nothing for every other command.
 */
export class McpCommand implements CliCommandHandler {
  readonly path = 'mcp';
  readonly #connector: DaemonConnector;
  readonly #io: Io;

  constructor(connector: DaemonConnector, io: Io) {
    this.#connector = connector;
    this.#io = io;
  }

  async run(invocation: CliInvocation): Promise<Outcome | undefined> {
    positionals(invocation, 0, 0);
    const { runMcpServer } = await import('../mcp/server.js');
    await runMcpServer({
      client: () => this.#connector.connect(),
      call: callOptionsFor(invocation.globals, this.#io.env),
      outputDir: join(tmpdir(), 'tabctl-mcp'),
    });
    return undefined;
  }
}
