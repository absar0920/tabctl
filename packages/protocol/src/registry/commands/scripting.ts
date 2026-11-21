import { defineCommand } from '../define.js';
import { ARGS, CODE_FILE_FLAG, WORLD } from '../params.js';

export const jsCommands = [
  defineCommand({
    method: 'js.eval',
    evaluatesCode: true,
    summary: 'Evaluate a JavaScript expression in the page and return its JSON value.',
    description:
      'Promises are awaited. The value must be JSON-serializable (DOM nodes become descriptions). Uses the debugger when available, which works even under strict page CSP; otherwise chrome.scripting. For multi-statement code use js.run.',
    params: {
      expression: { type: 'string', minLength: 1, description: 'JS expression, e.g. `document.title`.' },
      world: WORLD,
      awaitPromise: {
        type: 'boolean',
        default: true,
        description: 'Await a returned promise (default true).',
      },
      args: ARGS,
    },
    required: ['expression'],
    result: '{value, type, driver}',
    cli: { aliases: [['eval']], positionals: ['expression'] },
    examples: ['tabctl eval document.title', 'tabctl eval "[...document.images].length" --raw'],
  }),
  defineCommand({
    method: 'js.run',
    evaluatesCode: true,
    summary:
      'Run a multi-statement script (function body); `return` gives the result, `args` holds arguments.',
    description:
      'The code is wrapped in an async function, so `await` and `return` work. The CLI can read the code from a file with --file. Thrown errors come back as E_SCRIPT_ERROR with the stack.',
    params: {
      code: {
        type: 'string',
        minLength: 1,
        description: 'Function body, e.g. `const n = 1; return n + 1;`.',
      },
      args: ARGS,
      world: WORLD,
    },
    required: ['code'],
    result: '{value, type, driver}',
    cli: { positionals: ['code'], flags: [CODE_FILE_FLAG] },
    examples: [
      'tabctl js run "return [...document.querySelectorAll(\'h2\')].map(h => h.textContent)"',
      'tabctl js run --file ./extract.js --params \'{"args":[10]}\'',
    ],
  }),
  defineCommand({
    method: 'js.inject',
    evaluatesCode: true,
    summary: 'Register an init script that runs at document start on every navigation of the tab.',
    description:
      'Persistent until js.uninject or the tab closes. runAt=document_start (default) applies from the next navigation; runAt=now also runs it immediately in the current document. Runs in the main world.',
    params: {
      code: { type: 'string', minLength: 1, description: 'Script source.' },
      runAt: {
        type: 'string',
        enum: ['document_start', 'now'],
        default: 'document_start',
        description: '`document_start` (future navigations) or `now` (also run immediately).',
      },
    },
    required: ['code'],
    result: '{id}',
    cli: { positionals: ['code'], flags: [CODE_FILE_FLAG] },
    examples: ['tabctl js inject "window.__agent = true" --run-at now'],
  }),
  defineCommand({
    method: 'js.uninject',
    summary: 'Remove init scripts registered with js.inject (one by id, or all for the tab).',
    description: 'Already-running code is not undone; only future navigations are affected.',
    params: { id: { type: 'string', minLength: 1, description: 'Id returned by js.inject (default: all).' } },
    result: '{removed: number}',
    cli: { positionals: ['id'] },
    examples: ['tabctl js uninject', 'tabctl js uninject inj-1'],
  }),
];
