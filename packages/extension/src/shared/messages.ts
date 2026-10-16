import type { InstanceInfo } from '@tabctl/protocol';
import type { ConnectionStatus } from '../background/connection/connection.js';

/** Messages from the popup/options pages to the background (runtime.sendMessage). */
export type UiRequest =
  | { type: 'status'; tabId?: number }
  /** Create an agent group from `tabId`, or with a new tab when omitted. */
  | { type: 'createGroup'; tabId?: number }
  | { type: 'addTab'; tabId: number }
  | { type: 'removeTab'; tabId: number }
  /** Release `groupId`, or the most recently used group. */
  | { type: 'releaseGroup'; groupId?: number }
  | { type: 'setPaused'; paused: boolean }
  | { type: 'reconnect' };

export interface UiGroupSummary {
  groupId: number;
  title: string;
  color: string;
  tabCount: number;
  native: boolean;
}

export interface UiStatus {
  connection: ConnectionStatus;
  paused: boolean;
  instance: InstanceInfo;
  nativeGroups: boolean;
  groups: UiGroupSummary[];
  /** The tab the popup was opened on, when given in the request. */
  tab?: { tabId: number; groupId: number | null };
}

export type UiResponse<T = unknown> = { ok: true; result: T } | { ok: false; error: string };

export const UI_MESSAGE_TAG = 'tabctl-ui';
export interface UiEnvelope {
  tag: typeof UI_MESSAGE_TAG;
  request: UiRequest;
}
