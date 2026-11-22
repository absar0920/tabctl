# CLI reference

<!-- Generated from the command registry (packages/protocol) by `pnpm gen:docs`. Do not edit by hand. -->

tabctl has 106 registry commands plus 11 CLI-only commands. Every command
parameter is also a `--kebab-case` flag, positionals map to parameters in the order shown in the usage line,
and `--params '<json>'` passes raw JSON. Run `tabctl schema <method>` for the machine-readable form.

## Contents

- [Daemon](#daemon) (2)
- [Browsers](#browser) (2)
- [Events](#events) (1)
- [Agent tab groups](#group) (7)
- [Tabs](#tab) (15)
- [Page reading](#page) (10)
- [Element interaction](#el) (14)
- [Keyboard and mouse](#input) (3)
- [Waiting](#wait) (6)
- [JavaScript](#js) (4)
- [Script library](#script) (5)
- [Capture](#capture) (3)
- [Console](#console) (3)
- [Network](#network) (7)
- [Cookies](#cookies) (3)
- [Web storage](#storage) (3)
- [Emulation](#emulate) (8)
- [Dialogs](#dialog) (4)
- [Downloads](#download) (3)
- [Batch](#batch) (1)
- [Schema](#schema) (1)
- [Tool export](#tools) (1)
- [CLI-only commands](#cli-only-commands)
- [Command index](#command-index)
- [Exit codes](#exit-codes)

## Global flags

| Flag | Type | Description |
|---|---|---|
| `--browser` / `-b` | string | Target browser instance: id, label or browser name (env TABCTL_BROWSER). |
| `--group` | string | Named agent group: work only in your own tab group, created by the first `open` (env TABCTL_GROUP). |
| `--tab` / `-t` | string | Target tab id for tab-scoped commands. |
| `--timeout` | string | Request timeout in ms (default 30000). |
| `--daemon-url` | string | Daemon URL, e.g. ws://127.0.0.1:47321 (env TABCTL_URL). |
| `--token` | string | Auth token (default: read from ~/.config/tabctl/token). |
| `--params` | string | Raw JSON params, merged under explicit flags. |
| `--json` | boolean | Print one JSON document (default when stdout is not a TTY). |
| `--raw` | boolean | Print the bare result value (e.g. just the text). |
| `--quiet` / `-q` | boolean | Print nothing on success. |
| `--no-autostart` | boolean | Do not auto-start the daemon. |
| `--verbose` / `-v` | boolean | Log diagnostics to stderr. |
| `--help` / `-h` | boolean | Show help for the command. |
| `--version` / `-V` | boolean | Print the tabctl version. |

## Command index

| Command | Shortcut | Method | Summary |
|---|---|---|---|
| [`status`](#cmd-status) | `daemon status` | `daemon.status` | Show daemon version, uptime, port, pid and connected browser instances. |
| [`daemon stop`](#cmd-daemon-stop) |  | `daemon.stop` | Stop the daemon (connected extensions reconnect when it comes back). |
| [`browser list`](#cmd-browser-list) | `browsers` | `browser.list` | List connected browser instances (one per extension install per browser profile). |
| [`browser use`](#cmd-browser-use) |  | `browser.use` | Pin the default browser instance used when --browser is not given. |
| [`events`](#cmd-events) | `events subscribe` | `events.subscribe` | Stream browser events (tab, navigation, console, network, dialog, download) as NDJSON. |
| [`group create`](#cmd-group-create) |  | `group.create` | Create an agent tab group (the only tabs tabctl may control). |
| [`group list`](#cmd-group-list) | `groups` | `group.list` | List agent-controlled tab groups and their tabs. |
| [`group adopt`](#cmd-group-adopt) |  | `group.adopt` | Take control of an existing (user-created) tab group by id. |
| [`group adopt-by-title`](#cmd-group-adopt-by-title) |  | `group.adoptByTitle` | Take control of an existing tab group by its title. |
| [`group release`](#cmd-group-release) |  | `group.release` | Stop controlling a group; its tabs stay open for the user. |
| [`group close`](#cmd-group-close) |  | `group.close` | Close all tabs of an agent group. |
| [`group update`](#cmd-group-update) |  | `group.update` | Rename, recolor, or collapse/expand an agent group. |
| [`tab list`](#cmd-tab-list) | `tabs` | `tab.list` | List controlled tabs (only tabs inside agent groups). |
| [`tab open`](#cmd-tab-open) | `open` | `tab.open` | Open a new tab in the agent group and make it current. |
| [`tab close`](#cmd-tab-close) |  | `tab.close` | Close a controlled tab (default: the current tab). |
| [`tab select`](#cmd-tab-select) | `use-tab` | `tab.select` | Make a controlled tab the current tab for subsequent commands. |
| [`tab activate`](#cmd-tab-activate) |  | `tab.activate` | Focus a controlled tab in the browser window (bring it to front). |
| [`tab navigate`](#cmd-tab-navigate) | `goto`, `navigate` | `tab.navigate` | Navigate the tab to a URL and wait for it to load. |
| [`tab back`](#cmd-tab-back) | `back` | `tab.back` | Go back in the tab history. |
| [`tab forward`](#cmd-tab-forward) | `forward` | `tab.forward` | Go forward in the tab history. |
| [`tab reload`](#cmd-tab-reload) | `reload` | `tab.reload` | Reload the tab. |
| [`tab info`](#cmd-tab-info) |  | `tab.info` | Show details of a controlled tab. |
| [`tab duplicate`](#cmd-tab-duplicate) |  | `tab.duplicate` | Duplicate a controlled tab (the copy joins the same agent group). |
| [`tab wait`](#cmd-tab-wait) |  | `tab.wait` | Wait until the tab reaches a load state and/or URL. |
| [`tab pin`](#cmd-tab-pin) |  | `tab.pin` | Pin or unpin a controlled tab. |
| [`tab mute`](#cmd-tab-mute) |  | `tab.mute` | Mute or unmute a controlled tab. |
| [`tab zoom`](#cmd-tab-zoom) |  | `tab.zoom` | Set the browser zoom factor of a tab. |
| [`page map`](#cmd-page-map) | `map` | `page.map` | Map the page: list visible interactive/meaningful elements with refs (e1k3f, e2k3f...) for other commands. |
| [`page text`](#cmd-page-text) | `text` | `page.text` | Get the visible text of the page or an element (whitespace-normalized). |
| [`page html`](#cmd-page-html) | `html` | `page.html` | Get the HTML of the page or an element. |
| [`page markdown`](#cmd-page-markdown) | `markdown`, `md` | `page.markdown` | Convert the main content (or an element) to Markdown. |
| [`page links`](#cmd-page-links) | `links` | `page.links` | List links on the page (text and absolute href). |
| [`page forms`](#cmd-page-forms) | `forms` | `page.forms` | List forms and their fields with labels, current values and refs. |
| [`page find`](#cmd-page-find) | `find` | `page.find` | Find elements containing text (or matching a regex) and return refs. |
| [`page query`](#cmd-page-query) | `query` | `page.query` | Extract structured data with a CSS selector (text plus chosen attributes). |
| [`page info`](#cmd-page-info) |  | `page.info` | Get page details: URL, title, readyState, viewport, scroll position, document size, frames. |
| [`page accessibility`](#cmd-page-accessibility) | `a11y` | `page.accessibility` | Get the compacted accessibility tree (roles, names, states) via the debugger. |
| [`el click`](#cmd-el-click) | `click` | `el.click` | Click an element (auto-waits until it is visible, enabled and stable, scrolls it into view). |
| [`el dblclick`](#cmd-el-dblclick) | `dblclick` | `el.dblclick` | Double-click an element. |
| [`el hover`](#cmd-el-hover) | `hover` | `el.hover` | Move the mouse over an element (reveals hover menus and tooltips). |
| [`el type`](#cmd-el-type) | `type` | `el.type` | Type text key by key into an element (or the focused element). |
| [`el fill`](#cmd-el-fill) | `fill` | `el.fill` | Set the value of an input, textarea, select or contenteditable (fires input and change). |
| [`el clear`](#cmd-el-clear) |  | `el.clear` | Clear the value of an input, textarea or contenteditable. |
| [`el select`](#cmd-el-select) | `select` | `el.select` | Select option(s) in a <select> by value or visible label. |
| [`el check`](#cmd-el-check) | `check` | `el.check` | Check a checkbox or radio button (no-op if already checked). |
| [`el uncheck`](#cmd-el-uncheck) | `uncheck` | `el.uncheck` | Uncheck a checkbox (no-op if already unchecked). |
| [`el focus`](#cmd-el-focus) | `focus` | `el.focus` | Focus an element. |
| [`el scroll-into-view`](#cmd-el-scroll-into-view) |  | `el.scrollIntoView` | Scroll an element into view (centered). |
| [`el upload`](#cmd-el-upload) | `upload` | `el.upload` | Set files on an <input type=file>. |
| [`el drag`](#cmd-el-drag) | `drag` | `el.drag` | Drag one element onto another. |
| [`el info`](#cmd-el-info) | `inspect` | `el.info` | Inspect an element: rect, visibility, enabled, attributes, computed role and name. |
| [`input press`](#cmd-input-press) | `press` | `input.press` | Press keys or shortcuts (e.g. Enter, Tab, Escape, Control+A, Shift+Tab). |
| [`input scroll`](#cmd-input-scroll) | `scroll` | `input.scroll` | Scroll the page or an element by pixels, or to the top/bottom. |
| [`input mouse`](#cmd-input-mouse) | `mouse` | `input.mouse` | Low-level mouse action at viewport coordinates (move, down, up, click). |
| [`wait selector`](#cmd-wait-selector) | `wait-for` | `wait.selector` | Wait for an element to be attached, visible, hidden or detached. |
| [`wait text`](#cmd-wait-text) |  | `wait.text` | Wait until text appears on the page (or disappears with gone=true). |
| [`wait url`](#cmd-wait-url) |  | `wait.url` | Wait until the tab URL matches a pattern. |
| [`wait idle`](#cmd-wait-idle) |  | `wait.idle` | Wait for network idle (no requests for idleMs). |
| [`wait function`](#cmd-wait-function) |  | `wait.function` | Wait until a JavaScript expression evaluates truthy in the page. |
| [`wait time`](#cmd-wait-time) | `sleep` | `wait.time` | Sleep for a fixed number of milliseconds. |
| [`js eval`](#cmd-js-eval) | `eval` | `js.eval` | Evaluate a JavaScript expression in the page and return its JSON value. |
| [`js run`](#cmd-js-run) |  | `js.run` | Run a multi-statement script (function body); `return` gives the result, `args` holds arguments. |
| [`js inject`](#cmd-js-inject) |  | `js.inject` | Register an init script that runs at document start on every navigation of the tab. |
| [`js uninject`](#cmd-js-uninject) |  | `js.uninject` | Remove init scripts registered with js.inject (one by id, or all for the tab). |
| [`script save`](#cmd-script-save) |  | `script.save` | Save a reusable JavaScript snippet to the script library. |
| [`script list`](#cmd-script-list) | `scripts` | `script.list` | List saved scripts with their descriptions. |
| [`script get`](#cmd-script-get) |  | `script.get` | Print the source of a saved script. |
| [`script delete`](#cmd-script-delete) | `script rm` | `script.delete` | Delete a saved script. |
| [`script exec`](#cmd-script-exec) | `run` | `script.exec` | Run a saved script in a tab (like js.run) and return its result. |
| [`capture screenshot`](#cmd-capture-screenshot) | `screenshot`, `shot` | `capture.screenshot` | Take a screenshot of the viewport, full page, an element, or a clip rectangle. |
| [`capture pdf`](#cmd-capture-pdf) | `pdf` | `capture.pdf` | Print the page to PDF (Chromium debugger). |
| [`capture snapshot`](#cmd-capture-snapshot) | `mhtml` | `capture.snapshot` | Save the page as a single-file MHTML archive. |
| [`console start`](#cmd-console-start) |  | `console.start` | Start capturing console messages and uncaught errors of a tab. |
| [`console read`](#cmd-console-read) | `console` | `console.read` | Read buffered console messages (starts capture implicitly if needed). |
| [`console stop`](#cmd-console-stop) |  | `console.stop` | Stop console capture for a tab and drop its buffer. |
| [`network start`](#cmd-network-start) |  | `network.start` | Start recording network requests of a tab. |
| [`network read`](#cmd-network-read) | `requests` | `network.read` | Read recorded requests, optionally filtered. |
| [`network body`](#cmd-network-body) |  | `network.body` | Read the response body of one recorded request (e.g. the JSON an API call returned). |
| [`network har`](#cmd-network-har) |  | `network.har` | Export recorded requests as a HAR 1.2 file (debugger). |
| [`network stop`](#cmd-network-stop) |  | `network.stop` | Stop recording network requests and drop the log. |
| [`network block`](#cmd-network-block) | `block` | `network.block` | Block requests matching URL patterns in a tab (ads, trackers, heavy media). |
| [`network unblock`](#cmd-network-unblock) | `unblock` | `network.unblock` | Remove blocking rules from a tab (some patterns, or all). |
| [`cookies get`](#cmd-cookies-get) | `cookies` | `cookies.get` | Read cookies for the current tab URL (or a given URL), optionally by name. |
| [`cookies set`](#cmd-cookies-set) |  | `cookies.set` | Set a cookie for the current tab URL (or a given URL). |
| [`cookies clear`](#cmd-cookies-clear) |  | `cookies.clear` | Delete cookies for the current tab URL (all, or one by name). |
| [`storage get`](#cmd-storage-get) |  | `storage.get` | Read the page's localStorage or sessionStorage (all keys, or one). |
| [`storage set`](#cmd-storage-set) |  | `storage.set` | Set a key in the page's localStorage or sessionStorage. |
| [`storage clear`](#cmd-storage-clear) |  | `storage.clear` | Clear the page's localStorage or sessionStorage (all, or one key). |
| [`emulate viewport`](#cmd-emulate-viewport) | `viewport` | `emulate.viewport` | Emulate a viewport size, device pixel ratio and mobile mode (debugger). |
| [`emulate user-agent`](#cmd-emulate-user-agent) |  | `emulate.userAgent` | Override the User-Agent string for a tab (debugger). |
| [`emulate device`](#cmd-emulate-device) | `device` | `emulate.device` | Emulate a device preset (viewport, DPR, touch, mobile, user agent). |
| [`emulate media`](#cmd-emulate-media) |  | `emulate.media` | Emulate CSS media features: color scheme, print/screen, reduced motion (debugger). |
| [`emulate geolocation`](#cmd-emulate-geolocation) |  | `emulate.geolocation` | Override the geolocation reported to the page (debugger). |
| [`emulate timezone`](#cmd-emulate-timezone) |  | `emulate.timezone` | Override the timezone of a tab (debugger). |
| [`emulate offline`](#cmd-emulate-offline) |  | `emulate.offline` | Simulate going offline (or back online) in a tab (debugger). |
| [`emulate reset`](#cmd-emulate-reset) |  | `emulate.reset` | Clear all emulation overrides of a tab. |
| [`dialog policy`](#cmd-dialog-policy) |  | `dialog.policy` | Choose how alert/confirm/prompt/beforeunload dialogs are handled in a tab. |
| [`dialog list`](#cmd-dialog-list) | `dialogs` | `dialog.list` | List dialogs seen in a tab (type, message, how they were handled) and the open one. |
| [`dialog accept`](#cmd-dialog-accept) |  | `dialog.accept` | Accept (OK) the JavaScript dialog that is open in the tab. |
| [`dialog dismiss`](#cmd-dialog-dismiss) |  | `dialog.dismiss` | Dismiss (Cancel) the JavaScript dialog that is open in the tab. |
| [`download url`](#cmd-download-url) | `download` | `download.url` | Download a URL with the browser (uses its cookies/session). |
| [`download list`](#cmd-download-list) | `downloads` | `download.list` | List downloads started from controlled tabs or by download.url. |
| [`download wait`](#cmd-download-wait) |  | `download.wait` | Wait for a download (e.g. one a click started) to finish; returns its local file. |
| [`batch`](#cmd-batch) |  | `batch` | Run many commands in one round trip (sequentially, in the same browser). |
| [`schema`](#cmd-schema) |  | `schema` | Show the JSON schema of every command (or one command). |
| [`tools`](#cmd-tools) |  | `tools` | Export tool definitions for an LLM framework (OpenAI, Anthropic, Gemini, MCP, JSON schema). |
| [`help`](#cmd-help) | | (CLI only) | Show help for tabctl, a namespace, or one command. |
| [`daemon start`](#cmd-daemon-start) | | (CLI only) | Start the daemon (detached by default). |
| [`daemon logs`](#cmd-daemon-logs) | | (CLI only) | Print the daemon log file. |
| [`doctor`](#cmd-doctor) | | (CLI only) | Diagnose the setup: daemon, token, connected browsers, extension build, browser binaries. |
| [`config get`](#cmd-config-get) | | (CLI only) | Show CLI/daemon configuration (all keys or one). |
| [`config set`](#cmd-config-set) | | (CLI only) | Set a configuration key. |
| [`config unset`](#cmd-config-unset) | | (CLI only) | Remove a configuration key (back to its default). |
| [`completion`](#cmd-completion) | | (CLI only) | Print a shell completion script. |
| [`mcp`](#cmd-mcp) | | (CLI only) | Run an MCP (Model Context Protocol) server on stdio exposing every command as a tool. |
| [`launch`](#cmd-launch) | | (CLI only) | Launch a browser with the tabctl extension loaded (works headless on servers). |
| [`extension path`](#cmd-extension-path) | | (CLI only) | Print the directory of the built extension (for "Load unpacked"). |

<a id="daemon"></a>

## Daemon

<a id="cmd-status"></a>

### `tabctl status`

Show daemon version, uptime, port, pid and connected browser instances.

```
tabctl status [flags]
```

method `daemon.status` · runs in daemon · aliases: `tabctl daemon status`

Cheap health check. Use it first to verify a browser is connected before driving it. Lists every connected extension instance with its id, label, browser and capabilities.

**Result:** `{version, protocol, pid, uptimeMs, host, port, instances: InstanceInfo[], defaultInstance?}`

```sh
tabctl status
tabctl status --json
```

<a id="cmd-daemon-stop"></a>

### `tabctl daemon stop`

Stop the daemon (connected extensions reconnect when it comes back).

```
tabctl daemon stop [flags]
```

method `daemon.stop` · runs in daemon

Gracefully shuts down tabctld: pending requests fail with E_BROWSER_DISCONNECTED. The next tabctl command auto-starts it again unless --no-autostart is given.

**Result:** `{stopping: true, pid}`

```sh
tabctl daemon stop
```

<a id="browser"></a>

## Browsers

<a id="cmd-browser-list"></a>

### `tabctl browser list`

List connected browser instances (one per extension install per browser profile).

```
tabctl browser list [flags]
```

method `browser.list` · runs in daemon · aliases: `tabctl browsers`

Each instance has an instanceId, a label (set in the extension options), browser name/version/engine, profile and capabilities. Use the id, label or browser name with --browser to target one when several are connected.

**Result:** `{instances: [{instanceId, label, browser:{name,version,engine}, profile?, capabilities, default, connectedAt}]}`

```sh
tabctl browsers
tabctl browser list --json
```

<a id="cmd-browser-use"></a>

### `tabctl browser use`

Pin the default browser instance used when --browser is not given.

```
tabctl browser use <selector> [flags]
```

method `browser.use` · runs in daemon

Persisted in the daemon config, so it survives restarts. The selector matches an instanceId, a label, or a browser name (chrome, firefox, vivaldi...). Pass "auto" to clear the pin.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--selector` | string | **required** | Instance id, label or browser name; `auto` clears the pin. |

**Result:** `{default: string | null, instance?: InstanceInfo}`

```sh
tabctl browser use work-chrome
tabctl browser use firefox
tabctl browser use auto
```

<a id="events"></a>

## Events

<a id="cmd-events"></a>

### `tabctl events`

Stream browser events (tab, navigation, console, network, dialog, download) as NDJSON.

```
tabctl events [events...] [flags]
```

method `events.subscribe` · runs in daemon · aliases: `tabctl events subscribe`

Prints one JSON object per line: {event, instanceId, data}. Without --follow, exits after the first matching event (handy to wait for e.g. download.changed). Known events: instance.connected, instance.disconnected, group.created, group.released, tab.created, tab.updated, tab.navigated, tab.removed, console.message, network.request, dialog.opened, download.created, download.changed, control.paused. Prefix match is supported: "tab." matches all tab events.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--events` | string[] |  | Event names or prefixes to receive (default: all). |
| `--follow` / `-f` | boolean | | Keep streaming until interrupted (default: exit after the first event). (CLI only) |

**Result:** `Stream of {event, instanceId, data} frames.`

```sh
tabctl events -f
tabctl events tab. console.message -f
tabctl events download.changed
```

<a id="group"></a>

## Agent tab groups

<a id="cmd-group-create"></a>

### `tabctl group create`

Create an agent tab group (the only tabs tabctl may control).

```
tabctl group create [title] [flags]
```

method `group.create` · runs in extension

Creates a native tab group (or a virtual group on browsers without tab groups) owned by the extension. Opens a new tab in it (at `url`, default about:blank) unless the window already has an agent group tab to use. Usually not needed: `tab open` auto-creates a group when none exists.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--title` | string |  | Group title shown in the browser tab strip (default "🤖 Agent"). |
| `--color` | `grey`, `blue`, `red`, `yellow`, `green`, `pink`, `purple`, `cyan`, `orange` |  | Tab group color. |
| `--window-id` | integer |  | Window to create the group in (default: last focused window). |
| `--url` | string |  | URL for the first tab of the group (default about:blank). |

**Result:** `{groupId, tabId, title, color, windowId, native}`

```sh
tabctl group create
tabctl group create Research --color blue --url https://example.com
```

<a id="cmd-group-list"></a>

### `tabctl group list`

List agent-controlled tab groups and their tabs.

```
tabctl group list [flags]
```

method `group.list` · runs in extension · aliases: `tabctl groups`

Shows every group this extension instance controls, with its tabs and which tab is current. With all=true also lists groups the agent does not control (id, title, color only) so they can be adopted.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--all` | boolean | `false` | Also list uncontrolled groups (without their tabs) as adoption candidates. |

**Result:** `{groups: [{groupId, title, color, windowId, collapsed, native, currentTabId, tabs: {id, title, url, active, status, groupId, windowId, pinned, muted, current}[]}], uncontrolled?: [{groupId, title, color, windowId}]}`

```sh
tabctl group list
tabctl groups --all
```

<a id="cmd-group-adopt"></a>

### `tabctl group adopt`

Take control of an existing (user-created) tab group by id.

```
tabctl group adopt <group-id> [flags]
```

method `group.adopt` · runs in extension · requires: tabGroups

Lets the agent work in tabs the user grouped by hand. Find ids of uncontrolled groups with `group list --all`; prefer group.adoptByTitle when you know the title.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--group-id` | integer | **required** | Native tab group id to adopt. |

**Result:** `{groupId, title, color, windowId, tabs: TabInfo[]}`

```sh
tabctl group adopt 1834729
```

<a id="cmd-group-adopt-by-title"></a>

### `tabctl group adopt-by-title`

Take control of an existing tab group by its title.

```
tabctl group adopt-by-title <title> [flags]
```

method `group.adoptByTitle` · runs in extension · requires: tabGroups

Matches the first group whose title equals `title` (case-insensitive). Fails with E_NO_GROUP when none matches.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--title` | string | **required** | Exact group title (case-insensitive). |

**Result:** `{groupId, title, color, windowId, tabs: TabInfo[]}`

```sh
tabctl group adopt-by-title "Shopping"
```

<a id="cmd-group-release"></a>

### `tabctl group release`

Stop controlling a group; its tabs stay open for the user.

```
tabctl group release [flags]
```

method `group.release` · runs in extension

Hands the group back to the user. The agent can no longer touch those tabs. The group itself is kept (native groups keep title and color).

| Flag | Type | Default | Description |
|---|---|---|---|
| `--group-id` | integer |  | Agent group id (from `group list`). Defaults to the most recently used agent group. |

**Result:** `{released: groupId}`

```sh
tabctl group release
tabctl group release --group-id 1834729
```

<a id="cmd-group-close"></a>

### `tabctl group close`

Close all tabs of an agent group.

```
tabctl group close [flags]
```

method `group.close` · runs in extension

Closes every tab in the group, which removes the group. Use group.release to keep the tabs.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--group-id` | integer |  | Agent group id (from `group list`). Defaults to the most recently used agent group. |

**Result:** `{closed: groupId, tabs: number}`

```sh
tabctl group close
```

<a id="cmd-group-update"></a>

### `tabctl group update`

Rename, recolor, or collapse/expand an agent group.

```
tabctl group update [flags]
```

method `group.update` · runs in extension

Changes the visible group properties. Collapsing does not affect automation.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--group-id` | integer |  | Agent group id (from `group list`). Defaults to the most recently used agent group. |
| `--title` | string |  | Group title shown in the browser tab strip (default "🤖 Agent"). |
| `--color` | `grey`, `blue`, `red`, `yellow`, `green`, `pink`, `purple`, `cyan`, `orange` |  | Tab group color. |
| `--collapsed` | boolean |  | Collapse (true) or expand (false) the group in the tab strip. |

**Result:** `{groupId, title, color, collapsed}`

```sh
tabctl group update --title "Checkout bot" --color green
```

<a id="tab"></a>

## Tabs

<a id="cmd-tab-list"></a>

### `tabctl tab list`

List controlled tabs (only tabs inside agent groups).

```
tabctl tab list [flags]
```

method `tab.list` · runs in extension · aliases: `tabctl tabs`

Shows id, title, URL, load status and which tab is current (the default target of tab-scoped commands). Tabs outside agent groups are never listed.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--group-id` | integer |  | Only tabs of this group (default: all agent groups). |

**Result:** `{tabs: {id, title, url, active, status, groupId, windowId, pinned, muted, current}[]}`

```sh
tabctl tab list
tabctl tabs --json
```

<a id="cmd-tab-open"></a>

### `tabctl tab open`

Open a new tab in the agent group and make it current.

```
tabctl tab open [url] [flags]
```

method `tab.open` · runs in extension · aliases: `tabctl open`

Creates the tab inside an agent group (auto-creating a group if none exists and the option is on), waits for it to load by default, and makes it the current tab. Opens in the background unless active=true.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--url` | string |  | Absolute URL: http, https, data, or about:blank (extension pages, browser-internal pages, file: and javascript: URLs fail with E_PERMISSION). A bare host like `example.com` gets https:// prepended. Default about:blank. |
| `--active` | boolean | `false` | Focus the tab in the browser UI (default false). |
| `--group-id` | integer |  | Agent group to open the tab in (default: most recently used group). |
| `--wait` | `none`, `domcontentloaded`, `load`, `networkidle` | `"load"` | When to return: `none` (immediately), `domcontentloaded`, `load` (default), or `networkidle` (no requests for 500 ms). Heavy pages may never fire `load` or go idle: when the DOM is ready by the timeout, the command succeeds with a `warning` instead of E_TIMEOUT. |

**Result:** `{id, title, url, active, status, groupId, windowId, pinned, muted, current, warning?}`

```sh
tabctl open https://example.com
tabctl tab open https://news.ycombinator.com --wait none
```

<a id="cmd-tab-close"></a>

### `tabctl tab close`

Close a controlled tab (default: the current tab).

```
tabctl tab close [tab] [flags]
```

method `tab.close` · runs in extension · tab-scoped

After closing, the previously current tab of the group becomes current again (else its active tab). Closing the last tab removes the group.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{closed: tabId}`

```sh
tabctl tab close
tabctl tab close 812
```

<a id="cmd-tab-select"></a>

### `tabctl tab select`

Make a controlled tab the current tab for subsequent commands.

```
tabctl tab select <tab> [flags]
```

method `tab.select` · runs in extension · aliases: `tabctl use-tab` · tab-scoped

Does not focus the tab in the browser UI (use tab.activate for that). All later commands without --tab target it.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--tab` | integer | **required** | Tab id to make current. |

**Result:** `{id, title, url, active, status, groupId, windowId, pinned, muted, current}`

```sh
tabctl tab select 812
tabctl use-tab 812
```

<a id="cmd-tab-activate"></a>

### `tabctl tab activate`

Focus a controlled tab in the browser window (bring it to front).

```
tabctl tab activate [tab] [flags]
```

method `tab.activate` · runs in extension · tab-scoped

Needed for things that only work on the visible tab (e.g. captureVisibleTab screenshots without the debugger). Also makes it current.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{id, title, url, active, status, groupId, windowId, pinned, muted, current}`

```sh
tabctl tab activate
tabctl tab activate 812
```

<a id="cmd-tab-navigate"></a>

### `tabctl tab navigate`

Navigate the tab to a URL and wait for it to load.

```
tabctl tab navigate <url> [flags]
```

method `tab.navigate` · runs in extension · aliases: `tabctl goto`, `tabctl navigate` · tab-scoped

Refs from a previous `map` become invalid after navigation; run `map` again. Fails with E_NAVIGATION on network errors (DNS, connection refused, certificate). An HTTP error page (404, 500) loads like any page: check `httpStatus`.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--url` | string | **required** | Absolute URL: http, https, data, or about:blank (extension pages, browser-internal pages, file: and javascript: URLs fail with E_PERMISSION). A bare host like `example.com` gets https:// prepended. |
| `--wait` | `none`, `domcontentloaded`, `load`, `networkidle` | `"load"` | When to return: `none` (immediately), `domcontentloaded`, `load` (default), or `networkidle` (no requests for 500 ms). Heavy pages may never fire `load` or go idle: when the DOM is ready by the timeout, the command succeeds with a `warning` instead of E_TIMEOUT. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{tabId, url, title, status, navigated, httpStatus?, warning?}`

```sh
tabctl goto https://example.com
tabctl tab navigate https://example.com/login --wait networkidle
```

<a id="cmd-tab-back"></a>

### `tabctl tab back`

Go back in the tab history.

```
tabctl tab back [flags]
```

method `tab.back` · runs in extension · aliases: `tabctl back` · tab-scoped

Like the browser back button. Returns the new URL; a no-op without a history entry, then `navigated` is false.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--wait` | `none`, `domcontentloaded`, `load`, `networkidle` | `"load"` | When to return: `none` (immediately), `domcontentloaded`, `load` (default), or `networkidle` (no requests for 500 ms). Heavy pages may never fire `load` or go idle: when the DOM is ready by the timeout, the command succeeds with a `warning` instead of E_TIMEOUT. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{tabId, url, title, status, navigated, httpStatus?, warning?}`

```sh
tabctl back
```

<a id="cmd-tab-forward"></a>

### `tabctl tab forward`

Go forward in the tab history.

```
tabctl tab forward [flags]
```

method `tab.forward` · runs in extension · aliases: `tabctl forward` · tab-scoped

Like the browser forward button. A no-op without a history entry, then `navigated` is false.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--wait` | `none`, `domcontentloaded`, `load`, `networkidle` | `"load"` | When to return: `none` (immediately), `domcontentloaded`, `load` (default), or `networkidle` (no requests for 500 ms). Heavy pages may never fire `load` or go idle: when the DOM is ready by the timeout, the command succeeds with a `warning` instead of E_TIMEOUT. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{tabId, url, title, status, navigated, httpStatus?, warning?}`

```sh
tabctl forward
```

<a id="cmd-tab-reload"></a>

### `tabctl tab reload`

Reload the tab.

```
tabctl tab reload [flags]
```

method `tab.reload` · runs in extension · aliases: `tabctl reload` · tab-scoped

hard=true bypasses the cache. Refs become invalid.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--hard` | boolean | `false` | Bypass the cache (default false). |
| `--wait` | `none`, `domcontentloaded`, `load`, `networkidle` | `"load"` | When to return: `none` (immediately), `domcontentloaded`, `load` (default), or `networkidle` (no requests for 500 ms). Heavy pages may never fire `load` or go idle: when the DOM is ready by the timeout, the command succeeds with a `warning` instead of E_TIMEOUT. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{tabId, url, title, status, navigated, httpStatus?, warning?}`

```sh
tabctl reload
tabctl tab reload --hard
```

<a id="cmd-tab-info"></a>

### `tabctl tab info`

Show details of a controlled tab.

```
tabctl tab info [tab] [flags]
```

method `tab.info` · runs in extension · tab-scoped

Tab metadata from the browser (no page script involved). For page-level details use page.info.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{id, title, url, active, status, groupId, windowId, pinned, muted, current}`

```sh
tabctl tab info
tabctl tab info 812
```

<a id="cmd-tab-duplicate"></a>

### `tabctl tab duplicate`

Duplicate a controlled tab (the copy joins the same agent group).

```
tabctl tab duplicate [flags]
```

method `tab.duplicate` · runs in extension · tab-scoped

The duplicate becomes the current tab.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{id, title, url, active, status, groupId, windowId, pinned, muted, current}`

```sh
tabctl tab duplicate
```

<a id="cmd-tab-wait"></a>

### `tabctl tab wait`

Wait until the tab reaches a load state and/or URL.

```
tabctl tab wait [flags]
```

method `tab.wait` · runs in extension · tab-scoped

With `url`, waits until the tab URL matches (substring, glob with *, or /regex/). With `state`, waits for that load state. Use after clicks that trigger navigation.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--state` | `domcontentloaded`, `load`, `networkidle` | `"load"` | Load state to wait for (default load). |
| `--url` | string |  | URL pattern: substring, glob with *, or /regex/. |
| `--timeout-ms` | integer | `10000` | Max ms to wait before failing with E_TIMEOUT (default 10000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{url, title, status, waitedMs}`

```sh
tabctl tab wait --state networkidle
tabctl tab wait --url "*/dashboard*"
```

<a id="cmd-tab-pin"></a>

### `tabctl tab pin`

Pin or unpin a controlled tab.

```
tabctl tab pin [flags]
```

method `tab.pin` · runs in extension · tab-scoped

Pinning (pinned=true) fails with E_UNSUPPORTED wherever agent groups are native tab groups (Chromium browsers, Firefox): browsers cannot keep a pinned tab inside a tab group, so the tab would leave agent control. It only works with virtual groups. Unpinning always works.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--pinned` | boolean | `true` | true to pin (default), false to unpin. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{id, title, url, active, status, groupId, windowId, pinned, muted, current}`

```sh
tabctl tab pin
tabctl tab pin --pinned false
```

<a id="cmd-tab-mute"></a>

### `tabctl tab mute`

Mute or unmute a controlled tab.

```
tabctl tab mute [flags]
```

method `tab.mute` · runs in extension · tab-scoped

Silences audio/video playback in the tab.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--muted` | boolean | `true` | true to mute (default), false to unmute. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{id, title, url, active, status, groupId, windowId, pinned, muted, current}`

```sh
tabctl tab mute
tabctl tab mute --muted false
```

<a id="cmd-tab-zoom"></a>

### `tabctl tab zoom`

Set the browser zoom factor of a tab.

```
tabctl tab zoom <factor> [flags]
```

method `tab.zoom` · runs in extension · tab-scoped

1 = 100%. Affects layout like Ctrl+/-; for device emulation use emulate.viewport.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--factor` | number | **required** | Zoom factor, 0.25 to 5. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{factor}`

```sh
tabctl tab zoom 1.5
```

<a id="page"></a>

## Page reading

<a id="cmd-page-map"></a>

### `tabctl page map`

Map the page: list visible interactive/meaningful elements with refs (e1k3f, e2k3f...) for other commands.

```
tabctl page map [flags]
```

method `page.map` · runs in extension · aliases: `tabctl map` · tab-scoped

The primary way to "see" a page. Walks the DOM (open shadow roots and same-origin iframes included) and prints a compact outline: `[e3k3f] textbox "Email" value="" required`. Pass the refs as locators to click/fill/etc. A ref is `e<n>` plus a tag of the page (document) that issued it, so refs expire on navigation (E_REF_NOT_FOUND): re-run map after the page changes. Use --all to include text blocks, --within to map one region, --viewport-only to cut output.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--all` | boolean | `false` | Also include non-interactive text blocks (paragraphs, list items, cells). |
| `--within` | string |  | Only map inside this element. Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--viewport-only` | boolean | `false` | Only elements currently in the viewport. |
| `--max` | integer | `500` | Maximum number of elements (default 500). |
| `--format` | `text`, `json` | `"text"` | `text` (compact outline for LLMs) or `json` (role, name, tag, rect, attributes, state). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{url, title, viewport:{width,height}, scroll:{x,y,height}, count, truncated, text?: string, elements?: [{ref, role, name, tag, rect, value?, attrs, states}]}`

```sh
tabctl map
tabctl map --all --within "css=main"
tabctl map --viewport-only --format json
```

<a id="cmd-page-text"></a>

### `tabctl page text`

Get the visible text of the page or an element (whitespace-normalized).

```
tabctl page text [locator] [flags]
```

method `page.text` · runs in extension · aliases: `tabctl text` · tab-scoped

Cheaper than html for reading content. Hidden elements are skipped.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string |  | Element to read (default: whole page). Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--max-chars` | integer |  | Return at most this many characters, starting at `offset`. When more follows, `truncated` is true and `nextOffset` is where the next chunk starts. MCP tools default to 40000. |
| `--offset` | integer | `0` | Character offset to start from (default 0): pass the previous `nextOffset` to read the next chunk. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{text, length, offset, nextOffset?, truncated}`

```sh
tabctl text
tabctl text "css=article" --max-chars 4000
tabctl text --max-chars 4000 --offset 4000
```

<a id="cmd-page-html"></a>

### `tabctl page html`

Get the HTML of the page or an element.

```
tabctl page html [locator] [flags]
```

method `page.html` · runs in extension · aliases: `tabctl html` · tab-scoped

outer=true (default) includes the element tag itself. Can be large: use a locator, or read it in chunks with maxChars + offset.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string |  | Element to serialize (default: document). Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--outer` | boolean | `true` | outerHTML (true, default) or innerHTML (false). |
| `--max-chars` | integer |  | Return at most this many characters, starting at `offset`. When more follows, `truncated` is true and `nextOffset` is where the next chunk starts. MCP tools default to 40000. |
| `--offset` | integer | `0` | Character offset to start from (default 0): pass the previous `nextOffset` to read the next chunk. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{html, length, offset, nextOffset?, truncated}`

```sh
tabctl html "#main" --outer false
tabctl page html --max-chars 20000
```

<a id="cmd-page-markdown"></a>

### `tabctl page markdown`

Convert the main content (or an element) to Markdown.

```
tabctl page markdown [locator] [flags]
```

method `page.markdown` · runs in extension · aliases: `tabctl markdown`, `tabctl md` · tab-scoped

Readability-lite: picks the main content block, drops nav/ads/scripts, keeps headings, links, lists, tables, code. Best format for an LLM to read an article. Long pages: read in chunks with maxChars + offset (nextOffset).

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string |  | Element to convert (default: detected main content). Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--max-chars` | integer |  | Return at most this many characters, starting at `offset`. When more follows, `truncated` is true and `nextOffset` is where the next chunk starts. MCP tools default to 40000. |
| `--offset` | integer | `0` | Character offset to start from (default 0): pass the previous `nextOffset` to read the next chunk. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{markdown, title, length, offset, nextOffset?, truncated}`

```sh
tabctl md
tabctl markdown "css=#content"
tabctl md --max-chars 8000 --offset 8000
```

<a id="cmd-page-links"></a>

### `tabctl page links`

List links on the page (text and absolute href).

```
tabctl page links [filter] [flags]
```

method `page.links` · runs in extension · aliases: `tabctl links` · tab-scoped

Filter is a case-insensitive substring matched against link text and href.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--filter` | string |  | Only links whose text or href contains this (case-insensitive). |
| `--limit` | integer | `500` | Return at most this many entries (default 500). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{links: [{ref, text, href, visible}], count, truncated}`

```sh
tabctl links
tabctl links pricing
```

<a id="cmd-page-forms"></a>

### `tabctl page forms`

List forms and their fields with labels, current values and refs.

```
tabctl page forms [flags]
```

method `page.forms` · runs in extension · aliases: `tabctl forms` · tab-scoped

Use it before filling a form: gives each field a ref, its label, type, value, required flag and options.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{forms: [{ref, name?, action?, method?, fields: [{ref, tag, type, name, label, value, required, disabled, options?}]}]}`

```sh
tabctl page forms
```

<a id="cmd-page-find"></a>

### `tabctl page find`

Find elements containing text (or matching a regex) and return refs.

```
tabctl page find <text> [flags]
```

method `page.find` · runs in extension · aliases: `tabctl find` · tab-scoped

Searches all text in the page, including hidden elements: visible matches come first and each match has `visible` (a hidden one cannot be clicked until it is shown). Returns the smallest elements containing each match, with refs usable as locators; `count` counts every match, `truncated` is set when `limit` cut the list. Faster than map when you know what you are looking for.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--text` | string | **required** | Text to search for (case-insensitive substring). |
| `--regex` | boolean | `false` | Treat `text` as a JavaScript regular expression. |
| `--limit` | integer | `50` | Return at most this many entries (default 50). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{matches: [{ref, role, name, text, tag, visible}], count, truncated}`

```sh
tabctl find "Add to cart"
tabctl find "\$\d+\.\d{2}" --regex
```

<a id="cmd-page-query"></a>

### `tabctl page query`

Extract structured data with a CSS selector (text plus chosen attributes).

```
tabctl page query <selector> [attrs...] [flags]
```

method `page.query` · runs in extension · aliases: `tabctl query` · tab-scoped

For scraping lists: each match returns its text and the requested attributes (e.g. href, src, data-id). Special attrs: `value`, `html`, `ref`.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--selector` | string | **required** | CSS selector. |
| `--attrs` | string[] |  | Attributes to include per match (default none; `ref` adds a usable ref). |
| `--limit` | integer | `100` | Return at most this many entries (default 100). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{items: [{text, attrs: {...}}], count, truncated}`

```sh
tabctl query "a.product" href data-sku
tabctl page query "table tr" --limit 20
```

<a id="cmd-page-info"></a>

### `tabctl page info`

Get page details: URL, title, readyState, viewport, scroll position, document size, frames.

```
tabctl page info [flags]
```

method `page.info` · runs in extension · tab-scoped

Runs in the page; use tab.info for browser-level tab data.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{url, title, readyState, viewport:{width,height,deviceScaleFactor}, scroll:{x,y}, document:{width,height}, frames: [{url, name}]}`

```sh
tabctl page info
```

<a id="cmd-page-accessibility"></a>

### `tabctl page accessibility`

Get the compacted accessibility tree (roles, names, states) via the debugger.

```
tabctl page accessibility [flags]
```

method `page.accessibility` · runs in extension · aliases: `tabctl a11y` · tab-scoped · requires: debugger

Uses CDP Accessibility.getFullAXTree, so it reflects what screen readers see. Chromium only. For most agent tasks `map` is cheaper.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--interesting-only` | boolean | `true` | Drop ignored/generic nodes (default true). |
| `--max-depth` | integer |  | Limit tree depth. |
| `--format` | `text`, `json` | `"text"` | `text` indented outline or `json` tree. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{text?: string, tree?: {role, name, value?, states, children}}`

```sh
tabctl a11y
tabctl page accessibility --format json --max-depth 6
```

<a id="el"></a>

## Element interaction

<a id="cmd-el-click"></a>

### `tabctl el click`

Click an element (auto-waits until it is visible, enabled and stable, scrolls it into view).

```
tabctl el click <locator> [flags]
```

method `el.click` · runs in extension · aliases: `tabctl click` · tab-scoped

Uses trusted input via the debugger when available, otherwise synthetic events. If the click navigates, follow up with tab.wait or wait.url (the result has navigated: true when the page navigated away while the click was sent). If the element is covered by an overlay, the error names the covering element.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string | **required** | Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--button` | `left`, `right`, `middle` | `"left"` | Mouse button (default left). |
| `--click-count` | integer | `1` | Number of clicks (default 1). |
| `--modifiers` | string[] |  | Modifier keys held during the click. |
| `--force` | boolean | `false` | Skip actionability checks (visible, enabled, stable, not covered). Use only when checks misfire. |
| `--timeout-ms` | integer | `5000` | Max ms to auto-wait for the element to be attached, visible, enabled and stable (default 5000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, locator, ref, count, driver, navigated?, warning?}`

```sh
tabctl click e12k3f
tabctl click "text=Sign in"
tabctl click "role=link[name=\"Docs\"]" --modifiers Control
```

<a id="cmd-el-dblclick"></a>

### `tabctl el dblclick`

Double-click an element.

```
tabctl el dblclick <locator> [flags]
```

method `el.dblclick` · runs in extension · aliases: `tabctl dblclick` · tab-scoped

Same actionability checks as el.click.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string | **required** | Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--force` | boolean | `false` | Skip actionability checks (visible, enabled, stable, not covered). Use only when checks misfire. |
| `--timeout-ms` | integer | `5000` | Max ms to auto-wait for the element to be attached, visible, enabled and stable (default 5000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, locator, ref, count, driver, navigated?, warning?}`

```sh
tabctl dblclick e7k3f
```

<a id="cmd-el-hover"></a>

### `tabctl el hover`

Move the mouse over an element (reveals hover menus and tooltips).

```
tabctl el hover <locator> [flags]
```

method `el.hover` · runs in extension · aliases: `tabctl hover` · tab-scoped

Trusted hover requires the debugger; otherwise dispatches mouseover/mouseenter/mousemove.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string | **required** | Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--force` | boolean | `false` | Skip actionability checks (visible, enabled, stable, not covered). Use only when checks misfire. |
| `--timeout-ms` | integer | `5000` | Max ms to auto-wait for the element to be attached, visible, enabled and stable (default 5000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, locator, ref, count, driver, warning?}`

```sh
tabctl hover "css=nav .menu"
```

<a id="cmd-el-type"></a>

### `tabctl el type`

Type text key by key into an element (or the focused element).

```
tabctl el type [locator] <text> [flags]
```

method `el.type` · runs in extension · aliases: `tabctl type` · tab-scoped

Appends to the current value and fires real key events, which some apps require. To replace a value quickly use el.fill. Use input.press for special keys like Enter. With a locator the element must accept text (input, textarea, contenteditable) and take focus. Without one, fails with E_ELEMENT_NOT_INTERACTABLE when nothing is focused; a focused element that does not accept text still gets the keys and the result carries a `warning`.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string |  | Element to focus first (default: the focused element). Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--text` | string | **required** | Text to type. |
| `--delay-ms` | integer | `0` | Delay between keystrokes in ms (default 0). |
| `--clear` | boolean | `false` | Clear the field before typing. |
| `--timeout-ms` | integer | `5000` | Max ms to auto-wait for the element to be attached, visible, enabled and stable (default 5000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, locator: string | null, ref?, count?, driver, warning?} (ref and count only with a locator; warning: ambiguous locator, or the focused element does not accept text)`

```sh
tabctl type e3k3f "hello world"
tabctl type "search terms" --delay-ms 30
```

<a id="cmd-el-fill"></a>

### `tabctl el fill`

Set the value of an input, textarea, select or contenteditable (fires input and change).

```
tabctl el fill <locator> <value> [flags]
```

method `el.fill` · runs in extension · aliases: `tabctl fill` · tab-scoped

Fast and reliable for forms: replaces the whole value in one step. Works with React/Vue controlled inputs. Use el.type when per-key events matter.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string | **required** | Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--value` | string | **required** | New value. |
| `--timeout-ms` | integer | `5000` | Max ms to auto-wait for the element to be attached, visible, enabled and stable (default 5000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, locator, ref, count, driver, warning?}`

```sh
tabctl fill e3k3f alice@example.com
tabctl fill "css=#password" "s3cret"
```

<a id="cmd-el-clear"></a>

### `tabctl el clear`

Clear the value of an input, textarea or contenteditable.

```
tabctl el clear <locator> [flags]
```

method `el.clear` · runs in extension · tab-scoped

Fires input and change events.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string | **required** | Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--timeout-ms` | integer | `5000` | Max ms to auto-wait for the element to be attached, visible, enabled and stable (default 5000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, locator, ref, count, driver, warning?}`

```sh
tabctl el clear e3k3f
```

<a id="cmd-el-select"></a>

### `tabctl el select`

Select option(s) in a <select> by value or visible label.

```
tabctl el select <locator> <values...> [flags]
```

method `el.select` · runs in extension · aliases: `tabctl select` · tab-scoped

Each entry matches an option value first, then its label. Multiple values need a multi-select.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string | **required** | Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--values` | string[] | **required** | Option values or labels to select. |
| `--timeout-ms` | integer | `5000` | Max ms to auto-wait for the element to be attached, visible, enabled and stable (default 5000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, locator, ref, count, selected: string[], driver, warning?}`

```sh
tabctl select e9k3f "United States"
tabctl select "css=#sizes" S M
```

<a id="cmd-el-check"></a>

### `tabctl el check`

Check a checkbox or radio button (no-op if already checked).

```
tabctl el check <locator> [flags]
```

method `el.check` · runs in extension · aliases: `tabctl check` · tab-scoped

Clicks the element (or its label) only when needed, then verifies the state.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string | **required** | Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--force` | boolean | `false` | Skip actionability checks (visible, enabled, stable, not covered). Use only when checks misfire. |
| `--timeout-ms` | integer | `5000` | Max ms to auto-wait for the element to be attached, visible, enabled and stable (default 5000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, locator, ref, count, changed, driver, warning?}`

```sh
tabctl check e14k3f
```

<a id="cmd-el-uncheck"></a>

### `tabctl el uncheck`

Uncheck a checkbox (no-op if already unchecked).

```
tabctl el uncheck <locator> [flags]
```

method `el.uncheck` · runs in extension · aliases: `tabctl uncheck` · tab-scoped

Clicks only when needed, then verifies the state.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string | **required** | Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--force` | boolean | `false` | Skip actionability checks (visible, enabled, stable, not covered). Use only when checks misfire. |
| `--timeout-ms` | integer | `5000` | Max ms to auto-wait for the element to be attached, visible, enabled and stable (default 5000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, locator, ref, count, changed, driver, warning?}`

```sh
tabctl uncheck e14k3f
```

<a id="cmd-el-focus"></a>

### `tabctl el focus`

Focus an element.

```
tabctl el focus <locator> [flags]
```

method `el.focus` · runs in extension · aliases: `tabctl focus` · tab-scoped

Useful before input.press or el.type without a locator.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string | **required** | Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--timeout-ms` | integer | `5000` | Max ms to auto-wait for the element to be attached, visible, enabled and stable (default 5000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, locator, ref, count, driver, warning?}`

```sh
tabctl focus e3k3f
```

<a id="cmd-el-scroll-into-view"></a>

### `tabctl el scroll-into-view`

Scroll an element into view (centered).

```
tabctl el scroll-into-view <locator> [flags]
```

method `el.scrollIntoView` · runs in extension · tab-scoped

Interactions already scroll automatically; use this for screenshots or lazy-loaded content.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string | **required** | Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--timeout-ms` | integer | `5000` | Max ms to auto-wait for the element to be attached, visible, enabled and stable (default 5000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, locator, ref, count, driver, warning?}`

```sh
tabctl el scroll-into-view e40k3f
```

<a id="cmd-el-upload"></a>

### `tabctl el upload`

Set files on an <input type=file>.

```
tabctl el upload <locator> <files...> [flags]
```

method `el.upload` · runs in extension · aliases: `tabctl upload` · tab-scoped

Paths must exist on the machine where the daemon and the browser run. Uses the debugger when it is available (Chromium); otherwise (Firefox, or the debugger off or blocked) the daemon reads the files and the page script sets them on the input, up to 32 MiB in total. Selects the files as the file picker would; submit the form separately.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string | **required** | Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--files` | string[] | **required** | Absolute file paths readable by the browser. |
| `--timeout-ms` | integer | `5000` | Max ms to auto-wait for the element to be attached, visible, enabled and stable (default 5000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, locator, ref, count, files: number, driver, warning?}`

```sh
tabctl upload "css=input[type=file]" /home/me/report.pdf
```

<a id="cmd-el-drag"></a>

### `tabctl el drag`

Drag one element onto another.

```
tabctl el drag <from> <to> [flags]
```

method `el.drag` · runs in extension · aliases: `tabctl drag` · tab-scoped

Uses trusted mouse events via the debugger when available, otherwise synthesizes HTML5 drag-and-drop events.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--from` | string | **required** | Element to drag. Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--to` | string | **required** | Drop target. Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--force` | boolean | `false` | Skip the actionability checks (visible, enabled, stable, not covered) of the dragged element. |
| `--timeout-ms` | integer | `5000` | Max ms to auto-wait for the element to be attached, visible, enabled and stable (default 5000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, from, to, fromRef, toRef, fromCount, toCount, driver, warning?}`

```sh
tabctl drag e5k3f e9k3f
```

<a id="cmd-el-info"></a>

### `tabctl el info`

Inspect an element: rect, visibility, enabled, attributes, computed role and name.

```
tabctl el info <locator> [flags]
```

method `el.info` · runs in extension · aliases: `tabctl inspect` · tab-scoped

Does not wait for actionability. Fails with E_ELEMENT_NOT_FOUND when nothing matches.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string | **required** | Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ref, tag, role, name, text, value?, rect:{x,y,width,height}, visible, enabled, checked?, attrs, count}`

```sh
tabctl el info e12k3f
tabctl inspect "css=button.primary"
```

<a id="input"></a>

## Keyboard and mouse

<a id="cmd-input-press"></a>

### `tabctl input press`

Press keys or shortcuts (e.g. Enter, Tab, Escape, Control+A, Shift+Tab).

```
tabctl input press <keys...> [flags]
```

method `input.press` · runs in extension · aliases: `tabctl press` · tab-scoped

Keys follow KeyboardEvent.key names; combine modifiers with +. Several keys are pressed in sequence. Goes to the focused element unless a locator is given.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--keys` | string[] | **required** | Keys to press in order, e.g. ["Control+A", "Backspace"]. |
| `--locator` | string |  | Focus this element first. Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--delay-ms` | integer | `0` | Delay between key presses in ms. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, driver}`

```sh
tabctl press Enter
tabctl press Control+A Backspace
tabctl press Tab --locator e3k3f
```

<a id="cmd-input-scroll"></a>

### `tabctl input scroll`

Scroll the page or an element by pixels, or to the top/bottom.

```
tabctl input scroll [flags]
```

method `input.scroll` · runs in extension · aliases: `tabctl scroll` · tab-scoped

x/y are deltas in CSS pixels (positive = right/down). `to` jumps to top or bottom. With a locator, scrolls that element. Without one it scrolls the page, or, when the page itself cannot scroll (app shells with an `overflow: auto` pane), the scroll container under the viewport center (else the largest visible one); `target` says which. If that is not the list you meant, pass --locator. `moved: false` means nothing scrolled; `atBottom` is only true for a target that can scroll. Useful to trigger lazy loading.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--x` | number | `0` | Horizontal delta in px. |
| `--y` | number | `0` | Vertical delta in px. |
| `--to` | `top`, `bottom` |  | Scroll to the top or bottom (overrides x/y). |
| `--locator` | string |  | Scroll inside this element (default: the page, or the app's inner scroll container). Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{scroll:{x,y}, atBottom, moved, scrollable, target: 'page' | element}`

```sh
tabctl scroll --y 800
tabctl scroll --to bottom
```

<a id="cmd-input-mouse"></a>

### `tabctl input mouse`

Low-level mouse action at viewport coordinates (move, down, up, click).

```
tabctl input mouse <action> <x> <y> [flags]
```

method `input.mouse` · runs in extension · aliases: `tabctl mouse` · tab-scoped

For canvases, maps and custom widgets where elements have no useful locator. Coordinates are CSS pixels relative to the viewport (see map --format json rects). Trusted events need the debugger.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--action` | `move`, `down`, `up`, `click` | **required** | Mouse action. |
| `--x` | number | **required** | X coordinate in viewport CSS pixels. |
| `--y` | number | **required** | Y coordinate in viewport CSS pixels. |
| `--button` | `left`, `right`, `middle` | `"left"` | Mouse button (default left). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, driver}`

```sh
tabctl mouse click 200 340
tabctl input mouse move 10 10
```

<a id="wait"></a>

## Waiting

<a id="cmd-wait-selector"></a>

### `tabctl wait selector`

Wait for an element to be attached, visible, hidden or detached.

```
tabctl wait selector <locator> [flags]
```

method `wait.selector` · runs in extension · aliases: `tabctl wait-for` · tab-scoped

Default state is visible. Use after actions that render content asynchronously. Fails with E_TIMEOUT.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--locator` | string | **required** | Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--state` | `attached`, `visible`, `hidden`, `detached` | `"visible"` | State to wait for (default visible). |
| `--timeout-ms` | integer | `10000` | Max ms to wait before failing with E_TIMEOUT (default 10000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, waitedMs}`

```sh
tabctl wait selector "css=.results"
tabctl wait-for e5k3f --state hidden
```

<a id="cmd-wait-text"></a>

### `tabctl wait text`

Wait until text appears on the page (or disappears with gone=true).

```
tabctl wait text <text> [flags]
```

method `wait.text` · runs in extension · tab-scoped

Case-insensitive substring match on visible text.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--text` | string | **required** | Text to wait for. |
| `--gone` | boolean | `false` | Wait for the text to disappear instead. |
| `--timeout-ms` | integer | `10000` | Max ms to wait before failing with E_TIMEOUT (default 10000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, waitedMs}`

```sh
tabctl wait text "Order confirmed"
tabctl wait text Loading --gone
```

<a id="cmd-wait-url"></a>

### `tabctl wait url`

Wait until the tab URL matches a pattern.

```
tabctl wait url <pattern> [flags]
```

method `wait.url` · runs in extension · tab-scoped

Pattern: substring, glob with * (e.g. "*/checkout/*"), or /regex/flags.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--pattern` | string | **required** | Substring, glob, or /regex/. |
| `--timeout-ms` | integer | `10000` | Max ms to wait before failing with E_TIMEOUT (default 10000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{url, waitedMs}`

```sh
tabctl wait url "/dashboard"
tabctl wait url "/\/orders\/\d+/"
```

<a id="cmd-wait-idle"></a>

### `tabctl wait idle`

Wait for network idle (no requests for idleMs).

```
tabctl wait idle [flags]
```

method `wait.idle` · runs in extension · tab-scoped

Good after client-side navigation or infinite scroll. Long-polling pages may never go idle.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--idle-ms` | integer | `500` | Quiet period in ms (default 500). |
| `--timeout-ms` | integer | `10000` | Max ms to wait before failing with E_TIMEOUT (default 10000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ok: true, waitedMs}`

```sh
tabctl wait idle
tabctl wait idle --idle-ms 1000
```

<a id="cmd-wait-function"></a>

### `tabctl wait function`

Wait until a JavaScript expression evaluates truthy in the page.

```
tabctl wait function <expression> [flags]
```

method `wait.function` · runs in extension · tab-scoped · runs page JavaScript (off when the extension option is off)

The expression runs in the main world (page globals visible), polled every pollMs.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--expression` | string | **required** | JS expression, e.g. `window.appReady === true`. |
| `--poll-ms` | integer | `100` | Polling interval in ms (default 100). |
| `--timeout-ms` | integer | `10000` | Max ms to wait before failing with E_TIMEOUT (default 10000). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{value, waitedMs}`

```sh
tabctl wait function "document.querySelectorAll('.row').length > 10"
```

<a id="cmd-wait-time"></a>

### `tabctl wait time`

Sleep for a fixed number of milliseconds.

```
tabctl wait time <ms> [flags]
```

method `wait.time` · runs in daemon · aliases: `tabctl sleep`

Last resort: prefer wait.selector, wait.text, wait.url or wait.idle, which return as soon as the page is ready. Useful inside batch steps.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--ms` | integer | **required** | Milliseconds to sleep. |

**Result:** `{waitedMs}`

```sh
tabctl wait time 1500
tabctl sleep 500
```

<a id="js"></a>

## JavaScript

<a id="cmd-js-eval"></a>

### `tabctl js eval`

Evaluate a JavaScript expression in the page and return its JSON value.

```
tabctl js eval <expression> [flags]
```

method `js.eval` · runs in extension · aliases: `tabctl eval` · tab-scoped · runs page JavaScript (off when the extension option is off)

Promises are awaited. The value must be JSON-serializable (DOM nodes become descriptions). Uses the debugger when available, which works even under strict page CSP; otherwise chrome.scripting. For multi-statement code use js.run.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--expression` | string | **required** | JS expression, e.g. `document.title`. |
| `--world` | `main`, `isolated` | `"main"` | JS world: `main` sees the page's own globals (window.app, framework state); `isolated` is the extension's private world (page cannot tamper with it). |
| `--await-promise` | boolean | `true` | Await a returned promise (default true). |
| `--args` | array |  | JSON values passed to the script, available as `args` (args[0], args[1], ...). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{value, type, driver}`

```sh
tabctl eval document.title
tabctl eval "[...document.images].length" --raw
```

<a id="cmd-js-run"></a>

### `tabctl js run`

Run a multi-statement script (function body); `return` gives the result, `args` holds arguments.

```
tabctl js run <code> [flags]
```

method `js.run` · runs in extension · tab-scoped · runs page JavaScript (off when the extension option is off)

The code is wrapped in an async function, so `await` and `return` work. The CLI can read the code from a file with --file. Thrown errors come back as E_SCRIPT_ERROR with the stack.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--code` | string | **required** | Function body, e.g. `const n = 1; return n + 1;`. |
| `--args` | array |  | JSON values passed to the script, available as `args` (args[0], args[1], ...). |
| `--world` | `main`, `isolated` | `"main"` | JS world: `main` sees the page's own globals (window.app, framework state); `isolated` is the extension's private world (page cannot tamper with it). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |
| `--file` / `-f` | string | | Read the code from this file (`-` for stdin) instead of the positional argument. (CLI only) |

**Result:** `{value, type, driver}`

```sh
tabctl js run "return [...document.querySelectorAll('h2')].map(h => h.textContent)"
tabctl js run --file ./extract.js --params '{"args":[10]}'
```

<a id="cmd-js-inject"></a>

### `tabctl js inject`

Register an init script that runs at document start on every navigation of the tab.

```
tabctl js inject <code> [flags]
```

method `js.inject` · runs in extension · tab-scoped · runs page JavaScript (off when the extension option is off)

Persistent until js.uninject or the tab closes. runAt=document_start (default) applies from the next navigation; runAt=now also runs it immediately in the current document. Runs in the main world.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--code` | string | **required** | Script source. |
| `--run-at` | `document_start`, `now` | `"document_start"` | `document_start` (future navigations) or `now` (also run immediately). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |
| `--file` / `-f` | string | | Read the code from this file (`-` for stdin) instead of the positional argument. (CLI only) |

**Result:** `{id}`

```sh
tabctl js inject "window.__agent = true" --run-at now
```

<a id="cmd-js-uninject"></a>

### `tabctl js uninject`

Remove init scripts registered with js.inject (one by id, or all for the tab).

```
tabctl js uninject [id] [flags]
```

method `js.uninject` · runs in extension · tab-scoped

Already-running code is not undone; only future navigations are affected.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--id` | string |  | Id returned by js.inject (default: all). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{removed: number}`

```sh
tabctl js uninject
tabctl js uninject inj-1
```

<a id="script"></a>

## Script library

<a id="cmd-script-save"></a>

### `tabctl script save`

Save a reusable JavaScript snippet to the script library.

```
tabctl script save <name> <code> [flags]
```

method `script.save` · runs in daemon

Scripts live in ~/.config/tabctl/scripts/<name>.js and run like js.run: a function body where `return` gives the result and `args` holds the arguments. Overwrites an existing script of the same name.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--name` | string | **required** | Script name: letters, digits, dot, dash, underscore (stored as <name>.js). |
| `--code` | string | **required** | Script body (function body; `return` the result). |
| `--description` | string |  | One-line description shown in `script list`. |
| `--file` / `-f` | string | | Read the code from this file (`-` for stdin) instead of the positional argument. (CLI only) |

**Result:** `{name, path, bytes}`

```sh
tabctl script save title "return document.title"
tabctl script save scrape-prices --file ./prices.js --description "Extract product prices"
```

<a id="cmd-script-list"></a>

### `tabctl script list`

List saved scripts with their descriptions.

```
tabctl script list [flags]
```

method `script.list` · runs in daemon · aliases: `tabctl scripts`

Shows the script library (~/.config/tabctl/scripts). Run one with `script exec <name>`.

**Result:** `{scripts: [{name, description?, bytes, updatedAt}]}`

```sh
tabctl script list
```

<a id="cmd-script-get"></a>

### `tabctl script get`

Print the source of a saved script.

```
tabctl script get <name> [flags]
```

method `script.get` · runs in daemon

Returns the code and metadata of one library script.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--name` | string | **required** | Script name: letters, digits, dot, dash, underscore (stored as <name>.js). |

**Result:** `{name, description?, code, path}`

```sh
tabctl script get title --raw
```

<a id="cmd-script-delete"></a>

### `tabctl script delete`

Delete a saved script.

```
tabctl script delete <name> [flags]
```

method `script.delete` · runs in daemon · aliases: `tabctl script rm`

Removes <name>.js from the script library. Fails with E_INVALID_PARAMS if it does not exist.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--name` | string | **required** | Script name: letters, digits, dot, dash, underscore (stored as <name>.js). |

**Result:** `{deleted: true}`

```sh
tabctl script delete title
```

<a id="cmd-script-exec"></a>

### `tabctl script exec`

Run a saved script in a tab (like js.run) and return its result.

```
tabctl script exec <name> [args...] [flags]
```

method `script.exec` · runs in daemon · aliases: `tabctl run` · tab-scoped

Loads the script from the library and executes it via js.run in the target tab, so the same CSP/world rules apply. Extra positionals become `args`.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--name` | string | **required** | Script name: letters, digits, dot, dash, underscore (stored as <name>.js). |
| `--args` | array |  | JSON values passed to the script, available as `args` (args[0], args[1], ...). |
| `--world` | `main`, `isolated` | `"main"` | JS world to run in (see js.run). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{value, type, driver}`

```sh
tabctl script exec title
tabctl run scrape-prices 10 EUR
```

<a id="capture"></a>

## Capture

<a id="cmd-capture-screenshot"></a>

### `tabctl capture screenshot`

Take a screenshot of the viewport, full page, an element, or a clip rectangle.

```
tabctl capture screenshot [path] [flags]
```

method `capture.screenshot` · runs in extension · aliases: `tabctl screenshot`, `tabctl shot` · tab-scoped

The CLI writes the image to a file and prints the path (use --base64 to print data instead). With the debugger it works on background tabs and supports fullPage; without it the tab is activated and only the viewport is captured.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--format` | `png`, `jpeg`, `webp` | `"png"` | Image format (default png). |
| `--quality` | integer |  | jpeg/webp quality 0-100. |
| `--full-page` | boolean | `false` | Capture the whole scrollable page (debugger). |
| `--locator` | string |  | Capture only this element. Element locator: a ref like `e12k3f` from `map` (refs carry a tag of the page that issued them and fail after navigation), `css=<selector>` (or any string starting with #, ., [), `text=<visible text>` (substring; quote for exact), `role=button[name="Save"]`, or `xpath=<expr>`. |
| `--clip` | object |  | Capture this rectangle (CSS pixels relative to the page). |
| `--scale` | number |  | Scale factor of the output image. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |
| `--path` / `-o` | string | | Write the screenshot to this file (default: ./screenshot-<timestamp>.png) and print the path. (CLI only) |
| `--base64` | boolean | | Print base64 data instead of writing a file. (CLI only) |

**Result:** `{data: base64, format, width, height, driver} (CLI: {path, bytes, format, width, height})`

```sh
tabctl screenshot
tabctl screenshot page.png --full-page
tabctl shot --locator e4k3f --format jpeg
```

<a id="cmd-capture-pdf"></a>

### `tabctl capture pdf`

Print the page to PDF (Chromium debugger).

```
tabctl capture pdf [path] [flags]
```

method `capture.pdf` · runs in extension · aliases: `tabctl pdf` · tab-scoped · requires: debugger

The CLI writes the PDF to a file and prints the path. Uses print CSS.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--landscape` | boolean | `false` | Landscape orientation. |
| `--print-background` | boolean | `true` | Include background graphics (default true). |
| `--paper-format` | `Letter`, `Legal`, `Tabloid`, `Ledger`, `A0`, `A1`, `A2`, `A3`, `A4`, `A5`, `A6` | `"A4"` | Paper size (default A4). |
| `--scale` | number | `1` | Rendering scale (default 1). |
| `--page-ranges` | string |  | Pages to print, e.g. "1-3, 5". |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |
| `--path` / `-o` | string | | Write the page to this file (default: ./page-<timestamp>.pdf) and print the path. (CLI only) |
| `--base64` | boolean | | Print base64. (CLI only) |

**Result:** `{data: base64, bytes} (CLI: {path, bytes})`

```sh
tabctl pdf report.pdf
tabctl capture pdf --landscape --paper-format Letter
```

<a id="cmd-capture-snapshot"></a>

### `tabctl capture snapshot`

Save the page as a single-file MHTML archive.

```
tabctl capture snapshot [path] [flags]
```

method `capture.snapshot` · runs in extension · aliases: `tabctl mhtml` · tab-scoped · requires: pageCapture

Includes HTML, CSS and images. Chromium only (pageCapture permission).

| Flag | Type | Default | Description |
|---|---|---|---|
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |
| `--path` / `-o` | string | | Write the page to this file (default: ./page-<timestamp>.mhtml) and print the path. (CLI only) |
| `--base64` | boolean | | Print base64. (CLI only) |

**Result:** `{data: base64, bytes} (CLI: {path, bytes})`

```sh
tabctl mhtml archive.mhtml
```

<a id="console"></a>

## Console

<a id="cmd-console-start"></a>

### `tabctl console start`

Start capturing console messages and uncaught errors of a tab.

```
tabctl console start [flags]
```

method `console.start` · runs in extension · tab-scoped

Messages are buffered per tab (last 1000) until read. Uses the debugger when available, otherwise a main-world hook. Only messages logged after start are captured (earlier ones are not replayed).

| Flag | Type | Default | Description |
|---|---|---|---|
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{capturing: true, driver}`

```sh
tabctl console start
```

<a id="cmd-console-read"></a>

### `tabctl console read`

Read buffered console messages (starts capture implicitly if needed).

```
tabctl console read [flags]
```

method `console.read` · runs in extension · aliases: `tabctl console` · tab-scoped

Filter by minimum level. Use clear=true to consume messages so the next read only shows new ones.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--level` | `debug`, `log`, `info`, `warn`, `error` |  | Minimum level to include (default: all). |
| `--clear` | boolean | `false` | Empty the buffer after reading. |
| `--limit` | integer | `200` | Return at most this many entries (default 200). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{messages: [{level, text, url?, line?, ts}], dropped}`

```sh
tabctl console read
tabctl console --level error --clear
```

<a id="cmd-console-stop"></a>

### `tabctl console stop`

Stop console capture for a tab and drop its buffer.

```
tabctl console stop [flags]
```

method `console.stop` · runs in extension · tab-scoped

Detaches the hook; the debugger detaches too if nothing else uses it.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{capturing: false}`

```sh
tabctl console stop
```

<a id="network"></a>

## Network

<a id="cmd-network-start"></a>

### `tabctl network start`

Start recording network requests of a tab.

```
tabctl network start [flags]
```

method `network.start` · runs in extension · tab-scoped

Records url, method, status, resource type, timing and size (last 2000 requests). With the debugger also headers and, optionally, response bodies for HAR export.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--capture-bodies` | boolean | `false` | Also keep response bodies (debugger; memory heavy). Needed for full HAR. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{recording: true, driver}`

```sh
tabctl network start
```

<a id="cmd-network-read"></a>

### `tabctl network read`

Read recorded requests, optionally filtered.

```
tabctl network read [filter] [flags]
```

method `network.read` · runs in extension · aliases: `tabctl requests` · tab-scoped

filter is a case-insensitive substring of the URL; also narrow by resource type or status. Find API calls and failures quickly. To read what a request returned, pass its id to network.body (debugger).

| Flag | Type | Default | Description |
|---|---|---|---|
| `--filter` | string |  | URL substring filter. |
| `--type` | `document`, `stylesheet`, `image`, `media`, `font`, `script`, `xhr`, `fetch`, `websocket`, `other` |  | Only this resource type. |
| `--failed` | boolean | `false` | Only failed requests (network error or status >= 400). |
| `--clear` | boolean | `false` | Empty the buffer after reading. |
| `--limit` | integer | `200` | Return at most this many entries (default 200). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{requests: [{id, url, method, status, type, mimeType, startedAt, durationMs, size, failed, error?}], dropped}`

```sh
tabctl network read api/
tabctl requests --type fetch --failed
```

<a id="cmd-network-body"></a>

### `tabctl network body`

Read the response body of one recorded request (e.g. the JSON an API call returned).

```
tabctl network body <id> [flags]
```

method `network.body` · runs in extension · tab-scoped · requires: debugger

Takes an id from network.read. Uses the body kept by network.start --capture-bodies, else asks the browser for it (works while it still has it). Text and JSON come back as text; binary content as base64 (`base64: true`). Long bodies come in chunks: call again with offset=nextOffset. Requires the debugger.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--id` | string | **required** | Request id from network.read. |
| `--max-chars` | integer | `100000` | Characters to return (default 100000). |
| `--offset` | integer | `0` | Start of the chunk (default 0). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{id, url, status, mimeType, base64, text, length, offset, nextOffset?, truncated}`

```sh
tabctl network body 1234.56
tabctl network body 1234.56 --raw > orders.json
```

<a id="cmd-network-har"></a>

### `tabctl network har`

Export recorded requests as a HAR 1.2 file (debugger).

```
tabctl network har [path] [flags]
```

method `network.har` · runs in extension · tab-scoped · requires: debugger

Start recording with network.start first (with captureBodies for content). The CLI writes the file.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |
| `--path` / `-o` | string | | Write the network to this file (default: ./network-<timestamp>.har) and print the path. (CLI only) |

**Result:** `{har: object, entries} (CLI: {path, entries})`

```sh
tabctl network har session.har
```

<a id="cmd-network-stop"></a>

### `tabctl network stop`

Stop recording network requests and drop the log.

```
tabctl network stop [flags]
```

method `network.stop` · runs in extension · tab-scoped

Blocking rules (network.block) are not affected.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{recording: false}`

```sh
tabctl network stop
```

<a id="cmd-network-block"></a>

### `tabctl network block`

Block requests matching URL patterns in a tab (ads, trackers, heavy media).

```
tabctl network block <patterns...> [flags]
```

method `network.block` · runs in extension · aliases: `tabctl block` · tab-scoped · requires: declarativeNetRequest

Patterns use declarativeNetRequest urlFilter syntax: `*` wildcard, `||` domain anchor, `^` separator, e.g. "||doubleclick.net^", "*.mp4". Rules are scoped to the tab and session.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--patterns` | string[] | **required** | urlFilter patterns to block. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{blocked: string[]}`

```sh
tabctl block "||googletagmanager.com^" "*.woff2"
```

<a id="cmd-network-unblock"></a>

### `tabctl network unblock`

Remove blocking rules from a tab (some patterns, or all).

```
tabctl network unblock [patterns...] [flags]
```

method `network.unblock` · runs in extension · aliases: `tabctl unblock` · tab-scoped · requires: declarativeNetRequest

Without patterns, removes every rule added by network.block for the tab.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--patterns` | string[] |  | Patterns to unblock (default: all). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{blocked: string[]}`

```sh
tabctl unblock
```

<a id="cookies"></a>

## Cookies

<a id="cmd-cookies-get"></a>

### `tabctl cookies get`

Read cookies for the current tab URL (or a given URL), optionally by name.

```
tabctl cookies get [name] [flags]
```

method `cookies.get` · runs in extension · aliases: `tabctl cookies` · tab-scoped · requires: cookies

Includes httpOnly cookies. Scoped to URLs open in controlled tabs unless anyUrl=true.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--url` | string |  | URL whose cookies to use (default: the current tab URL). |
| `--name` | string |  | Only the cookie with this name. |
| `--any-url` | boolean | `false` | Allow URLs that are not open in a controlled tab (default false: scoped to controlled tabs). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{cookies: [{name, value, domain, path, secure, httpOnly, sameSite, expirationDate?}]}`

```sh
tabctl cookies
tabctl cookies get session_id
```

<a id="cmd-cookies-set"></a>

### `tabctl cookies set`

Set a cookie for the current tab URL (or a given URL).

```
tabctl cookies set <name> <value> [flags]
```

method `cookies.set` · runs in extension · tab-scoped · requires: cookies

Omit expirationDate for a session cookie. Scoped to controlled tab URLs unless anyUrl=true.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--name` | string | **required** | Cookie name. |
| `--value` | string | **required** | Cookie value. |
| `--url` | string |  | URL whose cookies to use (default: the current tab URL). |
| `--domain` | string |  | Cookie domain (default: host of url). |
| `--path` | string |  | Cookie path (default "/"). |
| `--secure` | boolean |  | Secure flag. |
| `--http-only` | boolean |  | HttpOnly flag. |
| `--same-site` | `no_restriction`, `lax`, `strict`, `unspecified` |  | SameSite policy. |
| `--expiration-date` | number |  | Expiry as seconds since the UNIX epoch. |
| `--any-url` | boolean | `false` | Allow URLs that are not open in a controlled tab (default false: scoped to controlled tabs). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{cookie}`

```sh
tabctl cookies set theme dark
tabctl cookies set token abc --http-only --secure
```

<a id="cmd-cookies-clear"></a>

### `tabctl cookies clear`

Delete cookies for the current tab URL (all, or one by name).

```
tabctl cookies clear [name] [flags]
```

method `cookies.clear` · runs in extension · tab-scoped · requires: cookies

Useful to log out or reset a session. Scoped to controlled tab URLs unless anyUrl=true.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--url` | string |  | URL whose cookies to use (default: the current tab URL). |
| `--name` | string |  | Only delete this cookie. |
| `--any-url` | boolean | `false` | Allow URLs that are not open in a controlled tab (default false: scoped to controlled tabs). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{removed: number}`

```sh
tabctl cookies clear
tabctl cookies clear session_id
```

<a id="storage"></a>

## Web storage

<a id="cmd-storage-get"></a>

### `tabctl storage get`

Read the page's localStorage or sessionStorage (all keys, or one).

```
tabctl storage get [key] [flags]
```

method `storage.get` · runs in extension · tab-scoped

Values are strings as stored by the page (often JSON).

| Flag | Type | Default | Description |
|---|---|---|---|
| `--area` | `local`, `session` | `"local"` | localStorage (`local`, default) or sessionStorage (`session`) of the page origin. |
| `--key` | string |  | Only this key. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{origin, entries: {key: value}} or {origin, key, value}`

```sh
tabctl storage get
tabctl storage get authState --area session
```

<a id="cmd-storage-set"></a>

### `tabctl storage set`

Set a key in the page's localStorage or sessionStorage.

```
tabctl storage set <key> <value> [flags]
```

method `storage.set` · runs in extension · tab-scoped

Value must be a string; JSON-encode objects yourself.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--key` | string | **required** | Storage key. |
| `--value` | string | **required** | String value. |
| `--area` | `local`, `session` | `"local"` | localStorage (`local`, default) or sessionStorage (`session`) of the page origin. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{origin, key}`

```sh
tabctl storage set featureFlag on
tabctl storage set cart '{"items":[]}' --area session
```

<a id="cmd-storage-clear"></a>

### `tabctl storage clear`

Clear the page's localStorage or sessionStorage (all, or one key).

```
tabctl storage clear [key] [flags]
```

method `storage.clear` · runs in extension · tab-scoped

Only affects the origin of the tab.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--area` | `local`, `session` | `"local"` | localStorage (`local`, default) or sessionStorage (`session`) of the page origin. |
| `--key` | string |  | Only remove this key. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{origin, removed: number}`

```sh
tabctl storage clear
tabctl storage clear token
```

<a id="emulate"></a>

## Emulation

<a id="cmd-emulate-viewport"></a>

### `tabctl emulate viewport`

Emulate a viewport size, device pixel ratio and mobile mode (debugger).

```
tabctl emulate viewport <width> <height> [flags]
```

method `emulate.viewport` · runs in extension · aliases: `tabctl viewport` · tab-scoped · requires: debugger

Lasts until emulate.reset or the debugger detaches. Responsive layouts re-render immediately.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--width` | integer | **required** | Viewport width in CSS px. |
| `--height` | integer | **required** | Viewport height in CSS px. |
| `--device-scale-factor` | number | `1` | Device pixel ratio. |
| `--mobile` | boolean | `false` | Emulate a mobile device (meta viewport, overlay scrollbars). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{width, height, deviceScaleFactor, mobile}`

```sh
tabctl viewport 390 844 --mobile --device-scale-factor 3
```

<a id="cmd-emulate-user-agent"></a>

### `tabctl emulate user-agent`

Override the User-Agent string for a tab (debugger).

```
tabctl emulate user-agent <ua> [flags]
```

method `emulate.userAgent` · runs in extension · tab-scoped · requires: debugger

Applies to subsequent requests and navigator.userAgent.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--ua` | string | **required** | User-Agent string. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{ua}`

```sh
tabctl emulate user-agent "Mozilla/5.0 (X11; Linux x86_64) MyBot/1.0"
```

<a id="cmd-emulate-device"></a>

### `tabctl emulate device`

Emulate a device preset (viewport, DPR, touch, mobile, user agent).

```
tabctl emulate device <name> [flags]
```

method `emulate.device` · runs in extension · aliases: `tabctl device` · tab-scoped · requires: debugger

Presets: iPhone SE, iPhone 15, iPhone 15 Pro Max, iPad Mini, iPad Pro 11, Pixel 8, Galaxy S23, Desktop HD, Desktop 1080p, Laptop HiDPI.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--name` | `iPhone SE`, `iPhone 15`, `iPhone 15 Pro Max`, `iPad Mini`, `iPad Pro 11`, `Pixel 8`, `Galaxy S23`, `Desktop HD`, `Desktop 1080p`, `Laptop HiDPI` | **required** | Device preset name. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{name, width, height, deviceScaleFactor, mobile, touch, userAgent}`

```sh
tabctl device "iPhone 15"
tabctl emulate device "Pixel 8"
```

<a id="cmd-emulate-media"></a>

### `tabctl emulate media`

Emulate CSS media features: color scheme, print/screen, reduced motion (debugger).

```
tabctl emulate media [flags]
```

method `emulate.media` · runs in extension · tab-scoped · requires: debugger

E.g. check dark mode or print styles. Omitted fields are reset.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--color-scheme` | `light`, `dark`, `no-preference` |  | prefers-color-scheme. |
| `--media` | `screen`, `print` |  | CSS media type. |
| `--reduced-motion` | `reduce`, `no-preference` |  | prefers-reduced-motion. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{colorScheme?, media?, reducedMotion?}`

```sh
tabctl emulate media --color-scheme dark
tabctl emulate media --media print
```

<a id="cmd-emulate-geolocation"></a>

### `tabctl emulate geolocation`

Override the geolocation reported to the page (debugger).

```
tabctl emulate geolocation <latitude> <longitude> [flags]
```

method `emulate.geolocation` · runs in extension · tab-scoped · requires: debugger

Also allows the location permission for the tab's origin where possible (Chromium content setting). That grant is browser-wide, so it is revoked (the user's own setting applies again) on emulate.reset, when the debugger detaches, when the tab leaves agent control and on pause.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--latitude` | number | **required** | Latitude in degrees. |
| `--longitude` | number | **required** | Longitude in degrees. |
| `--accuracy` | number | `10` | Accuracy in meters (default 10). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{latitude, longitude, accuracy}`

```sh
tabctl emulate geolocation 48.8584 2.2945
```

<a id="cmd-emulate-timezone"></a>

### `tabctl emulate timezone`

Override the timezone of a tab (debugger).

```
tabctl emulate timezone <timezone-id> [flags]
```

method `emulate.timezone` · runs in extension · tab-scoped · requires: debugger

IANA timezone id; affects Date and Intl in the page.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--timezone-id` | string | **required** | IANA id, e.g. "America/New_York". |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{timezoneId}`

```sh
tabctl emulate timezone Asia/Tokyo
```

<a id="cmd-emulate-offline"></a>

### `tabctl emulate offline`

Simulate going offline (or back online) in a tab (debugger).

```
tabctl emulate offline [flags]
```

method `emulate.offline` · runs in extension · tab-scoped · requires: debugger

Network requests fail and navigator.onLine is false while offline.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--offline` | boolean | `true` | true = offline (default), false = online. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{offline}`

```sh
tabctl emulate offline
tabctl emulate offline --offline false
```

<a id="cmd-emulate-reset"></a>

### `tabctl emulate reset`

Clear all emulation overrides of a tab.

```
tabctl emulate reset [flags]
```

method `emulate.reset` · runs in extension · tab-scoped · requires: debugger

Resets viewport, user agent, media, geolocation, timezone and offline state.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{reset: true}`

```sh
tabctl emulate reset
```

<a id="dialog"></a>

## Dialogs

<a id="cmd-dialog-policy"></a>

### `tabctl dialog policy`

Choose how alert/confirm/prompt/beforeunload dialogs are handled in a tab.

```
tabctl dialog policy <action> [flags]
```

method `dialog.policy` · runs in extension · tab-scoped

accept or dismiss automatically (prompt gets promptText), or `none` (default) to leave them open: page commands then fail with E_DIALOG_OPEN until dialog.accept/dialog.dismiss closes the dialog. A dialog already open is handled right away by accept/dismiss. Seen dialogs are listed by dialog.list.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--action` | `accept`, `dismiss`, `none` | **required** | What to do with new dialogs. |
| `--prompt-text` | string |  | Text entered into prompt() dialogs when accepting. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{action, promptText?}`

```sh
tabctl dialog policy accept
tabctl dialog policy accept --prompt-text "yes"
```

<a id="cmd-dialog-list"></a>

### `tabctl dialog list`

List dialogs seen in a tab (type, message, how they were handled) and the open one.

```
tabctl dialog list [flags]
```

method `dialog.list` · runs in extension · aliases: `tabctl dialogs` · tab-scoped

Check it after an action when the page seems stuck. `pending` is the dialog that is open now (tracked while the debugger is attached), else null. Without the debugger only dialogs handled by a policy are seen.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--clear` | boolean | `false` | Empty the buffer after reading. |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{dialogs: [{type, message, defaultPrompt?, handled, ts}], pending: {type, message, defaultPrompt?, ts} | null}`

```sh
tabctl dialog list
```

<a id="cmd-dialog-accept"></a>

### `tabctl dialog accept`

Accept (OK) the JavaScript dialog that is open in the tab.

```
tabctl dialog accept [flags]
```

method `dialog.accept` · runs in extension · tab-scoped

Closes an alert/confirm/prompt/beforeunload dialog that no policy handled (commands on the page fail with E_DIALOG_OPEN while it is open). Needs the debugger and a dialog that opened while it was attached, which is the case after CDP actions (click, type, eval); otherwise set `dialog policy` before the action. Fails with E_BAD_REQUEST when no dialog is open.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--prompt-text` | string |  | Text entered into a prompt() dialog (default: the prompt's default value). |
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{handled: "accepted", type, message}`

```sh
tabctl dialog accept
tabctl dialog accept --prompt-text "Ada"
```

<a id="cmd-dialog-dismiss"></a>

### `tabctl dialog dismiss`

Dismiss (Cancel) the JavaScript dialog that is open in the tab.

```
tabctl dialog dismiss [flags]
```

method `dialog.dismiss` · runs in extension · tab-scoped

Like dialog.accept, but confirm() returns false and prompt() returns null. Fails with E_BAD_REQUEST when no dialog is open.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--tab` | integer |  | Tab id (from `tab list`). Defaults to the current tab of the agent group (the last tab acted on, or set with `tab select`). |

**Result:** `{handled: "dismissed", type, message}`

```sh
tabctl dialog dismiss
```

<a id="download"></a>

## Downloads

<a id="cmd-download-url"></a>

### `tabctl download url`

Download a URL with the browser (uses its cookies/session).

```
tabctl download url <url> [filename] [flags]
```

method `download.url` · runs in extension · aliases: `tabctl download` · requires: downloads

Saved under the browser download directory; filename is relative to it. Returns the download id; with wait, the global --timeout bounds the wait. For a download a click starts, use download.wait.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--url` | string | **required** | Absolute URL: http, https, data, or about:blank (extension pages, browser-internal pages, file: and javascript: URLs fail with E_PERMISSION). A bare host like `example.com` gets https:// prepended. |
| `--filename` | string |  | Relative path under the download directory. |
| `--wait` | boolean | `false` | Wait until the download completes or fails. |

**Result:** `{id, state, filename?, bytes?}`

```sh
tabctl download https://example.com/file.pdf
tabctl download https://x.test/a.zip a.zip --wait
```

<a id="cmd-download-list"></a>

### `tabctl download list`

List downloads started from controlled tabs or by download.url.

```
tabctl download list [flags]
```

method `download.list` · runs in extension · aliases: `tabctl downloads` · requires: downloads

Newest first, with state (in_progress, complete, interrupted), bytes and local filename. A download counts as started from a controlled tab when its referrer page or URL comes from one, and from no tab outside the agent groups (the user may have the same page open: such a download stays theirs).

| Flag | Type | Default | Description |
|---|---|---|---|
| `--limit` | integer | `50` | Return at most this many entries (default 50). |

**Result:** `{downloads: [{id, url, filename, state, bytesReceived, totalBytes, error?, startedAt}]}`

```sh
tabctl downloads
```

<a id="cmd-download-wait"></a>

### `tabctl download wait`

Wait for a download (e.g. one a click started) to finish; returns its local file.

```
tabctl download wait [id] [flags]
```

method `download.wait` · runs in extension · requires: downloads

Without id: the oldest download of the agent (started from a controlled tab or by download.url) that started at or after `since` (default: 10 s before the call, so a download your click just started is not missed) and that no earlier download.wait returned, else the next one to start. Waits until it completes or fails: check `state` (complete, interrupted) and `error`.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--id` | integer |  | Download id (from download.list or download.url). |
| `--since` | string |  | ISO timestamp: only downloads started at or after it (default: 10 s ago). |
| `--timeout-ms` | integer | `30000` | Max ms to wait for the download to start and finish (default 30000). |

**Result:** `{id, url, filename, state, bytesReceived, totalBytes, error?, startedAt}`

```sh
tabctl download wait
tabctl download wait 12 --timeout-ms 120000
```

<a id="batch"></a>

## Batch

<a id="cmd-batch"></a>

### `tabctl batch`

Run many commands in one round trip (sequentially, in the same browser).

```
tabctl batch [flags]
```

method `batch` · runs in daemon

Each step is {method, params}; method is a wire method (tab.navigate) or a tool name (tab_navigate). Steps run in order; with stopOnError (default) the batch stops at the first failure and reports it. Use it to cut latency for known sequences (goto, wait, map). The CLI accepts a JSON array on stdin or repeated -e "<command line>" steps.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--steps` | object[] | **required** | Commands to run in order. |
| `--stop-on-error` | boolean | `true` | Stop at the first failing step (default true); otherwise run all and report each. |
| `--exec` / `-e` | string (repeatable) | | A step as a tabctl command line without the leading "tabctl", e.g. -e "goto https://x". (CLI only) |

**Result:** `{results: [{method, ok, result? | error?}], completed, failed}`

```sh
tabctl batch -e "goto https://example.com" -e "wait text Example" -e "map"
tabctl batch < steps.json
```

<a id="schema"></a>

## Schema

<a id="cmd-schema"></a>

### `tabctl schema`

Show the JSON schema of every command (or one command).

```
tabctl schema [method] [flags]
```

method `schema` · runs in daemon

Machine-readable registry: method, summary, description, params schema, result, CLI usage and examples. Agents can use it to discover capabilities at runtime.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--method` | string |  | Only this method (e.g. el.click). |

**Result:** `{commands: CommandSpec[]} or one CommandSpec`

```sh
tabctl schema
tabctl schema el.click
```

<a id="tools"></a>

## Tool export

<a id="cmd-tools"></a>

### `tabctl tools`

Export tool definitions for an LLM framework (OpenAI, Anthropic, Gemini, MCP, JSON schema).

```
tabctl tools [methods...] [flags]
```

method `tools` · runs in daemon

Produces function/tool declarations for every agent-facing command. Tool names are the method with dots replaced by underscores (tab.open -> tab_open). Execute a tool call by running `tabctl <method> --params <json>` or via the client SDK.

| Flag | Type | Default | Description |
|---|---|---|---|
| `--format` | `openai`, `anthropic`, `gemini`, `mcp`, `json-schema` | `"json-schema"` | Target format. |
| `--methods` | string[] |  | Only these methods or namespace prefixes (e.g. "tab.", "el.click"). |

**Result:** `Array of tool definitions in the requested format.`

```sh
tabctl tools --format openai
tabctl tools --format anthropic tab. page. el.
```

## CLI-only commands

<a id="cmd-help"></a>

### `tabctl help`

Show help for tabctl, a namespace, or one command.

```
tabctl help [command...]
```

Help is generated from the command registry: summary, description, arguments, flags, result and examples. `tabctl <command> --help` is the same.

```sh
tabctl help
tabctl help tab
tabctl help tab open
```

<a id="cmd-daemon-start"></a>

### `tabctl daemon start`

Start the daemon (detached by default).

```
tabctl daemon start [--foreground] [--host <ip>] [--port <n>] [--log-level <level>] [--insecure-remote]
```

Usually unnecessary: every command auto-starts the daemon. Use --foreground for supervisors (systemd, docker). The daemon speaks unencrypted ws://, so for remote use keep it on 127.0.0.1 and tunnel (ssh -N -L 47321:127.0.0.1:47321 <server>) or put a TLS-terminating reverse proxy in front (wss://).

| Flag | Type | Description |
|---|---|---|
| `--foreground` | boolean | Run in the foreground and log to stderr. |
| `--host` | string | Bind address (default 127.0.0.1). 0.0.0.0/:: are reached through loopback; a non-loopback address needs --insecure-remote. |
| `--port` | string | Port (default 47321, env TABCTL_PORT; 0 = a free port, printed in the result). |
| `--log-level` | string | debug, info (default), warn, error or silent. |
| `--insecure-remote` | boolean | Allow a non-loopback --host although the traffic (client token, page data) is unencrypted. Prefer an SSH tunnel or a TLS-terminating reverse proxy (wss://). |

```sh
tabctl daemon start
tabctl daemon start --foreground --port 47400
tabctl daemon start --port 0
```

<a id="cmd-daemon-logs"></a>

### `tabctl daemon logs`

Print the daemon log file.

```
tabctl daemon logs [-f] [--lines <n>]
```

Reads ~/.config/tabctl/daemon.log (JSON lines; pretty-printed on a terminal).

| Flag | Type | Description |
|---|---|---|
| `--follow` / `-f` | boolean | Keep printing new lines. |
| `--lines` / `-n` | string | Number of trailing lines (default 100). |

```sh
tabctl daemon logs -f
tabctl daemon logs -n 20 --json
```

<a id="cmd-doctor"></a>

### `tabctl doctor`

Diagnose the setup: daemon, token, connected browsers, extension build, browser binaries.

```
tabctl doctor
```

Prints each check with a fix when it fails. Every connected browser gets one round trip, which shows a paused or unresponsive extension. Start here when something does not work. Exits 1 when a check fails.

```sh
tabctl doctor
tabctl doctor --json
```

<a id="cmd-config-get"></a>

### `tabctl config get`

Show CLI/daemon configuration (all keys or one).

```
tabctl config get [key]
```

Configuration lives in ~/.config/tabctl/config.json. Keys: host, port, logLevel, requireExtensionToken, insecureRemote, defaultInstance.

```sh
tabctl config get
tabctl config get port
```

<a id="cmd-config-set"></a>

### `tabctl config set`

Set a configuration key.

```
tabctl config set <key> <value>
```

Values are parsed as JSON when possible (numbers, booleans), otherwise stored as strings. host, port and logLevel take effect when the daemon restarts (`tabctl daemon stop`).

```sh
tabctl config set port 47400
tabctl config set logLevel debug
```

<a id="cmd-config-unset"></a>

### `tabctl config unset`

Remove a configuration key (back to its default).

```
tabctl config unset <key>
```

Deletes the key from ~/.config/tabctl/config.json.

```sh
tabctl config unset defaultInstance
```

<a id="cmd-completion"></a>

### `tabctl completion`

Print a shell completion script.

```
tabctl completion bash|zsh|fish
```

Generated from the command registry. Source it from your shell rc file.

```sh
tabctl completion bash >> ~/.bashrc
tabctl completion zsh > ~/.zfunc/_tabctl
tabctl completion fish > ~/.config/fish/completions/tabctl.fish
```

<a id="cmd-mcp"></a>

### `tabctl mcp`

Run an MCP (Model Context Protocol) server on stdio exposing every command as a tool.

```
tabctl mcp [--browser <sel>]
```

Point any MCP-capable agent (Claude Code, Cursor, etc.) at `tabctl mcp`. Tools are named like the methods with dots replaced by underscores (tab_open); screenshots come back as image content.

```sh
tabctl mcp
claude mcp add tabctl -- tabctl mcp
```

<a id="cmd-launch"></a>

### `tabctl launch`

Launch a browser with the tabctl extension loaded (works headless on servers).

```
tabctl launch [--browser chrome|chromium|edge|brave|vivaldi|opera|firefox] [--headless] [--profile <dir>] [--executable <path>] [--open <url>] [--label <name>] [--arg <browser-arg>]... [--detach false] [--timeout <ms>]
```

Starts Chrome for Testing/Chromium/Edge/Brave/Vivaldi (or Firefox via web-ext) with a dedicated persistent profile and the built extension, waits until the extension connects to the daemon and prints the browser pid and instance. The browser keeps running after tabctl exits unless --detach false is given. Branded Google Chrome 137+ ignores --load-extension: prefer Chrome for Testing or Chromium.

| Flag | Type | Description |
|---|---|---|
| `--browser` / `-b` | string | chrome (default: Chrome for Testing, else Chromium/Chrome), chromium, edge, brave, vivaldi, opera or firefox. |
| `--headless` | boolean | Run without a display (--headless=new). The default on Linux when $DISPLAY and $WAYLAND_DISPLAY are unset; --headless false there fails (start Xvfb and set DISPLAY instead). |
| `--profile` | string | User data dir (default ~/.config/tabctl/profiles/<browser>). |
| `--executable` | string | Browser binary path (env TABCTL_CHROME, or TABCTL_FIREFOX for --browser firefox). |
| `--open` | string | Open this URL in an agent group after launch. |
| `--label` | string | Instance label for --browser selection. |
| `--detach` | boolean | Leave the browser running when tabctl exits (default true; false stays attached until Ctrl-C). |
| `--arg` | string (repeatable) | Extra browser command-line argument, e.g. --arg=--window-size=1280,800. |

```sh
tabctl launch --headless
tabctl launch --browser chromium --profile ~/agent-profile --open https://example.com
```

<a id="cmd-extension-path"></a>

### `tabctl extension path`

Print the directory of the built extension (for "Load unpacked").

```
tabctl extension path [--target chrome|firefox]
```

Chromium browsers: chrome://extensions, Developer mode, Load unpacked. Firefox: about:debugging, Load Temporary Add-on (or `web-ext run`). Then paste ~/.config/tabctl/token into the extension options ("Pairing token"); `tabctl launch` does all of this by itself.

| Flag | Type | Description |
|---|---|---|
| `--target` | string | chrome (default, all Chromium browsers) or firefox. |
| `--firefox` | boolean | Same as --target firefox. |

```sh
tabctl extension path
tabctl extension path --target firefox
```

## Exit codes

Errors print `{"ok":false,"error":{code,message,hint?}}` in JSON mode, else `error: <message> [<code>]` and
`hint:` on stderr. The exit status follows the code. `batch` exits with the status of its first failed step.

| Code | Exit status | Meaning |
|---|---|---|
| success | 0 | |
| `E_INTERNAL` | 1 | Unexpected failure (a bug, or a browser error tabctl cannot classify). |
| `E_BAD_REQUEST` | 2 | The request is malformed or not allowed in this state. |
| `E_UNKNOWN_METHOD` | 2 | No such command (the hint suggests the closest one). |
| `E_INVALID_PARAMS` | 2 | Missing, unknown or mistyped parameters or flags. |
| `E_UNAUTHORIZED` | 3 | Missing or wrong token. |
| `E_NO_BROWSER` | 4 | No browser instance is connected, or none matches `--browser`. |
| `E_AMBIGUOUS_BROWSER` | 4 | Several instances match; pick one with `--browser` (`data.candidates`). |
| `E_BROWSER_DISCONNECTED` | 4 | The instance went away while the request was pending. |
| `E_NO_GROUP` | 5 | There is no agent tab group (and auto-create is off). |
| `E_TAB_NOT_CONTROLLED` | 5 | The tab is not inside an agent tab group. |
| `E_TAB_NOT_FOUND` | 5 | No tab with that id. |
| `E_REF_NOT_FOUND` | 6 | The ref is from an earlier page; run `tabctl map` again. |
| `E_ELEMENT_NOT_FOUND` | 6 | Nothing matched the locator within the auto-wait. |
| `E_ELEMENT_NOT_INTERACTABLE` | 6 | The element is hidden, disabled, moving, covered or not editable. |
| `E_TIMEOUT` | 7 | The deadline passed. |
| `E_NAVIGATION` | 8 | The navigation failed (DNS, refused connection, certificate, ...). |
| `E_SCRIPT_ERROR` | 9 | Page JavaScript threw (`data.stack`). |
| `E_UNSUPPORTED` | 10 | This browser or its settings lack a capability the command needs. |
| `E_PERMISSION` | 11 | Agent control is paused, the URL is privileged, or another debugger is attached. |
| `E_DAEMON_UNAVAILABLE` | 12 | The client cannot reach the daemon. |
| `E_DIALOG_OPEN` | 13 | A JavaScript dialog blocks the page; `tabctl dialog accept\|dismiss`. |
