/** Default cap on serialized script results (the wire frame limit is 64 MiB; leave room for the envelope). */
export const MAX_RESULT_BYTES = 16 * 1024 * 1024;

export interface JsonSafeResult {
  /** JSON text of the converted value. */
  json: string;
  /** Kind of the original value: typeof, plus null, array, node, date, error, regexp, map, set, promise. */
  type: string;
}

/**
 * Converts any JavaScript value into JSON text, never throwing on exotic values: DOM nodes become short
 * descriptions (`<button#save.primary>`), cycles `"[Circular]"`, functions `"[Function name]"`, Maps and
 * Sets plain objects/arrays, Errors `{name, message, stack}`, non-finite numbers and BigInts strings.
 * Throws when the JSON exceeds `maxBytes`.
 *
 * IMPORTANT: this function is injected into pages via `Function.prototype.toString` (CDP
 * callFunctionOn, scripting fallback), so it must stay fully self-contained: no imports, no references
 * to anything outside its own body.
 */
export function toJsonSafe(input: unknown, maxBytes: number): JsonSafeResult {
  const seen = new WeakSet<object>();
  const describeNode = (node: { nodeType: number; nodeName: string }): string => {
    if (node.nodeType === 1) {
      const el = node as unknown as Element;
      let out = `<${el.tagName.toLowerCase()}`;
      if (el.id) out += `#${el.id}`;
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean) : [];
      if (cls.length) out += `.${cls.slice(0, 3).join('.')}`;
      return `${out}>`;
    }
    if (node.nodeType === 3) return (node as unknown as Text).data;
    return node.nodeName;
  };
  const isNode = (v: object): v is { nodeType: number; nodeName: string } =>
    typeof (v as { nodeType?: unknown }).nodeType === 'number' &&
    typeof (v as { nodeName?: unknown }).nodeName === 'string';
  const tag = (v: object): string => Object.prototype.toString.call(v).slice(8, -1);

  const convert = (value: unknown, depth: number): unknown => {
    switch (typeof value) {
      case 'undefined':
        return null;
      case 'number':
        return Number.isFinite(value) ? value : String(value);
      case 'bigint':
        return `${value}n`;
      case 'symbol':
        return value.toString();
      case 'function':
        return `[Function ${(value as { name?: string }).name || 'anonymous'}]`;
      case 'string':
      case 'boolean':
        return value;
    }
    if (value === null) return null;
    const obj = value as object;
    if (seen.has(obj)) return '[Circular]';
    if (depth > 32) return `[${tag(obj)}]`;
    if (isNode(obj)) return describeNode(obj);
    if (typeof (obj as Window).window === 'object' && (obj as Window).window === obj) return '[Window]';
    const kind = tag(obj);
    if (kind === 'Date') return Number.isNaN((obj as Date).getTime()) ? null : (obj as Date).toISOString();
    if (kind === 'RegExp') return String(obj);
    if (kind === 'Promise') return '[Promise]';
    if (kind === 'Error' || obj instanceof Error) {
      const e = obj as Error;
      return { name: e.name, message: e.message, stack: e.stack ?? null };
    }
    seen.add(obj);
    try {
      if (typeof (obj as { toJSON?: unknown }).toJSON === 'function' && kind !== 'Object') {
        return convert((obj as { toJSON(): unknown }).toJSON(), depth + 1);
      }
      if (Array.isArray(obj) || ArrayBuffer.isView(obj) || kind === 'NodeList' || kind === 'HTMLCollection') {
        const list = Array.from(obj as ArrayLike<unknown>);
        return list.map((item) => convert(item, depth + 1));
      }
      if (kind === 'Map') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of obj as Map<unknown, unknown>)
          out[typeof k === 'string' ? k : String(convert(k, depth + 1))] = convert(v, depth + 1);
        return out;
      }
      if (kind === 'Set') return Array.from(obj as Set<unknown>, (v) => convert(v, depth + 1));
      if (kind === 'ArrayBuffer') return `[ArrayBuffer ${(obj as ArrayBuffer).byteLength} bytes]`;
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(obj)) {
        let v: unknown;
        try {
          v = (obj as Record<string, unknown>)[key];
        } catch (error) {
          v = `[Throws: ${(error as Error)?.message ?? String(error)}]`;
        }
        if (v !== undefined) out[key] = convert(v, depth + 1);
      }
      return out;
    } finally {
      seen.delete(obj);
    }
  };

  let type: string;
  if (input === null) type = 'null';
  else if (Array.isArray(input)) type = 'array';
  else if (typeof input === 'object') {
    const kind = Object.prototype.toString.call(input).slice(8, -1);
    type = isNode(input as object)
      ? 'node'
      : ((
          {
            Date: 'date',
            RegExp: 'regexp',
            Map: 'map',
            Set: 'set',
            Promise: 'promise',
            Error: 'error',
          } as Record<string, string>
        )[kind] ?? (input instanceof Error ? 'error' : 'object'));
  } else type = typeof input;

  const json = JSON.stringify(convert(input, 0)) ?? 'null';
  if (json.length > maxBytes) {
    throw new Error(
      `Result is too large (${json.length} bytes > ${maxBytes}). Return less data, e.g. slice arrays or pick fields.`,
    );
  }
  return { json, type };
}
