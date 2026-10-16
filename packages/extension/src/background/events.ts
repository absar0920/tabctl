import type { EventName } from '@tabctl/protocol';
import type { BrowserApi, Tab, TabChangeInfo, WebNavigationDetails } from './browser/api.js';
import type { EventSink } from './connection/connection.js';
import type { ControlState } from './control.js';
import type { GroupEvent, GroupProvider } from './groups/provider.js';
import { toTabInfo } from './tabs/info.js';

/**
 * Publishes browser-side changes of controlled tabs/groups to the daemon as protocol events
 * (`EVENTS` in @tabctl/protocol). Only controlled tabs are reported.
 */
export class EventForwarder {
  readonly #unsubscribe: (() => void)[] = [];

  constructor(
    private readonly api: BrowserApi,
    private readonly groups: GroupProvider,
    private readonly control: ControlState,
    private readonly sink: EventSink,
  ) {}

  start(): void {
    this.#unsubscribe.push(
      this.groups.onEvent(this.#onGroupEvent),
      this.control.onChange((paused) => this.#emit('control.paused', { paused })),
    );
    this.api.tabs.onUpdated.addListener(this.#onTabUpdated);
    this.api.webNavigation?.onCommitted.addListener(this.#onCommitted);
  }

  dispose(): void {
    for (const off of this.#unsubscribe.splice(0)) off();
    this.api.tabs.onUpdated.removeListener(this.#onTabUpdated);
    this.api.webNavigation?.onCommitted.removeListener(this.#onCommitted);
  }

  #emit(event: EventName, data: unknown): void {
    this.sink.emit(event, data);
  }

  readonly #onGroupEvent = (event: GroupEvent): void => {
    switch (event.type) {
      case 'group.created': {
        const { groupId, title, color, windowId } = event.group;
        this.#emit('group.created', { groupId, title, color, windowId });
        return;
      }
      case 'group.released':
        this.#emit('group.released', { groupId: event.groupId });
        return;
      case 'tab.added':
        this.api.tabs.get(event.tabId).then(
          (tab) => this.#emit('tab.created', { tabId: tab.id, ...toTabInfo(tab, this.groups) }),
          () => undefined,
        );
        return;
      case 'tab.removed':
        this.#emit('tab.removed', { tabId: event.tabId, groupId: event.groupId });
        return;
      default:
        return;
    }
  };

  readonly #onTabUpdated = (tabId: number, change: TabChangeInfo, tab: Tab): void => {
    if (this.groups.groupOf(tabId) === undefined) return;
    if (change.status === undefined && change.url === undefined && change.title === undefined) return;
    this.#emit('tab.updated', { tabId, ...toTabInfo(tab, this.groups) });
  };

  readonly #onCommitted = (details: WebNavigationDetails): void => {
    if (details.frameId !== 0 || this.groups.groupOf(details.tabId) === undefined) return;
    this.#emit('tab.navigated', { tabId: details.tabId, url: details.url });
  };
}
