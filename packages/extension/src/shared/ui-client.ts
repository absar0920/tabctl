import type { BrowserApi } from '../background/browser/api.js';
import { UI_MESSAGE_TAG, type UiEnvelope, type UiRequest, type UiResponse } from './messages.js';

/** Sends a request from an extension page to the background and unwraps the response. */
export async function sendUi<T>(api: BrowserApi, request: UiRequest): Promise<T> {
  const envelope: UiEnvelope = { tag: UI_MESSAGE_TAG, request };
  const response = (await api.runtime.sendMessage(envelope)) as UiResponse<T> | undefined;
  if (!response) throw new Error('The tabctl background worker did not answer.');
  if (!response.ok) throw new Error(response.error);
  return response.result;
}

/**
 * Shown next to a connection whose daemon was not verified: the extension has no pairing token, so
 * it connected to whatever answered (the daemon has `requireExtensionToken: false`).
 */
export const UNVERIFIED = 'unverified daemon: no pairing token';

/** Small DOM helper: `byId<HTMLButtonElement>('x')`, throwing when the element is missing. */
export function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
}
