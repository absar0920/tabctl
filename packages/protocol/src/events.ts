/**
 * Event names emitted by the daemon (instance.*) and the extension (everything else).
 * Payloads always include `tabId` when the event concerns a tab.
 */
export const EVENTS = {
  'instance.connected': 'A browser extension instance connected (data: InstanceInfo).',
  'instance.disconnected': 'A browser extension instance disconnected (data: {instanceId}).',
  'group.created': 'An agent group was created or adopted (data: {groupId, title, color, windowId}).',
  'group.released': 'An agent group was released or closed (data: {groupId}).',
  'tab.created': 'A tab joined an agent group (data: {tabId, ...tab info}).',
  'tab.updated': 'A controlled tab changed title, status or URL (data: {tabId, ...tab info}).',
  'tab.navigated': 'A controlled tab committed a navigation (data: {tabId, url}).',
  'tab.removed': 'A controlled tab was closed or left the group (data: {tabId, groupId}).',
  'console.message': 'Console message from a tab with console capture on (data: {tabId, level, text, ts}).',
  'network.request': 'Finished request from a tab with network capture on (data: request log entry).',
  'dialog.opened': 'A JavaScript dialog opened (data: {tabId, type, message, handled}).',
  'download.created': 'A download started from a controlled tab (data: {id, url, filename}).',
  'download.changed': 'A download changed state (data: {id, state, filename, error?}).',
  'control.paused': 'The user paused agent control from the extension popup (data: {paused}).',
} as const;

export type EventName = keyof typeof EVENTS;
export const EVENT_NAMES = Object.keys(EVENTS) as EventName[];
