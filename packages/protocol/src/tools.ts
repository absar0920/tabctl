import { TabctlError } from './errors.js';
import { COMMANDS, getCommand } from './registry/index.js';
import type { CommandSpec } from './registry/types.js';
import { cloneJson, type JsonSchema, type ObjectSchema } from './schema.js';

/**
 * Tool-definition export: turns the command registry into tool declarations for any LLM stack, so
 * tabctl stays model and provider agnostic. Tool names are methods with `.` replaced by `_`.
 */
export const TOOL_FORMATS = ['openai', 'anthropic', 'gemini', 'mcp', 'json-schema'] as const;
export type ToolFormat = (typeof TOOL_FORMATS)[number];

export interface OpenAITool {
  type: 'function';
  function: { name: string; description: string; parameters: JsonSchema };
}

export interface AnthropicTool {
  name: string;
  description: string;
  input_schema: JsonSchema;
}

/** Gemini `Schema` (OpenAPI subset: upper-case types, `nullable`, no `additionalProperties`). */
export interface GeminiSchema {
  type?: 'STRING' | 'NUMBER' | 'INTEGER' | 'BOOLEAN' | 'OBJECT' | 'ARRAY';
  description?: string;
  nullable?: boolean;
  enum?: string[];
  properties?: Record<string, GeminiSchema>;
  required?: string[];
  items?: GeminiSchema;
  anyOf?: GeminiSchema[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
}

export interface GeminiFunctionDeclaration {
  name: string;
  description: string;
  /** Left out for commands without parameters: Gemini rejects an OBJECT with no properties. */
  parameters?: GeminiSchema;
}

/** One Gemini `Tool` holding every function declaration. */
export interface GeminiTool {
  functionDeclarations: GeminiFunctionDeclaration[];
}

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
}

export interface JsonSchemaTool {
  name: string;
  method: string;
  summary: string;
  description: string;
  inputSchema: JsonSchema & { $schema: string };
  result: string;
}

export interface ToolDefinitionsByFormat {
  openai: OpenAITool[];
  anthropic: AnthropicTool[];
  gemini: GeminiTool[];
  mcp: McpTool[];
  'json-schema': JsonSchemaTool[];
}

export interface ToolExportOptions {
  /** Only these methods; an entry ending in `.` is a namespace prefix (e.g. `tab.`). */
  methods?: readonly string[];
  /** Also export commands not meant for agents (daemon.stop, events.subscribe, tools). */
  includeAll?: boolean;
}

export const toolName = (method: string): string => method.replaceAll('.', '_');

const BY_TOOL_NAME = new Map(COMMANDS.map((c) => [toolName(c.method), c.method]));

/** Maps a tool name from an LLM tool call back to the wire method. */
export function methodFromToolName(name: string): string | undefined {
  return BY_TOOL_NAME.get(name);
}

/**
 * The wire method a name stands for: wire methods as they are, tool names (`tab_open`) mapped; unknown
 * names unchanged (they fail later with E_UNKNOWN_METHOD). Batch steps accept both (SPEC §2).
 */
export function canonicalMethod(name: string): string {
  return getCommand(name) ? name : (methodFromToolName(name) ?? name);
}

/**
 * A batch step's `params` as the method's params object. Steps may carry them as a JSON-encoded
 * object string: Gemini function declarations cannot declare a free-form object, so the Gemini
 * export types `steps[].params` as a STRING (SPEC §2). Throws E_INVALID_PARAMS for anything else.
 */
export function batchStepParams(params: unknown, where = 'params'): Record<string, unknown> | undefined {
  let value = params;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch (error) {
      throw new TabctlError('E_INVALID_PARAMS', `${where} is not valid JSON: ${(error as Error).message}`, {
        hint: 'Give params as an object, or as a JSON-encoded object string.',
      });
    }
  }
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TabctlError('E_INVALID_PARAMS', `${where} must be an object`, {
      hint: 'Give params as an object, or as a JSON-encoded object string.',
    });
  }
  return value as Record<string, unknown>;
}

/** Commands selected by the export options, in registry order. */
export function selectToolCommands(options: ToolExportOptions = {}): CommandSpec[] {
  const { methods, includeAll = false } = options;
  return COMMANDS.filter((c) => {
    if (!includeAll && !c.tool) return false;
    if (!methods || methods.length === 0) return true;
    return methods.some((m) => (m.endsWith('.') ? c.method.startsWith(m) : c.method === m));
  });
}

