/** Pure text helpers shared by the mapper, locators and readers (no DOM access: unit-testable). */

/** Collapses every whitespace run to one space and trims. */
export const normalizeSpace = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Normalizes multi-line text: spaces collapsed per line, blank-line runs reduced to one blank line. */
export function normalizeBlock(s: string): string {
  return s
    .split('\n')
    .map((line) => line.replace(/[ \t\f\r ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Truncates to `max` characters with an ellipsis. */
export const truncate = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export interface CharWindow {
  text: string;
  /** Where the returned text starts (the requested offset, clamped to the length). */
  offset: number;
  /** Set when more text follows: pass it as `offset` to read the next chunk. */
  nextOffset?: number;
  /** True when more text follows the returned chunk. */
  truncated: boolean;
}

/** The chunk `[offset, offset + maxChars)` of `text` (all of the rest without `maxChars`). */
export function limitChars(text: string, maxChars: number | undefined, offset = 0): CharWindow {
  const start = Math.min(Math.max(0, Math.floor(offset)), text.length);
  const end = maxChars === undefined ? text.length : Math.min(text.length, start + maxChars);
  const chunk = start === 0 && end === text.length ? text : text.slice(start, end);
  return end < text.length
    ? { text: chunk, offset: start, nextOffset: end, truncated: true }
    : { text: chunk, offset: start, truncated: false };
}

export type TextMatcher = (normalizedText: string) => boolean;

/**
 * Text locator semantics (SPEC §6): `exact` = whole normalized text equal (case-sensitive), otherwise a
 * case-insensitive substring.
 */
export function textMatcher(text: string, exact: boolean): TextMatcher {
  const wanted = normalizeSpace(text);
  if (exact) return (t) => t === wanted;
  const lower = wanted.toLowerCase();
  return (t) => t.toLowerCase().includes(lower);
}

/** Accessible-name matcher for `role=x[name="..."]`: substring (case-insensitive) or exact with `s`. */
export function nameMatcher(name: string, exact: boolean): TextMatcher {
  if (exact) return (n) => n === name;
  const lower = normalizeSpace(name).toLowerCase();
  return (n) => n.toLowerCase().includes(lower);
}

/** Builds a matcher from a user regex (`/body/flags` or a bare pattern, case-insensitive by default). */
export function regexMatcher(source: string): TextMatcher {
  const m = /^\/(.+)\/([dgimsuvy]*)$/.exec(source);
  const re = m ? new RegExp(m[1] as string, (m[2] ?? '').replace(/[gy]/g, '')) : new RegExp(source, 'i');
  return (t) => re.test(t);
}
