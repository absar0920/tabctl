import { describe, expect, it } from 'vitest';
import { formatIssues, type JsonSchema, validate } from '../src/index.js';

const params: JsonSchema = {
  type: 'object',
  properties: {
    url: { type: 'string', minLength: 1, description: 'u' },
    active: { type: 'boolean', default: false, description: 'a' },
    count: { type: 'integer', minimum: 1, maximum: 3, description: 'c' },
    ratio: { type: 'number', description: 'r' },
    wait: { type: 'string', enum: ['none', 'load'], default: 'load', description: 'w' },
    tags: {
      type: 'array',
      items: { type: 'string', pattern: '^[a-z]+$' },
      minItems: 1,
      maxItems: 2,
      description: 't',
    },
    clip: {
      type: 'object',
      properties: { x: { type: 'number' }, y: { type: 'number' } },
      required: ['x', 'y'],
      additionalProperties: false,
      description: 'clip',
    },
    any: { description: 'anything' },
    maybe: { type: ['string', 'null'], description: 'nullable' },
  },
  required: ['url'],
  additionalProperties: false,
};

const errorsOf = (value: unknown, opts = {}) => {
  const r = validate(params, value, opts);
  return r.ok ? [] : r.errors;
};

describe('validate', () => {
  it('accepts valid input and applies defaults without mutating the input', () => {
    const input = { url: 'https://x' };
    const r = validate(params, input);
    expect(r).toEqual({ ok: true, value: { url: 'https://x', active: false, wait: 'load' } });
    expect(input).toEqual({ url: 'https://x' });
  });

  it('returns the same object when nothing changes', () => {
    const input = { url: 'x', active: true, wait: 'none' };
    const r = validate(params, input);
    expect(r.ok && r.value).toBe(input);
  });

  it('can skip defaults', () => {
    expect(validate(params, { url: 'x' }, { applyDefaults: false })).toEqual({
      ok: true,
      value: { url: 'x' },
    });
  });

  it('clones object defaults so callers cannot share state', () => {
    const s: JsonSchema = { type: 'object', properties: { list: { type: 'array', default: [] } } };
    const a = validate<{ list: unknown[] }>(s, {});
    const b = validate<{ list: unknown[] }>(s, {});
    expect(a.ok && b.ok && a.value.list !== b.value.list).toBe(true);
  });

  it('reports required, type, enum, range, length, pattern and item errors with paths', () => {
    expect(errorsOf({})).toEqual([{ path: 'url', message: 'is required' }]);
    expect(errorsOf({ url: '' })).toEqual([{ path: 'url', message: 'must not be empty' }]);
    expect(errorsOf({ url: 1 })).toEqual([{ path: 'url', message: 'expected string, got integer' }]);
    expect(errorsOf({ url: 'x', count: 1.5 })).toEqual([
      { path: 'count', message: 'expected integer, got number' },
    ]);
    expect(errorsOf({ url: 'x', count: 9 })).toEqual([{ path: 'count', message: 'must be <= 3' }]);
    expect(errorsOf({ url: 'x', count: 0 })).toEqual([{ path: 'count', message: 'must be >= 1' }]);
    expect(errorsOf({ url: 'x', wait: 'idle' })).toEqual([
      { path: 'wait', message: 'must be one of "none", "load"; got "idle"' },
    ]);
    expect(errorsOf({ url: 'x', tags: [] })).toEqual([
      { path: 'tags', message: 'must have at least 1 item(s)' },
    ]);
    expect(errorsOf({ url: 'x', tags: ['a', 'b', 'c'] })).toEqual([
      { path: 'tags', message: 'must have at most 2 item(s)' },
    ]);
    expect(errorsOf({ url: 'x', tags: ['ok', 'NO'] })).toEqual([
      { path: 'tags[1]', message: 'must match ^[a-z]+$' },
    ]);
    expect(errorsOf({ url: 'x', clip: { x: 1 } })).toEqual([{ path: 'clip.y', message: 'is required' }]);
    expect(errorsOf('nope')).toEqual([{ path: '', message: 'expected object, got string' }]);
  });

  it('accepts integers for number and multi-type unions', () => {
    expect(errorsOf({ url: 'x', ratio: 2 })).toEqual([]);
    expect(errorsOf({ url: 'x', maybe: null })).toEqual([]);
    expect(errorsOf({ url: 'x', maybe: 3 })).toEqual([
      { path: 'maybe', message: 'expected string or null, got integer' },
    ]);
    expect(errorsOf({ url: 'x', any: { deep: [1, 'a'] } })).toEqual([]);
  });

  it('rejects unknown properties with a suggestion', () => {
    expect(errorsOf({ url: 'x', actve: true })).toEqual([
      { path: 'actve', message: 'unknown property (did you mean "active"?)' },
    ]);
    expect(errorsOf({ url: 'x', zzzzzz: 1 })).toEqual([{ path: 'zzzzzz', message: 'unknown property' }]);
    expect(errorsOf({ url: 'x', clip: { x: 1, y: 2, z: 3 } })).toEqual([
      { path: 'clip.z', message: 'unknown property' },
    ]);
  });

  it('supports additionalProperties as a schema', () => {
    const s: JsonSchema = { type: 'object', additionalProperties: { type: 'number' } };
    expect(validate(s, { a: 1, b: 2 }).ok).toBe(true);
    expect(validate(s, { a: 'x' })).toEqual({
      ok: false,
      errors: [{ path: 'a', message: 'expected number, got string' }],
    });
    expect(validate(s, { a: '5' }, { coerce: true })).toEqual({ ok: true, value: { a: 5 } });
  });

  it('collects multiple errors at once', () => {
    expect(errorsOf({ count: 'x', wait: 1 })).toHaveLength(3);
  });

  it('coerces CLI/LLM strings and scalars when asked', () => {
    const r = validate(
      params,
      { url: 'x', count: '2', active: 'true', ratio: ' 1.5 ', tags: 'abc', maybe: 'null' },
      {
        coerce: true,
      },
    );
    expect(r).toEqual({
      ok: true,
      value: { url: 'x', count: 2, active: true, ratio: 1.5, tags: ['abc'], maybe: null, wait: 'load' },
    });
    expect(errorsOf({ url: 'x', count: 'two' }, { coerce: true })).toEqual([
      { path: 'count', message: 'expected integer, got string' },
    ]);
    expect(errorsOf({ url: 'x', count: '2' })).toEqual([
      { path: 'count', message: 'expected integer, got string' },
    ]);
    expect(errorsOf({ url: 'x', count: '' }, { coerce: true })).toHaveLength(1);
  });

  it('coerces inside arrays and nested objects', () => {
    const s: JsonSchema = {
      type: 'object',
      properties: {
        nums: { type: 'array', items: { type: 'number' } },
        nested: { type: 'object', properties: { on: { type: 'boolean' } } },
      },
    };
    expect(validate(s, { nums: ['1', 2], nested: { on: 'false' } }, { coerce: true })).toEqual({
      ok: true,
      value: { nums: [1, 2], nested: { on: false } },
    });
  });

  it('formats issues on one line', () => {
    expect(
      formatIssues([
        { path: 'url', message: 'is required' },
        { path: '', message: 'expected object, got string' },
      ]),
    ).toBe('url is required; expected object, got string');
  });

  it('is fast enough for per-request validation', () => {
    const input = { url: 'https://example.com', count: 2, tags: ['a', 'b'], clip: { x: 1, y: 2 } };
    validate(params, input);
    const start = performance.now();
    for (let i = 0; i < 20_000; i++) validate(params, input);
    const perCallUs = ((performance.now() - start) / 20_000) * 1000;
    expect(perCallUs).toBeLessThan(50);
  });
});
