/**
 * A tiny JSON-schema subset used for command params: type, properties, required, enum, items,
 * minimum/maximum, minLength/maxLength, minItems/maxItems, pattern, default, additionalProperties.
 * Schemas are compiled once into closures and cached, so validation is a straight walk.
 */

export type JsonType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null';

export interface JsonSchema {
  type?: JsonType | readonly JsonType[];
  description?: string;
  default?: unknown;
  enum?: readonly (string | number | boolean | null)[];
  properties?: Readonly<Record<string, JsonSchema>>;
  required?: readonly string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  examples?: readonly unknown[];
}

/** The root schema of every command's params. */
export interface ObjectSchema extends JsonSchema {
  type: 'object';
  properties: Readonly<Record<string, JsonSchema>>;
  required?: readonly string[];
  additionalProperties: false;
}

export interface ValidationIssue {
  /** JSON-pointer-ish path, e.g. `steps[0].method`; empty string for the root. */
  path: string;
  message: string;
}

export type ValidationResult<T = unknown> = { ok: true; value: T } | { ok: false; errors: ValidationIssue[] };

export interface ValidateOptions {
  /** Fill in `default` values for missing properties (default: true). */
  applyDefaults?: boolean;
  /**
   * Lenient input for CLIs and LLMs: numeric/boolean strings are converted when the schema wants a
   * number/integer/boolean, and a scalar is wrapped into a one-element array when the schema wants an array.
   */
  coerce?: boolean;
}

type Check = (
  value: unknown,
  path: string,
  errors: ValidationIssue[],
  opts: Required<ValidateOptions>,
) => unknown;

