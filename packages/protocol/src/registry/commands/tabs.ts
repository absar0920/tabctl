import { defineCommand } from '../define.js';
import { GROUP_COLOR, GROUP_ID, GROUP_TITLE, TAB, URL_PARAM, WAIT_TIMEOUT, WAIT_UNTIL } from '../params.js';

const TAB_INFO = '{id, title, url, active, status, groupId, windowId, pinned, muted, current}';

/**
 * tab.navigate/back/forward/reload. `navigated` is false when nothing navigated (back/forward without
 * an entry); `httpStatus` is the top-frame document's HTTP status when a response was seen (a waited
 * network load; not for history/bfcache restores, data: or --wait none). `warning` is set when the
 * page's DOM was ready but the wanted load state never came in time (returned instead of E_TIMEOUT).
 */
const NAVIGATION_RESULT = '{tabId, url, title, status, navigated, httpStatus?, warning?}';

export const groupCommands = [
  defineCommand({
    method: 'group.create',
    summary: 'Create an agent tab group (the only tabs tabctl may control).',
    description:
      'Creates a native tab group (or a virtual group on browsers without tab groups) owned by the extension. Opens a new tab in it (at `url`, default about:blank) unless the window already has an agent group tab to use. Usually not needed: `tab open` auto-creates a group when none exists.',
    tabScoped: false,
    params: {
      title: GROUP_TITLE,
      color: GROUP_COLOR,
      windowId: {
        type: 'integer',
        description: 'Window to create the group in (default: last focused window).',
      },
      url: { ...URL_PARAM, description: 'URL for the first tab of the group (default about:blank).' },
    },
    result: '{groupId, tabId, title, color, windowId, native}',
    cli: { positionals: ['title'] },
    examples: ['tabctl group create', 'tabctl group create Research --color blue --url https://example.com'],
  }),
  defineCommand({
    method: 'group.list',
    summary: 'List agent-controlled tab groups and their tabs.',
    description:
      'Shows every group this extension instance controls, with its tabs and which tab is current. With all=true also lists groups the agent does not control (id, title, color only) so they can be adopted.',
    tabScoped: false,
    readOnly: true,
    params: {
      all: {
        type: 'boolean',
        default: false,
        description: 'Also list uncontrolled groups (without their tabs) as adoption candidates.',
      },
    },
    result: `{groups: [{groupId, title, color, windowId, collapsed, native, currentTabId, tabs: ${TAB_INFO}[]}], uncontrolled?: [{groupId, title, color, windowId}]}`,
    cli: { aliases: [['groups']] },
    examples: ['tabctl group list', 'tabctl groups --all'],
  }),
  defineCommand({
    method: 'group.adopt',
    summary: 'Take control of an existing (user-created) tab group by id.',
    description:
      'Lets the agent work in tabs the user grouped by hand. Find ids of uncontrolled groups with `group list --all`; prefer group.adoptByTitle when you know the title.',
    tabScoped: false,
    params: { groupId: { type: 'integer', description: 'Native tab group id to adopt.' } },
    required: ['groupId'],
    result: '{groupId, title, color, windowId, tabs: TabInfo[]}',
    cli: { positionals: ['groupId'] },
    examples: ['tabctl group adopt 1834729'],
    requires: ['tabGroups'],
  }),
  defineCommand({
    method: 'group.adoptByTitle',
    summary: 'Take control of an existing tab group by its title.',
    description:
      'Matches the first group whose title equals `title` (case-insensitive). Fails with E_NO_GROUP when none matches.',
    tabScoped: false,
    params: { title: { type: 'string', minLength: 1, description: 'Exact group title (case-insensitive).' } },
    required: ['title'],
    result: '{groupId, title, color, windowId, tabs: TabInfo[]}',
    cli: { positionals: ['title'] },
    examples: ['tabctl group adopt-by-title "Shopping"'],
    requires: ['tabGroups'],
  }),
  defineCommand({
    method: 'group.release',
    summary: 'Stop controlling a group; its tabs stay open for the user.',
    description:
      'Hands the group back to the user. The agent can no longer touch those tabs. The group itself is kept (native groups keep title and color).',
    tabScoped: false,
    params: { groupId: GROUP_ID },
    result: '{released: groupId}',
    examples: ['tabctl group release', 'tabctl group release --group-id 1834729'],
  }),
  defineCommand({
    method: 'group.close',
    summary: 'Close all tabs of an agent group.',
    description:
      'Closes every tab in the group, which removes the group. Use group.release to keep the tabs.',
    tabScoped: false,
    destructive: true,
    params: { groupId: GROUP_ID },
    result: '{closed: groupId, tabs: number}',
    examples: ['tabctl group close'],
  }),
  defineCommand({
    method: 'group.update',
    summary: 'Rename, recolor, or collapse/expand an agent group.',
    description: 'Changes the visible group properties. Collapsing does not affect automation.',
    tabScoped: false,
    params: {
      groupId: GROUP_ID,
      title: GROUP_TITLE,
      color: GROUP_COLOR,
      collapsed: {
        type: 'boolean',
        description: 'Collapse (true) or expand (false) the group in the tab strip.',
      },
    },
    result: '{groupId, title, color, collapsed}',
    examples: ['tabctl group update --title "Checkout bot" --color green'],
  }),
];

