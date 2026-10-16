/** Stable error codes shared by daemon, extension, client and CLI. */
export const ErrorCode = {
  BadRequest: 'E_BAD_REQUEST',
  UnknownMethod: 'E_UNKNOWN_METHOD',
  InvalidParams: 'E_INVALID_PARAMS',
  Unauthorized: 'E_UNAUTHORIZED',
  NoBrowser: 'E_NO_BROWSER',
  AmbiguousBrowser: 'E_AMBIGUOUS_BROWSER',
  BrowserDisconnected: 'E_BROWSER_DISCONNECTED',
  NoGroup: 'E_NO_GROUP',
  TabNotControlled: 'E_TAB_NOT_CONTROLLED',
  TabNotFound: 'E_TAB_NOT_FOUND',
  RefNotFound: 'E_REF_NOT_FOUND',
  ElementNotFound: 'E_ELEMENT_NOT_FOUND',
  ElementNotInteractable: 'E_ELEMENT_NOT_INTERACTABLE',
  Timeout: 'E_TIMEOUT',
  Navigation: 'E_NAVIGATION',
  ScriptError: 'E_SCRIPT_ERROR',
  Unsupported: 'E_UNSUPPORTED',
  Permission: 'E_PERMISSION',
  Internal: 'E_INTERNAL',
  DaemonUnavailable: 'E_DAEMON_UNAVAILABLE',
  /** A JavaScript dialog (alert/confirm/prompt/beforeunload) blocks the page; handle it with dialog.accept/dismiss. */
  DialogOpen: 'E_DIALOG_OPEN',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** CLI process exit code for every error code. Success is 0. */
export const EXIT_CODES: Readonly<Record<ErrorCode, number>> = {
  E_INTERNAL: 1,
  E_BAD_REQUEST: 2,
  E_UNKNOWN_METHOD: 2,
  E_INVALID_PARAMS: 2,
  E_UNAUTHORIZED: 3,
  E_NO_BROWSER: 4,
  E_AMBIGUOUS_BROWSER: 4,
  E_BROWSER_DISCONNECTED: 4,
  E_NO_GROUP: 5,
  E_TAB_NOT_CONTROLLED: 5,
  E_TAB_NOT_FOUND: 5,
  E_REF_NOT_FOUND: 6,
  E_ELEMENT_NOT_FOUND: 6,
  E_ELEMENT_NOT_INTERACTABLE: 6,
  E_TIMEOUT: 7,
  E_NAVIGATION: 8,
  E_SCRIPT_ERROR: 9,
  E_UNSUPPORTED: 10,
  E_PERMISSION: 11,
  E_DAEMON_UNAVAILABLE: 12,
  E_DIALOG_OPEN: 13,
};

const CODES = new Set<string>(Object.values(ErrorCode));

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && CODES.has(value);
}

/** Exit code for an error code; unknown codes map to 1 (internal). */
export function exitCodeFor(code: string): number {
  return isErrorCode(code) ? EXIT_CODES[code] : 1;
}

/** Error object as it travels on the wire. `hint` is a short, actionable suggestion for humans and agents. */
export interface WireError {
  code: ErrorCode;
  message: string;
  hint?: string;
  data?: unknown;
}

/** Default hints for codes where the remedy is always the same. */
const DEFAULT_HINTS: Partial<Record<ErrorCode, string>> = {
  E_UNAUTHORIZED: 'Pass the token from ~/.config/tabctl/token (tabctl does this automatically) or --token.',
  E_NO_BROWSER:
    'No browser is connected. Start one with `tabctl launch` or install the extension; see `tabctl doctor`.',
  E_AMBIGUOUS_BROWSER:
    'Several browsers are connected. Pick one with --browser <id|label|name> or `tabctl browser use`.',
  E_NO_GROUP: 'Create an agent tab group first: `tabctl group create` (or `tabctl open <url>`).',
  E_TAB_NOT_CONTROLLED: 'Only tabs inside an agent tab group can be controlled. See `tabctl tab list`.',
  E_REF_NOT_FOUND: 'Element refs expire on navigation or DOM changes. Run `tabctl map` again.',
  E_DAEMON_UNAVAILABLE: 'Start the daemon with `tabctl daemon start` or check `tabctl doctor`.',
  E_DIALOG_OPEN: 'Close it with `tabctl dialog accept` or `tabctl dialog dismiss`.',
};

export interface TabctlErrorOptions {
  hint?: string | undefined;
  data?: unknown;
  cause?: unknown;
}

/** The single error type thrown across tabctl. Converts losslessly to and from {@link WireError}. */
export class TabctlError extends Error {
  override readonly name = 'TabctlError';
  readonly code: ErrorCode;
  readonly hint: string | undefined;
  readonly data: unknown;

  constructor(code: ErrorCode, message: string, options: TabctlErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.hint = options.hint ?? DEFAULT_HINTS[code];
    this.data = options.data;
  }

  get exitCode(): number {
    return EXIT_CODES[this.code];
  }

  toWire(): WireError {
    const wire: WireError = { code: this.code, message: this.message };
    if (this.hint !== undefined) wire.hint = this.hint;
    if (this.data !== undefined) wire.data = this.data;
    return wire;
  }

  static fromWire(wire: WireError): TabctlError {
    const code = isErrorCode(wire.code) ? wire.code : ErrorCode.Internal;
    return new TabctlError(code, String(wire.message ?? 'Unknown error'), {
      hint: wire.hint,
      data: wire.data,
    });
  }

  /** Wraps anything thrown into a TabctlError (non-tabctl errors become E_INTERNAL). */
  static from(error: unknown, fallback: ErrorCode = ErrorCode.Internal): TabctlError {
    if (error instanceof TabctlError) return error;
    if (error instanceof Error) return new TabctlError(fallback, error.message, { cause: error });
    return new TabctlError(fallback, String(error));
  }
}

export function isTabctlError(error: unknown): error is TabctlError {
  return error instanceof TabctlError;
}