const typeOf = (v: unknown): JsonType => {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  const t = typeof v;
  if (t === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return t as JsonType;
};

const matchesType = (actual: JsonType, wanted: JsonType): boolean =>
  actual === wanted || (wanted === 'number' && actual === 'integer');

const join = (path: string, key: string | number): string =>
  typeof key === 'number' ? `${path}[${key}]` : path ? `${path}.${key}` : key;

const describe = (v: unknown): string => {
  const s = JSON.stringify(v);
  return s === undefined ? String(v) : s.length > 40 ? `${s.slice(0, 37)}...` : s;
};

function coerceTo(value: unknown, types: readonly JsonType[]): unknown {
  if (typeof value === 'string') {
    const s = value.trim();
    if ((types.includes('number') || types.includes('integer')) && s !== '' && Number.isFinite(Number(s))) {
      return Number(s);
    }
    if (types.includes('boolean') && (s === 'true' || s === 'false')) return s === 'true';
    if (types.includes('null') && s === 'null') return null;
  }
  if (types.includes('array') && !Array.isArray(value) && value !== undefined) return [value];
  return value;
}

/** Deep copy of a JSON value (defaults and schemas are plain JSON). */
export const cloneJson = <T>(value: T): T =>
  typeof value === 'object' && value !== null ? (JSON.parse(JSON.stringify(value)) as T) : value;

const cache = new WeakMap<JsonSchema, Check>();

function compileSchema(schema: JsonSchema): Check {
  const cached = cache.get(schema);
  if (cached) return cached;

  const types: readonly JsonType[] | undefined =
    schema.type === undefined ? undefined : typeof schema.type === 'string' ? [schema.type] : schema.type;
  const enumSet = schema.enum ? new Set<unknown>(schema.enum) : undefined;
  const pattern = schema.pattern === undefined ? undefined : new RegExp(schema.pattern, 'u');
  const props = schema.properties
    ? Object.entries(schema.properties).map(([key, sub]) => ({ key, sub, check: compileSchema(sub) }))
    : [];
  const known = new Set(props.map((p) => p.key));
  const required = schema.required ?? [];
  const extra =
    typeof schema.additionalProperties === 'object' ? compileSchema(schema.additionalProperties) : undefined;
  const items = schema.items ? compileSchema(schema.items) : undefined;

  const check: Check = (input, path, errors, opts) => {
    let value = input;
    if (types) {
      if (opts.coerce) value = coerceTo(value, types);
      const actual = typeOf(value);
      if (!types.some((t) => matchesType(actual, t))) {
        errors.push({ path, message: `expected ${types.join(' or ')}, got ${actual}` });
        return value;
      }
    }
    if (enumSet && !enumSet.has(value)) {
      errors.push({
        path,
        message: `must be one of ${schema.enum?.map((x) => JSON.stringify(x)).join(', ')}; got ${describe(value)}`,
      });
      return value;
    }
    if (typeof value === 'number') {
      if (schema.minimum !== undefined && value < schema.minimum) {
        errors.push({ path, message: `must be >= ${schema.minimum}` });
      }
      if (schema.maximum !== undefined && value > schema.maximum) {
        errors.push({ path, message: `must be <= ${schema.maximum}` });
      }
    } else if (typeof value === 'string') {
      if (schema.minLength !== undefined && value.length < schema.minLength) {
        errors.push({
          path,
          message: schema.minLength === 1 ? 'must not be empty' : `must have length >= ${schema.minLength}`,
        });
      }
      if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        errors.push({ path, message: `must have length <= ${schema.maxLength}` });
      }
      if (pattern && !pattern.test(value)) errors.push({ path, message: `must match ${schema.pattern}` });
    } else if (Array.isArray(value)) {
      if (schema.minItems !== undefined && value.length < schema.minItems) {
        errors.push({ path, message: `must have at least ${schema.minItems} item(s)` });
      }
      if (schema.maxItems !== undefined && value.length > schema.maxItems) {
        errors.push({ path, message: `must have at most ${schema.maxItems} item(s)` });
      }
      if (items) {
        let out: unknown[] | undefined;
        for (let i = 0; i < value.length; i++) {
          const next = items(value[i], join(path, i), errors, opts);
          if (next !== value[i]) {
            out ??= value.slice();
            out[i] = next;
          }
        }
        if (out) value = out;
      }
    } else if (
      typeof value === 'object' &&
      value !== null &&
      (props.length > 0 || schema.additionalProperties !== undefined)
    ) {
      const obj = value as Record<string, unknown>;
      let out: Record<string, unknown> | undefined;
      const write = (key: string, v: unknown) => {
        out ??= { ...obj };
        out[key] = v;
      };
      for (const key of required) {
        if (obj[key] === undefined && schema.properties?.[key]?.default === undefined) {
          errors.push({ path: join(path, key), message: 'is required' });
        }
      }
      for (const { key, sub, check } of props) {
        const v = obj[key];
        if (v === undefined) {
          if (opts.applyDefaults && sub.default !== undefined) write(key, cloneJson(sub.default));
          continue;
        }
        const next = check(v, join(path, key), errors, opts);
        if (next !== v) write(key, next);
      }
      if (schema.additionalProperties !== undefined && schema.additionalProperties !== true) {
        for (const key of Object.keys(obj)) {
          if (known.has(key)) continue;
          if (extra) {
            const next = extra(obj[key], join(path, key), errors, opts);
            if (next !== obj[key]) write(key, next);
          } else {
            const hint = closest(key, known);
            errors.push({
              path: join(path, key),
              message: `unknown property${hint ? ` (did you mean "${hint}"?)` : ''}`,
            });
          }
        }
      }
      if (out) value = out;
    }
    return value;
  };
  cache.set(schema, check);
  return check;
}

/** Suggests the known key with the smallest edit distance (<= 2, relative to length), for friendly errors. */
function closest(key: string, known: Set<string>): string | undefined {
  let best: string | undefined;
  let bestDist = 3;
  const k = key.toLowerCase();
  for (const cand of known) {
    const d = editDistance(k, cand.toLowerCase());
    // Only suggest when the typo is small relative to the key (no "z" -> "x").
    if (d < bestDist && d * 2 < k.length) {
      bestDist = d;
      best = cand;
    }
  }
  return best;
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        (prev[j] as number) + 1,
        (cur[j - 1] as number) + 1,
        (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length] as number;
}

/**
 * Validates `value` against `schema`. Never mutates the input: when defaults or coercions apply, the
 * returned `value` is a copy with the changes.
 */
export function validate<T = unknown>(
  schema: JsonSchema,
  value: unknown,
  options: ValidateOptions = {},
): ValidationResult<T> {
  const opts: Required<ValidateOptions> = {
    applyDefaults: options.applyDefaults ?? true,
    coerce: options.coerce ?? false,
  };
  const errors: ValidationIssue[] = [];
  const out = compileSchema(schema)(value, '', errors, opts);
  return errors.length === 0 ? { ok: true, value: out as T } : { ok: false, errors };
}

/** Human/LLM readable one-line summary of validation issues. */
export function formatIssues(errors: readonly ValidationIssue[]): string {
  return errors.map((e) => (e.path ? `${e.path} ${e.message}` : e.message)).join('; ');
}
