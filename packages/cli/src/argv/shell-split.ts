import { TabctlError } from '@tabctl/protocol';

/**
 * Splits a command line into words like a POSIX shell would for simple input: single quotes are
 * literal, double quotes allow `\"` and `\\` escapes, a backslash outside quotes escapes the next
 * character. No expansion, globbing or redirection. Used for `batch -e "<command line>"` and stdin steps.
 */
export function shellSplit(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inWord = false;
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      else cur += ch;
    } else if (quote === '"') {
      if (ch === '"') quote = undefined;
      else if (ch === '\\' && (line[i + 1] === '"' || line[i + 1] === '\\' || line[i + 1] === '$')) {
        cur += line[++i];
      } else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (ch === '\\' && i + 1 < line.length) {
      cur += line[++i];
      inWord = true;
    } else if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      if (inWord) out.push(cur);
      cur = '';
      inWord = false;
    } else {
      cur += ch;
      inWord = true;
    }
  }
  if (quote) throw new TabctlError('E_INVALID_PARAMS', `Unterminated ${quote} quote in: ${line}`);
  if (inWord) out.push(cur);
  return out;
}
