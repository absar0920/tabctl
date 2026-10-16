import { TabctlError } from '@tabctl/protocol';

/**
 * Which URLs the agent may put into a tab, and which tabs it may never act on (SPEC §3).
 *
 * Extension pages (`chrome-extension:`, `moz-extension:`, …) run with the full WebExtension API. A
 * controlled tab showing one of tabctl's own pages would let `js.eval` (CDP can attach to the
 * extension's own pages) call `chrome.tabs`, `chrome.cookies`, `chrome.storage`, … and so escape the
 * agent tab groups. Browser-internal pages (`chrome:`, `about:config`, `file:`, `javascript:`) are no
 * business of a web agent either. Navigation targets are therefore allow-listed, and tabs that show an
 * extension page (however they got there) are refused.
 */

const EXTENSION_SCHEMES = new Set([
  'chrome-extension:',
  'moz-extension:',
  'safari-web-extension:',
  'ms-browser-extension:',
  'extension:',
]);

/** Schemes whose URL embeds another origin (`blob:https://a.test/uuid`). */
const NESTED_SCHEMES = new Set(['blob:', 'filesystem:', 'view-source:']);

/** Like the URL parser: strip leading/trailing C0 controls and spaces, drop tabs and newlines. */
function clean(url: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the URL standard strips exactly these.
  return url.replace(/^[\u0000- ]+|[\u0000- ]+$/g, '').replace(/[\t\n\r]/g, '');
}

function schemeOf(url: string): string | undefined {
  return /^([a-z][a-z0-9+.-]*:)/i.exec(url)?.[1]?.toLowerCase();
}

/** True when the URL is (or wraps) an extension page: never let the agent act on such a tab. */
export function isExtensionUrl(url: string | undefined): boolean {
  if (!url) return false;
  let current = clean(url);
  for (let depth = 0; depth < 4; depth++) {
    const scheme = schemeOf(current);
    if (scheme === undefined) return false;
    if (EXTENSION_SCHEMES.has(scheme)) return true;
    if (!NESTED_SCHEMES.has(scheme)) return false;
    current = current.slice(scheme.length);
  }
  return true;
}

/**
 * True for URLs the agent may open or navigate to: http(s), `data:`, `blob:` of a web origin and
 * `about:blank`. Everything else (extension pages, `chrome:`/`edge:`/`about:` pages, `file:`,
 * `javascript:`, `view-source:`, external protocol handlers) is refused.
 */
export function isNavigableUrl(url: string): boolean {
  const value = clean(url);
  const scheme = schemeOf(value);
  switch (scheme) {
    case 'http:':
    case 'https:':
    case 'data:':
      return true;
    case 'about:':
      return /^about:blank([?#].*)?$/is.test(value);
    case 'blob:': {
      const inner = schemeOf(value.slice('blob:'.length));
      return inner === 'http:' || inner === 'https:';
    }
    default:
      return false;
  }
}

/** Throws E_PERMISSION unless {@link isNavigableUrl}. */
export function assertNavigable(url: string): void {
  if (isNavigableUrl(url)) return;
  const scheme = schemeOf(clean(url)) ?? 'this';
  throw new TabctlError('E_PERMISSION', `tabctl does not open ${scheme} URLs in agent tabs.`, {
    hint: 'Use an http(s) URL (data: and about:blank work too). Serve local files over http, e.g. `python3 -m http.server`.',
  });
}

/** The error for a controlled tab that shows an extension page. */
export function extensionPageError(tabId: number): TabctlError {
  return new TabctlError(
    'E_PERMISSION',
    `Tab ${tabId} shows a browser extension page; tabctl does not act on it.`,
    {
      hint: 'Close that tab or remove it from the agent group, then use another tab.',
    },
  );
}
