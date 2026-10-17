import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CallOptions, TabctlClient } from '@tabctl/client';
import { getCommand, methodFromToolName, TabctlError } from '@tabctl/protocol';
import { hintFor } from '../output/printer.js';
import { validateParams } from '../wire/params.js';

/** MCP tool-call result content (text and image blocks). */
export type McpContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

export interface McpToolResult {
  [key: string]: unknown;
  content: McpContent[];
  isError?: boolean;
}

export interface ToolExecutorOptions {
  /** Returns a connected client (reconnecting after daemon restarts). */
  client: () => Promise<TabctlClient>;
  /** Browser selector for every call (`tabctl mcp --browser`). */
  call: CallOptions;
  /** Where PDFs, MHTML and HAR files are written (they are too big for a tool result). */
  outputDir: string;
}

/** Results whose payload is text: returned verbatim (token-efficient) instead of as JSON. */
const TEXT_FIELD: Record<string, string> = {
  'page.map': 'text',
  'page.text': 'text',
  'page.markdown': 'markdown',
  'page.html': 'html',
  'page.accessibility': 'text',
  'script.get': 'code',
};

/**
 * Page reads return their text verbatim into the model's context: without an explicit `maxChars` they
 * are read in chunks of this size (the result says how to get the next chunk).
 */
export const MCP_DEFAULT_MAX_CHARS = 40_000;
const CHUNKED_READS = new Set(['page.text', 'page.markdown', 'page.html']);

const FILE_OUTPUT: Record<string, { base: string; ext: string; field: 'data' | 'har' }> = {
  'capture.pdf': { base: 'page', ext: 'pdf', field: 'data' },
  'capture.snapshot': { base: 'page', ext: 'mhtml', field: 'data' },
  'network.har': { base: 'network', ext: 'har', field: 'har' },
};

const MIME: Record<string, string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

const text = (value: string): McpContent => ({ type: 'text', text: value });
const json = (value: unknown): McpContent => text(JSON.stringify(value));

export function errorResult(error: unknown): McpToolResult {
  const e = TabctlError.from(error);
  const hint = hintFor(e);
  return { isError: true, content: [text(`${e.code}: ${e.message}${hint ? `\nhint: ${hint}` : ''}`)] };
}

/** Executes MCP tool calls against the daemon and shapes the results for LLMs. */
export class McpToolExecutor {
  readonly #options: ToolExecutorOptions;

  constructor(options: ToolExecutorOptions) {
    this.#options = options;
  }

  /**
   * Runs one tool call. Only the commands `tools/list` advertises (`tool: true`) can be called: the
   * others (`daemon.stop`, `events.subscribe`, …) would act on the shared daemon or the server's own
   * connection. `signal` is the MCP request's: a cancelled call stops waiting for its answer.
   */
  async execute(
    name: string,
    args: Record<string, unknown> | undefined,
    signal?: AbortSignal,
  ): Promise<McpToolResult> {
    try {
      const method = getCommand(name) ? name : methodFromToolName(name);
      const command = method === undefined ? undefined : getCommand(method);
      if (!command?.tool) throw new TabctlError('E_UNKNOWN_METHOD', `Unknown tool "${name}"`);
      const params = validateParams(command, args ?? {});
      if (CHUNKED_READS.has(command.method) && params.maxChars === undefined)
        params.maxChars = MCP_DEFAULT_MAX_CHARS;
      const result = await this.#call(command.method, params, signal);
      return await this.#shape(command.method, result);
    } catch (error) {
      return errorResult(error);
    }
  }

  async #call(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const client = await this.#options.client();
    const base = this.#options.call;
    const signals = [base.signal, signal].filter((s): s is AbortSignal => s !== undefined);
    const options: CallOptions =
      signals.length === 0
        ? base
        : { ...base, signal: signals.length === 1 ? signals[0] : AbortSignal.any(signals) };
    return client.call(method, params, options);
  }

  async #shape(method: string, result: unknown): Promise<McpToolResult> {
    const r = (typeof result === 'object' && result !== null ? result : {}) as Record<string, unknown>;
    if (method === 'capture.screenshot' && typeof r.data === 'string') {
      const { data, ...meta } = r;
      const format = typeof r.format === 'string' ? r.format : 'png';
      return { content: [{ type: 'image', data, mimeType: MIME[format] ?? 'image/png' }, json(meta)] };
    }
    const file = FILE_OUTPUT[method];
    if (file && r[file.field] !== undefined) {
      await mkdir(this.#options.outputDir, { recursive: true });
      const path = join(
        this.#options.outputDir,
        `${file.base}-${new Date().toISOString().replace(/[:.]/g, '-')}.${file.ext}`,
      );
      const body = file.field === 'har' ? JSON.stringify(r.har) : Buffer.from(String(r.data), 'base64');
      await writeFile(path, body);
      const { [file.field]: _omit, ...rest } = r;
      return {
        content: [
          json({ ...rest, path, bytes: typeof body === 'string' ? Buffer.byteLength(body) : body.length }),
        ],
      };
    }
    const field = TEXT_FIELD[method];
    if (field !== undefined && typeof r[field] === 'string') {
      const body = r[field] as string;
      // The map outline explains its own cut ("… truncated at <max> elements").
      const note = method === 'page.map' ? '' : truncationNote(r, body.length);
      return { content: [text(`${body}${note}`)] };
    }
    return { content: [json(result)] };
  }
}

/** Tells the model what it got and how to read on (`page.text` & co. are chunked by offset). */
function truncationNote(r: Record<string, unknown>, shown: number): string {
  if (r.truncated !== true) return '';
  const offset = typeof r.offset === 'number' ? r.offset : 0;
  if (typeof r.length !== 'number' || typeof r.nextOffset !== 'number') return '\n[truncated]';
  return `\n[truncated: showing characters ${offset}-${offset + shown} of ${r.length}; call again with offset=${r.nextOffset} for more]`;
}
