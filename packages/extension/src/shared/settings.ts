import {
  DEFAULT_EXTENSION_URL,
  DEFAULT_GROUP_COLOR,
  DEFAULT_GROUP_TITLE,
  GROUP_COLORS,
  type GroupColor,
} from '@tabctl/protocol';

/** How the extension uses `chrome.debugger` (CDP). */
export type DebuggerMode = 'auto' | 'always' | 'never';
export const DEBUGGER_MODES: readonly DebuggerMode[] = ['auto', 'always', 'never'];

/** User settings edited on the options page (SPEC §4), stored in `storage.local` under {@link SETTINGS_KEY}. */
export interface Settings {
  /** WebSocket URL of the tabctl daemon's extension endpoint. */
  daemonUrl: string;
  /**
   * Pairing token (the daemon's token file). Never sent: the extension proves it knows it and checks the
   * daemon's proof before serving requests. Required unless the daemon opted out (`requireExtensionToken: false`).
   */
  token: string;
  /** Human-friendly instance label (`--browser <label>`); empty = derived from browser name. */
  label: string;
  /** Title of new agent groups; also the prefix used to recover groups after a browser restart. */
  groupTitle: string;
  groupColor: GroupColor;
  debugger: DebuggerMode;
  /** Create an agent group automatically when the agent opens a tab and none exists. */
  autoCreateGroup: boolean;
  /**
   * Let commands that run caller-supplied JavaScript in the page (`js.eval`, `js.run`, `js.inject`,
   * `wait.function`) work. Off: they fail with E_PERMISSION.
   */
  allowJsEvaluation: boolean;
}

export const SETTINGS_KEY = 'settings';

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  daemonUrl: DEFAULT_EXTENSION_URL,
  token: '',
  label: '',
  groupTitle: DEFAULT_GROUP_TITLE,
  groupColor: DEFAULT_GROUP_COLOR,
  debugger: 'auto',
  autoCreateGroup: true,
  allowJsEvaluation: true,
});

const isColor = (v: unknown): v is GroupColor => (GROUP_COLORS as readonly unknown[]).includes(v);
const str = (v: unknown, fallback: string): string => (typeof v === 'string' ? v.trim() : fallback);

/** Accepts `ws://` and `wss://` URLs only. */
export function isValidDaemonUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'ws:' || u.protocol === 'wss:';
  } catch {
    return false;
  }
}

/** Merges stored (possibly partial, outdated or tampered) settings over the defaults. */
export function normalizeSettings(raw: unknown): Settings {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const url = str(r.daemonUrl, DEFAULT_SETTINGS.daemonUrl);
  const title = str(r.groupTitle, DEFAULT_SETTINGS.groupTitle);
  return {
    daemonUrl: isValidDaemonUrl(url) ? url : DEFAULT_SETTINGS.daemonUrl,
    token: str(r.token, ''),
    label: str(r.label, ''),
    groupTitle: title || DEFAULT_SETTINGS.groupTitle,
    groupColor: isColor(r.groupColor) ? r.groupColor : DEFAULT_SETTINGS.groupColor,
    debugger: DEBUGGER_MODES.includes(r.debugger as DebuggerMode)
      ? (r.debugger as DebuggerMode)
      : DEFAULT_SETTINGS.debugger,
    autoCreateGroup:
      typeof r.autoCreateGroup === 'boolean' ? r.autoCreateGroup : DEFAULT_SETTINGS.autoCreateGroup,
    allowJsEvaluation:
      typeof r.allowJsEvaluation === 'boolean' ? r.allowJsEvaluation : DEFAULT_SETTINGS.allowJsEvaluation,
  };
}
