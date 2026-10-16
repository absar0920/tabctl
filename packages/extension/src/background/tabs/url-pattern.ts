import { TabctlError } from '@tabctl/protocol';

/**
 * Compiles a URL pattern: `/regex/flags`, a glob with `*` (matches the whole URL), or a plain
 * substring. Used by tab.wait, wait.url and friends.
 */
export function compileUrlPattern(pattern: string): (url: string) => boolean {
  const regex = /^\/(.+)\/([dgimsuvy]*)$/.exec(pattern);
  if (regex) {
    let re: RegExp;
    try {
      re = new RegExp(regex[1] as string, (regex[2] ?? '').replace(/[gy]/g, ''));
    } catch (error) {
      throw new TabctlError('E_INVALID_PARAMS', `Invalid URL regex ${pattern}: ${(error as Error).message}`);
    }
    return (url) => re.test(url);
  }
  if (pattern.includes('*')) {
    const source = pattern
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    const re = new RegExp(`^${source}$`);
    return (url) => re.test(url);
  }
  return (url) => url.includes(pattern);
}
