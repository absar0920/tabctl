import { Container } from '@tabctl/di';
import { App } from './app.js';
import type { GlobalOptions } from './argv/parser.js';
import { SystemBrowserFinder } from './browsers/finder.js';
import { CompletionCommand, ExtensionPathCommand, HelpCommand } from './commands/basic.js';
import { ConfigGetCommand, ConfigSetCommand, ConfigUnsetCommand, JsonConfigFile } from './commands/config.js';
import { DaemonLogsCommand, DaemonStartCommand } from './commands/daemon.js';
import { DoctorCommand } from './commands/doctor.js';
import { LaunchCommand } from './commands/launch.js';
import { McpCommand } from './commands/mcp.js';
import type { CliCommandHandler } from './commands/types.js';
import { configPathsFor, DefaultDaemonConnector } from './connector.js';
import type { Io } from './io.js';
import { FileLocations } from './locations.js';
import { resolveOutput, StdPrinter } from './output/printer.js';
import { NodeProcessRunner } from './process.js';
import {
  APP,
  BROWSER_FINDER,
  CLI_HANDLERS,
  CONFIG_FILE,
  CONNECTOR,
  GLOBALS,
  HOOKS,
  IO,
  LOCATIONS,
  OUTPUT_OPTIONS,
  PRINTER,
  PROCESSES,
  WIRE_RUNNER,
} from './tokens.js';
import { createHookTable } from './wire/hooks.js';
import { DefaultWireRunner } from './wire/runner.js';

/**
 * The CLI's composition root: every service is wired here and nowhere else. One container per
 * invocation (the global flags are known by then); tests override tokens to inject fakes.
 */
export function buildContainer(io: Io, globals: GlobalOptions): Container {
  const c = new Container();
  c.register(IO, { useValue: io });
  c.register(GLOBALS, { useValue: globals });
  c.register(OUTPUT_OPTIONS, {
    useFactory: (r) => resolveOutput(r.resolve(GLOBALS), r.resolve(IO).stdoutIsTTY),
  });
  c.register(PRINTER, { useClass: StdPrinter, deps: [IO, OUTPUT_OPTIONS] });
  c.register(LOCATIONS, { useFactory: (r) => new FileLocations(r.resolve(IO).env) });
  c.register(CONNECTOR, {
    useFactory: (r) => {
      const g = r.resolve(GLOBALS);
      return new DefaultDaemonConnector(
        {
          daemonUrl: g.daemonUrl,
          token: g.token,
          autostart: g.noAutostart !== true,
          env: r.resolve(IO).env,
          home: r.resolve(IO).home,
        },
        r.resolve(LOCATIONS),
      );
    },
  });
  c.register(PROCESSES, { useClass: NodeProcessRunner });
  c.register(BROWSER_FINDER, {
    useFactory: (r) => new SystemBrowserFinder(r.resolve(IO).env, r.resolve(IO).home),
  });
  c.register(CONFIG_FILE, {
    useFactory: (r) => new JsonConfigFile(configPathsFor(r.resolve(IO).env, r.resolve(IO).home).config),
  });
  c.register(HOOKS, {
    useFactory: (r) => createHookTable(r.resolve(IO), r.resolve(CONNECTOR), r.resolve(PRINTER)),
  });
  c.register(WIRE_RUNNER, { useClass: DefaultWireRunner, deps: [CONNECTOR, HOOKS, IO] });
  c.register(CLI_HANDLERS, {
    useFactory: (r) => {
      const io = r.resolve(IO);
      const connector = r.resolve(CONNECTOR);
      const locations = r.resolve(LOCATIONS);
      const printer = r.resolve(PRINTER);
      const processes = r.resolve(PROCESSES);
      const finder = r.resolve(BROWSER_FINDER);
      const config = r.resolve(CONFIG_FILE);
      const handlers: CliCommandHandler[] = [
        new HelpCommand(io),
        new DaemonStartCommand(connector, locations, processes, io),
        new DaemonLogsCommand(connector, printer, io),
        new DoctorCommand(connector, locations, finder, io),
        new ConfigGetCommand(config),
        new ConfigSetCommand(config),
        new ConfigUnsetCommand(config),
        new CompletionCommand(),
        new McpCommand(connector, io),
        new LaunchCommand(connector, finder, locations, processes, printer, io),
        new ExtensionPathCommand(locations),
      ];
      return new Map(handlers.map((h) => [h.path, h]));
    },
  });
  c.register(APP, { useClass: App, deps: [PRINTER, WIRE_RUNNER, CLI_HANDLERS, IO] });
  return c;
}
