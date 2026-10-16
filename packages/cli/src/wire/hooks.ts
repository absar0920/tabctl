import type { DaemonConnector } from '../connector.js';
import type { Io } from '../io.js';
import type { Printer } from '../output/printer.js';
import { BatchHook } from './batch-hook.js';
import { BinaryCaptureHook, CodeFileHook, HarFileHook, screenshotExt } from './file-hooks.js';
import { SchemaHook, ToolsHook } from './local-hooks.js';
import { DaemonStopHook, EventsHook } from './stream-hooks.js';
import type { CommandHook, HookTable } from './types.js';

/** The CLI behaviour of every method that needs more than "send params, print result". */
export function createHookTable(io: Io, connector: DaemonConnector, printer: Printer): HookTable {
  const table = new Map<string, CommandHook>();
  const code = new CodeFileHook(io);
  table.set('js.run', code);
  table.set('js.inject', code);
  table.set('script.save', code);
  table.set(
    'capture.screenshot',
    new BinaryCaptureHook(io, {
      base: 'screenshot',
      ext: screenshotExt,
      keep: ['format', 'width', 'height', 'driver'],
    }),
  );
  table.set('capture.pdf', new BinaryCaptureHook(io, { base: 'page', ext: () => 'pdf', keep: [] }));
  table.set('capture.snapshot', new BinaryCaptureHook(io, { base: 'page', ext: () => 'mhtml', keep: [] }));
  table.set('network.har', new HarFileHook(io));
  table.set('batch', new BatchHook(io, () => table));
  table.set('events.subscribe', new EventsHook(connector, printer, io));
  table.set('daemon.stop', new DaemonStopHook(connector));
  table.set('schema', new SchemaHook());
  table.set('tools', new ToolsHook());
  return table;
}
