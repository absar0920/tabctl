import { describe, expect, it } from 'vitest';
import {
  COMMANDS,
  methodFromToolName,
  selectToolCommands,
  TOOL_FORMATS,
  toGeminiSchema,
  toolName,
  toToolDefinitions,
} from '../src/index.js';

const SAMPLE = ['tab.open', 'el.click', 'batch'];

describe('toToolDefinitions', () => {
  it.each(TOOL_FORMATS)('%s export matches snapshot', (format) => {
    expect(toToolDefinitions(format, { methods: SAMPLE })).toMatchSnapshot();
  });

  it('exports the same tool set for every format', () => {
    const names = selectToolCommands().map((c) => toolName(c.method));
    expect(toToolDefinitions('openai').map((t) => t.function.name)).toEqual(names);
    expect(toToolDefinitions('anthropic').map((t) => t.name)).toEqual(names);
    expect(toToolDefinitions('mcp').map((t) => t.name)).toEqual(names);
    expect(toToolDefinitions('json-schema').map((t) => t.name)).toEqual(names);
    const gemini = toToolDefinitions('gemini');
    expect(gemini).toHaveLength(1);
    expect(gemini[0]?.functionDeclarations.map((f) => f.name)).toEqual(names);
  });

  it('excludes non-agent commands unless includeAll', () => {
    const names = toToolDefinitions('anthropic').map((t) => t.name);
    expect(names).not.toContain('events_subscribe');
    expect(names).not.toContain('daemon_stop');
    expect(names).toContain('tab_open');
    expect(toToolDefinitions('anthropic', { includeAll: true })).toHaveLength(COMMANDS.length);
  });

  it('filters by exact method and namespace prefix', () => {
    const names = toToolDefinitions('anthropic', { methods: ['tab.', 'el.click'] }).map((t) => t.name);
    expect(names).toContain('tab_open');
    expect(names).toContain('el_click');
    expect(names).not.toContain('el_fill');
    expect(names.every((n) => n.startsWith('tab_') || n === 'el_click')).toBe(true);
  });

  it('does not leak registry objects (exports are deep copies)', () => {
    const [tool] = toToolDefinitions('anthropic', { methods: ['tab.open'] });
    (tool?.input_schema.properties as Record<string, unknown>).url = 'mutated';
    expect(
      toToolDefinitions('anthropic', { methods: ['tab.open'] })[0]?.input_schema.properties?.url,
    ).not.toBe('mutated');
  });

  it('produces Gemini-compatible schemas only (no additionalProperties, upper-case types)', () => {
    const [tool] = toToolDefinitions('gemini');
    const text = JSON.stringify(tool);
    expect(text).not.toContain('additionalProperties');
    expect(text).not.toMatch(/"type":"(string|object|integer|array|boolean|number)"/);
  });

  it('marks MCP annotations from registry flags', () => {
    const byName = new Map(toToolDefinitions('mcp').map((t) => [t.name, t]));
    expect(byName.get('page_map')?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(byName.get('tab_close')?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
  });

  it('mentions required capabilities in descriptions', () => {
    const [pdf] = toToolDefinitions('openai', { methods: ['capture.pdf'] });
    expect(pdf?.function.description).toContain('Requires browser capability: debugger');
  });
});

describe('toGeminiSchema', () => {
  it('converts unions, nullables and untyped values', () => {
    expect(toGeminiSchema({ type: ['string', 'null'], description: 'd' })).toEqual({
      type: 'STRING',
      nullable: true,
      description: 'd',
    });
    expect(toGeminiSchema({ type: ['string', 'number'] })).toEqual({
      anyOf: [{ type: 'STRING' }, { type: 'NUMBER' }],
    });
    expect(toGeminiSchema({ description: 'any' }).anyOf).toHaveLength(4);
    expect(toGeminiSchema({ type: 'integer', enum: [1, 2] })).toEqual({ type: 'INTEGER' });
  });
});

describe('tool names', () => {
  it('maps tool names back to methods', () => {
    for (const c of COMMANDS) expect(methodFromToolName(toolName(c.method))).toBe(c.method);
    expect(methodFromToolName('el_scrollIntoView')).toBe('el.scrollIntoView');
    expect(methodFromToolName('nope')).toBeUndefined();
  });
});
