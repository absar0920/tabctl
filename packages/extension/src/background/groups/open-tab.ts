import { TabctlError } from '@tabctl/protocol';
import type { BrowserApi, Tab } from '../browser/api.js';

export interface OpenTabOptions {
  url?: string;
  windowId?: number;
  active?: boolean;
}

/** A tab returned by the browser always has an id; this narrows the type and guards odd cases. */
export function tabId(tab: Tab | undefined): number {
  if (tab?.id === undefined) throw new TabctlError('E_INTERNAL', 'The browser did not return a tab id.');
  return tab.id;
}

/**
 * Opens a tab in the given window, else in the last focused normal window; creates a window when none
 * exists (e.g. a headless browser whose last window was closed).
 */
export async function openTab(api: BrowserApi, options: OpenTabOptions): Promise<Tab> {
  const url = options.url ?? 'about:blank';
  const active = options.active ?? false;
  let windowId = options.windowId;
  if (windowId === undefined) {
    try {
      windowId = (await api.windows.getLastFocused({ windowTypes: ['normal'] })).id;
    } catch {
      windowId = undefined;
    }
  }
  if (windowId !== undefined) return api.tabs.create({ windowId, url, active });
  const window = await api.windows.create({ url, focused: active });
  const [tab] = await api.tabs.query({ windowId: window?.id });
  if (!tab) throw new TabctlError('E_INTERNAL', 'Could not open a browser window.');
  return tab;
}
