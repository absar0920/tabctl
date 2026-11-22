import { type ErrorCode, TabctlError, type WireError } from '@tabctl/protocol';
import { errorMessage } from '../browser/api.js';

/**
 * Chromium refuses `chrome.debugger` on a tab that has a frame of another extension in it (e.g. a password
 * manager's inline menu or a wallet), and detaches from it when such a frame appears.
 */
const EXTENSION_FRAME_BLOCK = /chrome-extension:\/\/ URL of different extension/i;

/** Whether the browser refused the debugger because the page contains another extension's frame. */
export function isExtensionFrameBlock(error: unknown): boolean {
  return EXTENSION_FRAME_BLOCK.test(errorMessage(error));
}

/** Known browser error messages → tabctl error codes (Chromium and Firefox wordings). */
const BROWSER_ERRORS: readonly [RegExp, ErrorCode, string?][] = [
  [
    /no tab with (given )?id|invalid tab id/i,
    'E_TAB_NOT_FOUND',
    'List controlled tabs with `tabctl tab list`.',
  ],
  [/no group with id|invalid group id/i, 'E_NO_GROUP'],
  [
    EXTENSION_FRAME_BLOCK,
    'E_PERMISSION',
    'The page contains a frame of another extension (a password manager, wallet or ad blocker), so the browser refuses the debugger here. tabctl uses page scripts instead where it can; commands that only exist in the debugger fail on this page. Disable that extension on the site to use them.',
  ],
  [
    /showing error page/i,
    'E_NAVIGATION',
    "The tab shows the browser's own error page (the site refused the request, e.g. HTTP 403/429 with an empty body, or the load failed), so there is no page to work with. Check `httpStatus` in the navigation result, then retry later or navigate elsewhere.",
  ],
  [
    /illegal url/i,
    'E_PERMISSION',
    'The browser does not let extensions open this URL (Firefox blocks data: and some about: URLs for extensions). Serve the page over http(s) instead, e.g. from a local file server.',
  ],
  [
    /cannot access|cannot be scripted|missing host permission|extensions gallery|privileged|permission/i,
    'E_PERMISSION',
    'Browser-internal pages (chrome://, about:, the web store) cannot be automated; navigate to a web page first.',
  ],
  [
    /another debugger is already attached/i,
    'E_PERMISSION',
    'Close DevTools for this tab (or the other debugging client), or set the debugger option to "never".',
  ],
  [/tabs cannot be edited right now/i, 'E_INTERNAL', 'The user is dragging a tab; retry in a moment.'],
  [
    /frame with id \d+ (is not found|was removed)|document (was|has been) (unloaded|replaced)|execution context was destroyed|cannot find context with specified id|inspected target navigated or closed/i,
    'E_NAVIGATION',
  ],
];

/** Converts anything thrown by a handler or browser API into a {@link TabctlError}. */
export function toTabctlError(error: unknown): TabctlError {
  if (error instanceof TabctlError) return error;
  const message = errorMessage(error);
  for (const [re, code, hint] of BROWSER_ERRORS) {
    if (re.test(message)) return new TabctlError(code, message, { hint, cause: error });
  }
  return new TabctlError('E_INTERNAL', message || 'Unknown error', { cause: error });
}

export const toWireError = (error: unknown): WireError => toTabctlError(error).toWire();
