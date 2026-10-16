import { token } from '@tabctl/di';
import type { App, HandlerTable } from './app.js';
import type { GlobalOptions } from './argv/parser.js';
import type { BrowserFinder } from './browsers/finder.js';
import type { ConfigFile } from './commands/config.js';
import type { DaemonConnector } from './connector.js';
import type { Io } from './io.js';
import type { Locations } from './locations.js';
import type { OutputOptions, Printer } from './output/printer.js';
import type { ProcessRunner } from './process.js';
import type { WireRunner } from './wire/runner.js';
import type { HookTable } from './wire/types.js';

/** DI tokens of the CLI; wired in container.ts. */
export const IO = token<Io>('Io');
export const GLOBALS = token<GlobalOptions>('GlobalOptions');
export const OUTPUT_OPTIONS = token<OutputOptions>('OutputOptions');
export const PRINTER = token<Printer>('Printer');
export const LOCATIONS = token<Locations>('Locations');
export const CONNECTOR = token<DaemonConnector>('DaemonConnector');
export const PROCESSES = token<ProcessRunner>('ProcessRunner');
export const BROWSER_FINDER = token<BrowserFinder>('BrowserFinder');
export const CONFIG_FILE = token<ConfigFile>('ConfigFile');
export const HOOKS = token<HookTable>('HookTable');
export const WIRE_RUNNER = token<WireRunner>('WireRunner');
export const CLI_HANDLERS = token<HandlerTable>('CliHandlers');
export const APP = token<App>('App');
