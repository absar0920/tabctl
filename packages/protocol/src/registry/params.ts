import {
  DEFAULT_ACTION_TIMEOUT_MS,
  DEFAULT_GROUP_TITLE,
  DEFAULT_WAIT_TIMEOUT_MS,
  GROUP_COLORS,
} from '../constants.js';
import type { JsonSchema } from '../schema.js';

/** Reusable param schemas. Descriptions are written for LLMs: what it is, format, default. */

export const TAB: JsonSchema = {
  type: 'integer',
  minimum: 0,
  description:
    'Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`).',
};

export const LOCATOR: JsonSchema = {
  type: 'string',
  minLength: 1,
  description:
    'Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`.',
};

export const optionalLocator = (what: string): JsonSchema => ({
  ...LOCATOR,
  description: `${what} ${LOCATOR.description}`,
});

export const ACTION_TIMEOUT: JsonSchema = {
  type: 'integer',
  minimum: 0,
  default: DEFAULT_ACTION_TIMEOUT_MS,
  description: `Max ms to auto-wait for the element to be attached, visible, enabled and stable (default ${DEFAULT_ACTION_TIMEOUT_MS}).`,
};

export const WAIT_TIMEOUT: JsonSchema = {
  type: 'integer',
  minimum: 0,
  default: DEFAULT_WAIT_TIMEOUT_MS,
  description: `Max ms to wait before failing with E_TIMEOUT (default ${DEFAULT_WAIT_TIMEOUT_MS}).`,
};

export const URL_PARAM: JsonSchema = {
  type: 'string',
  minLength: 1,
  description:
    'Absolute URL: http, https, data, or about:blank (extension pages, browser-internal pages, file: and javascript: URLs fail with E_PERMISSION). A bare host like `example.com` gets https:// prepended.',
};

export const WAIT_UNTIL: JsonSchema = {
  type: 'string',
  enum: ['none', 'domcontentloaded', 'load', 'networkidle'],
  default: 'load',
  description:
    'When to return: `none` (immediately), `domcontentloaded`, `load` (default), or `networkidle` (no requests for 500 ms). Heavy pages may never fire `load` or go idle: when the DOM is ready by the timeout, the command succeeds with a `warning` instead of E_TIMEOUT.',
};

export const GROUP_ID: JsonSchema = {
  type: 'integer',
  description: 'Agent group id (from `group list`). Defaults to the most recently used agent group.',
};

export const GROUP_TITLE: JsonSchema = {
  type: 'string',
  minLength: 1,
  description: `Group title shown in the browser tab strip (default "${DEFAULT_GROUP_TITLE}").`,
};

export const GROUP_COLOR: JsonSchema = {
  type: 'string',
  enum: GROUP_COLORS,
  description: 'Tab group color.',
};

export const MAX_CHARS: JsonSchema = {
  type: 'integer',
  minimum: 1,
  description:
    'Return at most this many characters, starting at `offset`. When more follows, `truncated` is true and `nextOffset` is where the next chunk starts. MCP tools default to 40000.',
};

export const OFFSET: JsonSchema = {
  type: 'integer',
  minimum: 0,
  default: 0,
  description:
    'Character offset to start from (default 0): pass the previous `nextOffset` to read the next chunk.',
};

export const ARGS: JsonSchema = {
  type: 'array',
  description: 'JSON values passed to the script, available as `args` (args[0], args[1], ...).',
  items: {},
};

export const WORLD: JsonSchema = {
  type: 'string',
  enum: ['main', 'isolated'],
  default: 'main',
  description:
    "JS world: `main` sees the page's own globals (window.app, framework state); `isolated` is the extension's private world (page cannot tamper with it).",
};

export const CLEAR: JsonSchema = {
  type: 'boolean',
  default: false,
  description: 'Empty the buffer after reading.',
};

export const LIMIT = (def: number): JsonSchema => ({
  type: 'integer',
  minimum: 1,
  default: def,
  description: `Return at most this many entries (default ${def}).`,
});

export const OUTPUT_PATH_FLAG = (what: string, ext: string) =>
  ({
    name: 'path',
    short: 'o',
    type: 'string',
    description: `Write the ${what} to this file (default: ./${what.replace(/\s+/g, '-')}-<timestamp>.${ext}) and print the path.`,
  }) as const;

export const CODE_FILE_FLAG = {
  name: 'file',
  short: 'f',
  type: 'string',
  description: 'Read the code from this file (`-` for stdin) instead of the positional argument.',
} as const;