/** Tool description: summary, guidance, and capability caveats in one paragraph block. */
export function toolDescription(c: CommandSpec): string {
  let text = `${c.summary}\n\n${c.description}`;
  if (c.requires && c.requires.length > 0) {
    text += `\n\nRequires browser capability: ${c.requires.join(', ')} (otherwise fails with E_UNSUPPORTED).`;
  }
  if (c.evaluatesCode) {
    text +=
      '\n\nFails with E_PERMISSION if the user turned off "Allow JavaScript evaluation" in the extension options.';
  }
  text += `\n\nReturns: ${c.result}`;
  return text;
}

const plain = (schema: ObjectSchema): JsonSchema => cloneJson<JsonSchema>(schema);

const GEMINI_TYPES = {
  string: 'STRING',
  number: 'NUMBER',
  integer: 'INTEGER',
  boolean: 'BOOLEAN',
  object: 'OBJECT',
  array: 'ARRAY',
} as const;

/** A bare OBJECT (no properties): Gemini rejects it with "properties: should be non-empty for OBJECT type". */
const isEmptyGeminiObject = (s: GeminiSchema): boolean =>
  s.type === 'OBJECT' && Object.keys(s.properties ?? {}).length === 0;

/**
 * Converts a JSON schema to Gemini's OpenAPI-subset `Schema`. Gemini cannot declare a free-form
 * object, so an untyped value becomes STRING | NUMBER | BOOLEAN, and the free-form object branch of a
 * union is dropped (`batch` takes `steps[].params` as a JSON string for exactly this reason).
 */
export function toGeminiSchema(schema: JsonSchema): GeminiSchema {
  const out: GeminiSchema = {};
  const types =
    schema.type === undefined ? [] : typeof schema.type === 'string' ? [schema.type] : [...schema.type];
  const nonNull = types.filter((t) => t !== 'null');
  if (types.includes('null')) out.nullable = true;
  const branches: GeminiSchema[] =
    nonNull.length === 0
      ? // Untyped (any JSON value): Gemini needs explicit alternatives.
        [{ type: 'STRING' }, { type: 'NUMBER' }, { type: 'BOOLEAN' }]
      : nonNull.map((t) => ({ type: GEMINI_TYPES[t as keyof typeof GEMINI_TYPES] }));
  // In a union, a bare object branch can only be free-form: drop it (it has no properties to keep).
  const kept =
    branches.length > 1 && !schema.properties ? branches.filter((b) => !isEmptyGeminiObject(b)) : branches;
  if (kept.length === 1) out.type = kept[0]?.type;
  else out.anyOf = kept;
  if (schema.description !== undefined) out.description = schema.description;
  if (schema.enum?.every((v) => typeof v === 'string')) out.enum = [...(schema.enum as string[])];
  if (schema.default !== undefined) out.default = schema.default;
  for (const key of ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems'] as const) {
    if (schema[key] !== undefined) out[key] = schema[key];
  }
  if (schema.pattern !== undefined) out.pattern = schema.pattern;
  if (schema.properties) {
    out.properties = {};
    for (const [k, v] of Object.entries(schema.properties)) out.properties[k] = toGeminiSchema(v);
  }
  if (schema.required && schema.required.length > 0) out.required = [...schema.required];
  if (schema.items) out.items = toGeminiSchema(schema.items);
  return out;
}

const JSON_SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema';

/** Exports the registry as tool definitions for the given LLM framework / protocol. */
export function toToolDefinitions<F extends ToolFormat>(
  format: F,
  options: ToolExportOptions = {},
): ToolDefinitionsByFormat[F] {
  const commands = selectToolCommands(options);
  const build: { [K in ToolFormat]: () => ToolDefinitionsByFormat[K] } = {
    openai: () =>
      commands.map((c) => ({
        type: 'function',
        function: { name: toolName(c.method), description: toolDescription(c), parameters: plain(c.params) },
      })),
    anthropic: () =>
      commands.map((c) => ({
        name: toolName(c.method),
        description: toolDescription(c),
        input_schema: plain(c.params),
      })),
    gemini: () => [
      {
        functionDeclarations: commands.map((c) => ({
          name: toolName(c.method),
          description: toolDescription(c),
          ...(Object.keys(c.params.properties).length > 0 && { parameters: toGeminiSchema(c.params) }),
        })),
      },
    ],
    mcp: () =>
      commands.map((c) => ({
        name: toolName(c.method),
        title: c.summary,
        description: toolDescription(c),
        inputSchema: plain(c.params),
        annotations: {
          title: c.summary,
          readOnlyHint: c.readOnly,
          destructiveHint: c.destructive,
          idempotentHint: c.readOnly,
          openWorldHint: true,
        },
      })),
    'json-schema': () =>
      commands.map((c) => ({
        name: toolName(c.method),
        method: c.method,
        summary: c.summary,
        description: c.description,
        inputSchema: { $schema: JSON_SCHEMA_DIALECT, ...plain(c.params) },
        result: c.result,
      })),
  };
  return build[format]();
}