export const tabCommands = [
  defineCommand({
    method: 'tab.list',
    summary: 'List controlled tabs (only tabs inside agent groups).',
    description:
      'Shows id, title, URL, load status and which tab is current (the default target of tab-scoped commands). Tabs outside agent groups are never listed.',
    tabScoped: false,
    readOnly: true,
    params: { groupId: { ...GROUP_ID, description: 'Only tabs of this group (default: all agent groups).' } },
    result: `{tabs: ${TAB_INFO}[]}`,
    cli: { aliases: [['tabs']] },
    examples: ['tabctl tab list', 'tabctl tabs --json'],
  }),
  defineCommand({
    method: 'tab.open',
    summary: 'Open a new tab in the agent group and make it current.',
    description:
      'Creates the tab inside an agent group (auto-creating a group if none exists and the option is on), waits for it to load by default, and makes it the current tab. Opens in the background unless active=true.',
    tabScoped: false,
    params: {
      url: { ...URL_PARAM, description: `${URL_PARAM.description} Default about:blank.` },
      active: {
        type: 'boolean',
        default: false,
        description: 'Focus the tab in the browser UI (default false).',
      },
      groupId: {
        ...GROUP_ID,
        description: 'Agent group to open the tab in (default: most recently used group).',
      },
      wait: WAIT_UNTIL,
    },
    result: `${TAB_INFO.slice(0, -1)}, warning?}`,
    cli: { aliases: [['open']], positionals: ['url'] },
    examples: ['tabctl open https://example.com', 'tabctl tab open https://news.ycombinator.com --wait none'],
  }),
  defineCommand({
    method: 'tab.close',
    summary: 'Close a controlled tab (default: the current tab).',
    description:
      'After closing, the previously current tab of the group becomes current again (else its active tab). Closing the last tab removes the group.',
    destructive: true,
    result: '{closed: tabId}',
    cli: { positionals: ['tab'] },
    examples: ['tabctl tab close', 'tabctl tab close 812'],
  }),
  defineCommand({
    method: 'tab.select',
    summary: 'Make a controlled tab the current tab for subsequent commands.',
    description:
      'Does not focus the tab in the browser UI (use tab.activate for that). All later commands without --tab target it.',
    params: { tab: { ...TAB, description: 'Tab id to make current.' } },
    required: ['tab'],
    result: TAB_INFO,
    cli: { aliases: [['use-tab']], positionals: ['tab'] },
    examples: ['tabctl tab select 812', 'tabctl use-tab 812'],
  }),
  defineCommand({
    method: 'tab.activate',
    summary: 'Focus a controlled tab in the browser window (bring it to front).',
    description:
      'Needed for things that only work on the visible tab (e.g. captureVisibleTab screenshots without the debugger). Also makes it current.',
    result: TAB_INFO,
    cli: { positionals: ['tab'] },
    examples: ['tabctl tab activate', 'tabctl tab activate 812'],
  }),
  defineCommand({
    method: 'tab.navigate',
    summary: 'Navigate the tab to a URL and wait for it to load.',
    description:
      'Refs from a previous `map` become invalid after navigation; run `map` again. Fails with E_NAVIGATION on network errors (DNS, connection refused, certificate). An HTTP error page (404, 500) loads like any page: check `httpStatus`.',
    params: { url: URL_PARAM, wait: WAIT_UNTIL },
    required: ['url'],
    result: NAVIGATION_RESULT,
    cli: { aliases: [['goto'], ['navigate']], positionals: ['url'] },
    examples: [
      'tabctl goto https://example.com',
      'tabctl tab navigate https://example.com/login --wait networkidle',
    ],
  }),
  defineCommand({
    method: 'tab.back',
    summary: 'Go back in the tab history.',
    description:
      'Like the browser back button. Returns the new URL; a no-op without a history entry, then `navigated` is false.',
    params: { wait: WAIT_UNTIL },
    result: NAVIGATION_RESULT,
    cli: { aliases: [['back']] },
    examples: ['tabctl back'],
  }),
  defineCommand({
    method: 'tab.forward',
    summary: 'Go forward in the tab history.',
    description:
      'Like the browser forward button. A no-op without a history entry, then `navigated` is false.',
    params: { wait: WAIT_UNTIL },
    result: NAVIGATION_RESULT,
    cli: { aliases: [['forward']] },
    examples: ['tabctl forward'],
  }),
  defineCommand({
    method: 'tab.reload',
    summary: 'Reload the tab.',
    description: 'hard=true bypasses the cache. Refs become invalid.',
    params: {
      hard: { type: 'boolean', default: false, description: 'Bypass the cache (default false).' },
      wait: WAIT_UNTIL,
    },
    result: NAVIGATION_RESULT,
    cli: { aliases: [['reload']] },
    examples: ['tabctl reload', 'tabctl tab reload --hard'],
  }),
  defineCommand({
    method: 'tab.info',
    summary: 'Show details of a controlled tab.',
    description:
      'Tab metadata from the browser (no page script involved). For page-level details use page.info.',
    readOnly: true,
    result: TAB_INFO,
    cli: { positionals: ['tab'] },
    examples: ['tabctl tab info', 'tabctl tab info 812'],
  }),
  defineCommand({
    method: 'tab.duplicate',
    summary: 'Duplicate a controlled tab (the copy joins the same agent group).',
    description: 'The duplicate becomes the current tab.',
    result: TAB_INFO,
    examples: ['tabctl tab duplicate'],
  }),
  defineCommand({
    method: 'tab.wait',
    summary: 'Wait until the tab reaches a load state and/or URL.',
    description:
      'With `url`, waits until the tab URL matches (substring, glob with *, or /regex/). With `state`, waits for that load state. Use after clicks that trigger navigation.',
    params: {
      state: {
        type: 'string',
        enum: ['domcontentloaded', 'load', 'networkidle'],
        default: 'load',
        description: 'Load state to wait for (default load).',
      },
      url: { type: 'string', minLength: 1, description: 'URL pattern: substring, glob with *, or /regex/.' },
      timeoutMs: WAIT_TIMEOUT,
    },
    result: '{url, title, status, waitedMs}',
    examples: ['tabctl tab wait --state networkidle', 'tabctl tab wait --url "*/dashboard*"'],
  }),
  defineCommand({
    method: 'tab.pin',
    summary: 'Pin or unpin a controlled tab.',
    description:
      'Pinning (pinned=true) fails with E_UNSUPPORTED wherever agent groups are native tab groups (Chromium browsers, Firefox): browsers cannot keep a pinned tab inside a tab group, so the tab would leave agent control. It only works with virtual groups. Unpinning always works.',
    params: {
      pinned: { type: 'boolean', default: true, description: 'true to pin (default), false to unpin.' },
    },
    result: TAB_INFO,
    examples: ['tabctl tab pin', 'tabctl tab pin --pinned false'],
  }),
  defineCommand({
    method: 'tab.mute',
    summary: 'Mute or unmute a controlled tab.',
    description: 'Silences audio/video playback in the tab.',
    params: {
      muted: { type: 'boolean', default: true, description: 'true to mute (default), false to unmute.' },
    },
    result: TAB_INFO,
    examples: ['tabctl tab mute', 'tabctl tab mute --muted false'],
  }),
  defineCommand({
    method: 'tab.zoom',
    summary: 'Set the browser zoom factor of a tab.',
    description: '1 = 100%. Affects layout like Ctrl+/-; for device emulation use emulate.viewport.',
    params: { factor: { type: 'number', minimum: 0.25, maximum: 5, description: 'Zoom factor, 0.25 to 5.' } },
    required: ['factor'],
    result: '{factor}',
    cli: { positionals: ['factor'] },
    examples: ['tabctl tab zoom 1.5'],
  }),
];
