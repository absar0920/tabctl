import type { DaemonHandler, HandlerModule, HandlerTable } from './types.js';

export { DaemonHandlers } from './daemon.js';
export { MetaHandlers } from './meta.js';
export { ScriptHandlers } from './scripts.js';
export type { CommandContext, DaemonHandler, HandlerModule, HandlerTable } from './types.js';

/** Merges handler modules into one table; a method implemented twice is a wiring bug. */
export function buildHandlerTable(modules: readonly HandlerModule[]): HandlerTable {
  const table = new Map<string, DaemonHandler>();
  for (const module of modules) {
    for (const [method, handler] of Object.entries(module.handlers())) {
      if (table.has(method)) throw new Error(`Daemon handler for ${method} registered twice`);
      table.set(method, handler);
    }
  }
  return table;
}
