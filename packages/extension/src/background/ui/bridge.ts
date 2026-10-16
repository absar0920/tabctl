import {
  UI_MESSAGE_TAG,
  type UiEnvelope,
  type UiRequest,
  type UiResponse,
  type UiStatus,
} from '../../shared/messages.js';
import type { SettingsStore } from '../../shared/settings-store.js';
import { type BrowserApi, errorMessage, type MessageSender } from '../browser/api.js';
import type { Connection } from '../connection/connection.js';
import type { ControlState } from '../control.js';
import type { InstanceInfoProvider } from '../env/instance.js';
import type { GroupProvider } from '../groups/provider.js';

export const isEnvelope = (m: unknown): m is UiEnvelope =>
  typeof m === 'object' &&
  m !== null &&
  (m as UiEnvelope).tag === UI_MESSAGE_TAG &&
  typeof (m as UiEnvelope).request === 'object';

/**
 * Serves the popup and options pages (status, group actions, pause switch). The entry point registers
 * the `runtime.onMessage` listener synchronously (MV3 requirement) and forwards to {@link receive}.
 */
export class UiBridge {
  constructor(
    private readonly api: BrowserApi,
    private readonly groups: GroupProvider,
    private readonly control: ControlState,
    private readonly connection: Connection,
    private readonly instance: InstanceInfoProvider,
    private readonly settings: SettingsStore,
  ) {}

  /** `runtime.onMessage` handler; returns true when it will answer asynchronously. */
  receive(message: unknown, sender: MessageSender, sendResponse: (r: unknown) => void): boolean | undefined {
    if (!isEnvelope(message)) return undefined;
    // Only our own extension pages; never content scripts running in web pages, and never one of our
    // pages loaded in an agent tab (code the agent ran there must not reach the popup's privileges).
    const fromExtensionPage = sender.url?.startsWith(this.api.runtime.getURL('')) ?? false;
    const inAgentTab = sender.tab?.id !== undefined && this.groups.groupOf(sender.tab.id) !== undefined;
    if (
      sender.id !== this.api.runtime.id ||
      (sender.tab !== undefined && (!fromExtensionPage || inAgentTab))
    ) {
      sendResponse({ ok: false, error: 'forbidden' } satisfies UiResponse);
      return undefined;
    }
    this.handle(message.request).then(
      (result) => sendResponse({ ok: true, result } satisfies UiResponse),
      (error: unknown) => sendResponse({ ok: false, error: errorMessage(error) } satisfies UiResponse),
    );
    return true;
  }

  async handle(request: UiRequest): Promise<unknown> {
    switch (request.type) {
      case 'status':
        return this.status(request.tabId);
      case 'createGroup': {
        const settings = await this.settings.load();
        const { group, tabId } = await this.groups.create({
          title: settings.groupTitle,
          color: settings.groupColor,
          ...(request.tabId !== undefined ? { tabId: request.tabId } : { active: true }),
        });
        return { groupId: group.groupId, tabId };
      }
      case 'addTab': {
        const groupId = this.groups.defaultGroupId();
        if (groupId === undefined) return this.handle({ type: 'createGroup', tabId: request.tabId });
        await this.groups.addTab(request.tabId, groupId);
        this.groups.touch(request.tabId);
        return { groupId, tabId: request.tabId };
      }
      case 'removeTab':
        await this.groups.removeTab(request.tabId);
        return { tabId: request.tabId };
      case 'releaseGroup': {
        const groupId = request.groupId ?? this.groups.defaultGroupId();
        if (groupId === undefined) throw new Error('There is no agent group to release.');
        await this.groups.release(groupId);
        return { released: groupId };
      }
      case 'setPaused':
        await this.control.setPaused(request.paused);
        return { paused: request.paused };
      case 'reconnect':
        this.connection.reconnect();
        return this.connection.status();
    }
  }

  async status(tabId?: number): Promise<UiStatus> {
    const status: UiStatus = {
      connection: this.connection.status(),
      paused: this.control.isPaused(),
      instance: await this.instance.get(),
      nativeGroups: this.groups.native,
      groups: this.groups.list().map((g) => ({
        groupId: g.groupId,
        title: g.title,
        color: g.color,
        tabCount: g.tabIds.length,
        native: g.native,
      })),
    };
    if (tabId !== undefined) status.tab = { tabId, groupId: this.groups.groupOf(tabId) ?? null };
    return status;
  }
}
