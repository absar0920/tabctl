/** Programmatic entry points of the tabctl CLI (the binary is `bin.ts`). */
export { App } from './app.js';
export { type GlobalOptions, type Invocation, parseArgv } from './argv/parser.js';
export { shellSplit } from './argv/shell-split.js';
export { renderCompletion } from './completion.js';
export { buildContainer } from './container.js';
export { renderHelp } from './help.js';
export type { Io } from './io.js';
export { type MainOptions, main } from './main.js';
export * as tokens from './tokens.js';
