import { type ErrorCode, TabctlError, type WireError } from '@tabctl/protocol';
import { errorMessage } from '../browser/api.js';

/** Known browser error messages → tabctl error codes (Chromium and Firefox wordings). */
const BROWSER_ERRORS: readonly [RegExp, ErrorCode, string?][] = [
  [
    /no tab with (given )?id|invalid tab id/i,
    'E_TAB_NOT_FOUND',
    'List controlled tabs with `tabctl tab list`.',
  ],
  [/no group with id|invalid group id/i, 'E_NO_GROUP'],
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
