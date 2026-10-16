import { ErrorCode, TabctlError } from './errors.js';

/**
 * Parsed element locator (SPEC §6). Grammar:
 *
 * | input                          | kind  |
 * |--------------------------------|-------|
 * | `e12k3f`, `ref=e12k3f`         | ref (from `page.map` & co.: `e<n>` + the document's 3-char tag) |
 * | `css=<selector>`, or starts with `#`, `.`, `[` | css |
 * | `text=Sign in` / `text="Sign in"` | text (substring, case-insensitive / exact) |
 * | `role=button[name="Save"]`     | role (+ accessible name and ARIA attributes) |
 * | `xpath=<expr>`, or starts with `//` or `(//` | xpath |
 * | anything else                  | css |
 *
 * Role names: `[name="Save"]` matches a case-insensitive substring of the accessible name, a trailing
 * `s` (`[name="Save"s]`) requires an exact case-sensitive match. Other attributes (`level=2`,
 * `checked=true`, `expanded=false`...) are passed through as typed values.
 */
export type Locator =
  | { kind: 'ref'; ref: string }
  | { kind: 'css'; selector: string }
  | { kind: 'text'; text: string; exact: boolean }
  | {
      kind: 'role';
      role: string;
      name?: string;
      exact: boolean;
      attrs: Record<string, string | number | boolean>;
    }
  | { kind: 'xpath'; expression: string };

export type LocatorKind = Locator['kind'];

/**
 * Refs are `e<n>` plus a 3-char tag of the document that issued them (a letter, then two letters or
 * digits), so a ref copied from an earlier page can never name an element of the current one. A bare
 * `e<n>` still parses as a ref (it then fails with E_REF_NOT_FOUND and a hint) rather than as CSS.
 */
export const REF_PATTERN = /^e\d+(?:[a-z][a-z0-9]{2})?$/;
const REF_RE = REF_PATTERN;
const ROLE_RE = /^([a-z][a-z-]*)/;

const invalid = (input: string, why: string): TabctlError =>
  new TabctlError(ErrorCode.InvalidParams, `Invalid locator ${JSON.stringify(input)}: ${why}`, {
    hint: 'Use a ref from `tabctl map` (like e12k3f), css=<selector>, text=<text>, role=button[name="Save"] or xpath=<expr>.',
  });

/** Reads a quoted string starting at `start` (which holds the quote). Returns value and end index. */
function readQuoted(src: string, start: number): { value: string; end: number } | undefined {
  const quote = src[start];
  let value = '';
  for (let i = start + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\' && i + 1 < src.length) {
      value += src[++i];
    } else if (ch === quote) {
      return { value, end: i + 1 };
    } else {
      value += ch;
    }
  }
  return undefined;
}

function parseScalar(raw: string): string | number | boolean {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw !== '' && Number.isFinite(Number(raw))) return Number(raw);
  return raw;
}

function parseRole(input: string, body: string): Locator {
  const m = ROLE_RE.exec(body);
  if (!m) throw invalid(input, 'expected a role name such as button, link, textbox');
  const role = m[1] as string;
  const attrs: Record<string, string | number | boolean> = {};
  let name: string | undefined;
  let exact = false;
  let i = role.length;
  while (i < body.length) {
    if (body[i] !== '[') throw invalid(input, `unexpected ${JSON.stringify(body.slice(i))} after role`);
    i++;
    const keyMatch = /^\s*([A-Za-z-]+)\s*/.exec(body.slice(i));
    if (!keyMatch) throw invalid(input, 'expected an attribute name inside [...]');
    const key = keyMatch[1] as string;
    i += keyMatch[0].length;
    let value: string | number | boolean = true;
    let caseFlag: 'i' | 's' | undefined;
    if (body[i] === '=') {
      i++;
      while (body[i] === ' ') i++;
      if (body[i] === '"' || body[i] === "'") {
        const q = readQuoted(body, i);
        if (!q) throw invalid(input, 'unterminated quoted value');
        value = q.value;
        i = q.end;
        if (body[i] === 'i' || body[i] === 's') caseFlag = body[i++] as 'i' | 's';
      } else {
        const end = body.indexOf(']', i);
        if (end === -1) throw invalid(input, 'missing ]');
        value = parseScalar(body.slice(i, end).trim());
        i = end;
      }
      while (body[i] === ' ') i++;
    }
    if (body[i] !== ']') throw invalid(input, 'missing ]');
    i++;
    if (key === 'name') {
      name = String(value);
      exact = caseFlag === 's';
    } else {
      attrs[key] = value;
    }
  }
  return name === undefined
    ? { kind: 'role', role, exact, attrs }
    : { kind: 'role', role, name, exact, attrs };
}

function unquoteText(input: string, body: string): Locator {
  const first = body[0];
  if ((first === '"' || first === "'") && body.length >= 2) {
    const q = readQuoted(body, 0);
    if (!q || q.end !== body.length)
      throw invalid(input, 'unterminated or trailing characters after quoted text');
    return { kind: 'text', text: q.value, exact: true };
  }
  return { kind: 'text', text: body, exact: false };
}

/** Parses a locator string. Throws {@link TabctlError} with `E_INVALID_PARAMS` on malformed input. */
export function parseLocator(input: string): Locator {
  const src = input.trim();
  if (src === '') throw invalid(input, 'empty locator');
  if (REF_RE.test(src)) return { kind: 'ref', ref: src };

  const eq = src.indexOf('=');
  if (eq > 0) {
    const engine = src.slice(0, eq);
    const body = src.slice(eq + 1).trim();
    switch (engine) {
      case 'ref':
        if (!REF_RE.test(body)) throw invalid(input, 'refs look like e12k3f (as printed by tabctl map)');
        return { kind: 'ref', ref: body };
      case 'css':
        if (!body) throw invalid(input, 'empty CSS selector');
        return { kind: 'css', selector: body };
      case 'text':
        if (!body) throw invalid(input, 'empty text');
        return unquoteText(input, body);
      case 'role':
        return parseRole(input, body);
      case 'xpath':
        if (!body) throw invalid(input, 'empty XPath expression');
        return { kind: 'xpath', expression: body };
    }
  }
  if (src.startsWith('//') || src.startsWith('(//')) return { kind: 'xpath', expression: src };
  return { kind: 'css', selector: src };
}

const quote = (s: string): string => JSON.stringify(s);

/** Canonical string form; `parseLocator(locatorToString(l))` round-trips. */
export function locatorToString(locator: Locator): string {
  switch (locator.kind) {
    case 'ref':
      return locator.ref;
    case 'css':
      return `css=${locator.selector}`;
    case 'text':
      return locator.exact ? `text=${quote(locator.text)}` : `text=${locator.text}`;
    case 'xpath':
      return `xpath=${locator.expression}`;
    case 'role': {
      let out = `role=${locator.role}`;
      if (locator.name !== undefined) out += `[name=${quote(locator.name)}${locator.exact ? 's' : ''}]`;
      for (const [k, v] of Object.entries(locator.attrs)) {
        out += v === true ? `[${k}]` : typeof v === 'string' ? `[${k}=${quote(v)}]` : `[${k}=${v}]`;
      }
      return out;
    }
  }
}
