# tabctl — design spec (source of truth for implementers)

> Control real browsers (Chrome, Chromium, Edge, Brave, Vivaldi, Opera, Firefox) from a CLI,
> so that **any AI agent, from any model or provider**, can drive a browser by running shell commands.
> The extension may only touch tabs inside the **agent tab group(s)** it controls.

Status: this file is the binding contract between packages. When implementation forces a change,
update this file in the same commit.

---

## 1. Architecture

```
 ┌──────────┐   ws://127.0.0.1:47321/client  ┌──────────────┐  ws://127.0.0.1:47321/ext ┌──────────────────────┐
 │ tabctl   │ ─────────── JSON frames ─────▶ │  tabctld      │ ◀──────── JSON frames ─── │ extension instance A │ (Chrome profile "work")
 │ (CLI)    │                                │  (daemon /    │ ◀──────────────────────── │ extension instance B │ (Firefox)
 └──────────┘                                │   broker)     │ ◀──────────────────────── │ extension instance C │ (Vivaldi)
 ┌──────────┐                                └──────────────┘                            └──────────────────────┘
 │ tabctl   │ ── same client SDK ──▶  (MCP stdio server for MCP-capable agents)
 │ mcp      │
 └──────────┘
```

* Browser extensions cannot listen on sockets, so the **daemon** is the rendezvous point. Every
  extension instance dials *out* to the daemon over WebSocket and keeps the connection alive
  (reconnect with exponential back-off, 20 s app-level ping — this also keeps the MV3 service worker alive).
  For a loopback daemon URL the back-off is capped at 2 s (`LOOPBACK_RETRY_MAX_MS`) and every retry makes
  a cheap extension API call (`runtime.getPlatformInfo`), which keeps the service worker alive through a
  daemon outage, so a restarted daemon sees its local browsers within seconds (Chromium adds its own 1–5 s
  throttle to repeatedly failing WebSocket connects; remote daemons: 30 s cap,
  plus the 30 s watchdog alarm).
* The CLI is a thin, fast client. If the daemon is not running, the CLI **auto-spawns it detached**
  (unless `--no-autostart`) and waits for it to be ready (≤ 3 s).
* The daemon routes each request to exactly one **browser instance** (one extension install in one
  browser profile). Selection: `--browser <instanceId|label|browserName>`; if exactly one instance is
  connected it is the default; a default can be pinned with `tabctl browser use <sel>`.
* Some commands are served by the daemon itself (`daemon.*`, `browser.list`, `browser.use`,
  `script.*` library, `batch`, `tools`, `schema`).

### Packages (pnpm monorepo, TypeScript, ESM, Node ≥ 20)

| package | path | purpose |
|---|---|---|
| `@tabctl/di` | packages/di | Tiny typed DI container (tokens, singleton/transient/scoped lifetimes, factories, disposal, child scopes). Zero deps. |
| `@tabctl/protocol` | packages/protocol | Wire frame types, error codes, **command registry** (single source of truth for every command: name, summary, params JSON-schema, result shape, where it executes, CLI mapping), tiny dependency-free validator. Used by all other packages incl. the extension. |
| `@tabctl/client` | packages/client | Node SDK: `TabctlClient` (connect, call, batch, subscribe events), discovery of daemon (config/env), autostart. |
| `@tabctl/daemon` | packages/daemon | `tabctld` broker: WS server (`ws` lib), instance registry, routing, request timeouts, event fan-out, auth, script library, logging to file, pid/lock file. |
| `@tabctl/cli` | packages/cli | `tabctl` binary. Sub-commands are **generated from the registry**. Bundled with esbuild into one file for fast cold start. Includes `tabctl mcp` (MCP stdio server) and `tabctl tools` (tool-definition export). |
| `@tabctl/extension` | packages/extension | MV3 WebExtension. Builds `dist/chrome` and `dist/firefox` (manifest differences only). Popup + options page. |
| e2e tests | tests/e2e | Launch Chrome-for-Testing headless (`--headless=new`) with the built extension, a real daemon, a fixture HTTP server, and drive everything through the real CLI binary. |

Workspace packages export their TypeScript sources under the custom export condition
`@tabctl/source` (used by vitest and esbuild: `conditions: ['@tabctl/source']`), and `dist/` for Node.
`tsc -b` at the root typechecks every package and its `test/` project (TypeScript 7).
`@tabctl/protocol/version` exports only `TABCTL_VERSION` (the CLI's `--version` fast path).

Tooling: pnpm workspaces, TypeScript project references (`tsc -b`), esbuild for bundling (CLI, daemon,
extension), vitest for tests, biome for lint+format. No decorators / reflect-metadata.

### Dependency injection

`@tabctl/di` API (must be exactly this shape):

```ts
const LOGGER = token<Logger>('Logger');
const c = new Container();
c.register(LOGGER, { useFactory: (c) => new ConsoleLogger(), lifetime: 'singleton' });
c.register(CONFIG, { useValue: cfg });
c.register(ROUTER, { useClass: Router, deps: [REGISTRY, LOGGER], lifetime: 'singleton' });
const scope = c.createScope();      // 'scoped' lifetimes live per scope (e.g. per connection/request)
c.resolve(ROUTER); c.tryResolve(X); await c.dispose(); // calls dispose()/[Symbol.asyncDispose] in reverse creation order
```
Circular dependencies are detected and reported with the resolution path. Defaults and extra rules
(implemented in `packages/di`): lifetime defaults to `singleton`; registering a token twice in the same
container throws (use `c.override(token, provider)` in tests); a singleton depending (even transitively
via transients) on a `scoped` service throws a *captive dependency* error; `useValue` instances are owned
by the caller and only disposed with `{ useValue, dispose: true | fn }`; factories/classes accept
`dispose: false | (instance) => …`; scopes can `register` local providers; `await using` is supported. Every service in daemon,
CLI and extension is composed in a single `composition root` file (`src/container.ts`) per package
(extension: `src/background/container.ts`, since popup/options pages are separate bundles without DI).
Services depend on **interfaces + tokens**, never on concrete classes (testability: tests swap fakes).

---

## 2. Wire protocol (v1)

All frames are UTF-8 JSON text frames. `v` = protocol version `1`.

```ts
// client → daemon, daemon → extension
type Request  = { t: 'req',  id: string, method: string, params?: object, target?: string /* instance selector, client→daemon only */, timeoutMs?: number };
// response to a Request
type Response = { t: 'res',  id: string, ok: true, result: unknown } | { t: 'res', id: string, ok: false, error: WireError };
// extension → daemon → subscribed clients
type Event    = { t: 'evt',  event: string, instanceId?: string, data: unknown };
// handshake: first frame of a client; an extension answers the daemon's challenge with it
type Hello    = { t: 'hello', v: 1, role: 'client' | 'extension', token?: string /* clients only */, nonce?: string, proof?: string /* extensions */, instance?: InstanceInfo, client?: { name: string, version: string } };
type Welcome  = { t: 'welcome', v: 1, daemonVersion: string, instanceId?: string, proof?: string /* extensions */ };
type Challenge = { t: 'challenge', v: 1, nonce: string }; // daemon → extension, first frame on /ext
type Ping/Pong = { t: 'ping' | 'pong', ts: number };
type WireError = { code: ErrorCode, message: string, hint?: string /* short actionable fix */, data?: unknown };
type InstanceInfo = { instanceId: string, label: string, browser: { name: string, version: string, engine: 'chromium'|'gecko' }, profile?: string, extensionVersion: string, capabilities: string[] /* e.g. 'debugger','tabGroups','scripting','downloads','cookies' */ };
```

Error codes (string enums, CLI exit code in brackets):
`E_BAD_REQUEST`[2] `E_UNKNOWN_METHOD`[2] `E_INVALID_PARAMS`[2] `E_UNAUTHORIZED`[3] `E_NO_BROWSER`[4]
`E_AMBIGUOUS_BROWSER`[4] `E_BROWSER_DISCONNECTED`[4] `E_NO_GROUP`[5] `E_TAB_NOT_CONTROLLED`[5]
`E_TAB_NOT_FOUND`[5] `E_REF_NOT_FOUND`[6] `E_ELEMENT_NOT_FOUND`[6] `E_ELEMENT_NOT_INTERACTABLE`[6]
`E_TIMEOUT`[7] `E_NAVIGATION`[8] `E_SCRIPT_ERROR`[9] `E_UNSUPPORTED`[10] `E_PERMISSION`[11]
`E_INTERNAL`[1] `E_DAEMON_UNAVAILABLE`[12] `E_DIALOG_OPEN`[13] (a JavaScript dialog blocks the page). Success = exit 0.

Transport details: daemon listens on `127.0.0.1:47321` by default (`--host`, `--port`, env
`TABCTL_PORT`). Paths: `/client` for clients, `/ext` for extensions. Max frame 64 MiB.
Requests have default timeout 30 s (`timeoutMs` override; `--timeout` in CLI). Daemon guarantees
exactly one response per request (timeout → `E_TIMEOUT`; instance disconnect → `E_BROWSER_DISCONNECTED`).

### Connection lifecycle and routing (implemented in `packages/daemon`)

* **Handshake.** On `/ext` the daemon first sends a `challenge` (§3). The first frame from the peer must be
  `hello` within 5 s, with a `role` matching the path. On
  failure the daemon sends `{t:'res', id:'hello', ok:false, error}` and closes with code `4400`
  (bad request / protocol version), `4401` (unauthorized) or `4408` (no hello in time). An extension
  whose `instanceId` is already connected replaces the old connection, which is closed with `4409`
  (its pending requests fail with `E_BROWSER_DISCONNECTED`). Daemon shutdown closes with `1001`.
  `hello.instance` is validated: `instanceId` and `browser{name, engine}` are required, `label`
  defaults to the browser name, `capabilities` to `[]`.
* **Upgrade rejections** (unknown path → HTTP 404, refused `Origin` → HTTP 403) carry a JSON body
  `{ok:false, error}`. `GET /` answers `{name:'tabctld', version}` (identity probe, no secrets).
* **Requests.** The daemon validates `params` against the registry (no coercion) and forwards the
  validated params *with defaults applied* under a fresh daemon-side id (base-36 counter), plus
  `timeoutMs` = the request budget. Unknown methods → `E_UNKNOWN_METHOD` with a "did you mean"
  hint (tool names like `tab_open` are recognised). Commands whose registry entry has `requires` fail
  with `E_UNSUPPORTED` before forwarding when the instance lacks the capability.
* **Reconnect grace.** For `RECONNECT_GRACE_MS` (8 s, option `reconnectGraceMs`, 0 = off) after the
  daemon starts, a request (or batch/script step) whose browser selection fails with `E_NO_BROWSER` waits
  for an instance to connect instead of failing: it is routed when a matching instance registers (behind
  its `welcome`), and answered with the selection error when the grace or its own budget ends. A freshly
  autostarted daemon thus serves the first command once the extensions have redialled.
* **Timeouts.** An explicit `timeoutMs` wins. Otherwise the budget is
  `max(default 30 s, params.timeoutMs|params.ms + 1 s)` so a command's own wait fails with its own error;
  for `batch` the second term is the sum of that over its steps (with their defaults applied, e.g. the 5 s
  auto-wait of `el.click`). Daemon-executed commands are aborted (`ctx.signal`) at the deadline and get
  250 ms to answer with what they have before a bare `E_TIMEOUT` is sent.
* **Responses.** Extensions should encode responses with `t` then `id` first (`encodeFrame(okResponse(…))`
  does): responses ≥ 16 KiB starting with `{"t":"res","id":"` are forwarded to the client without being
  parsed (only the id is rewritten). Late or duplicate answers are dropped.
* **Selection** (`--browser`, `browser.use`): exact instanceId, then label, then browser name, then
  profile, then an instanceId prefix of ≥ 4 chars (all case-insensitive); the first tier with matches
  wins; several matches → `E_AMBIGUOUS_BROWSER` with `data.candidates`; none → `E_NO_BROWSER` whose hint
  lists the connected instances (when there are any). `browser.use` persists the
  selector string as `defaultInstance` in `config.json`; a pinned default that is not connected fails
  with `E_NO_BROWSER` (no silent fallback).
* **Events.** `events.subscribe` answers `{subscribed, instanceId?}` and stays active for the lifetime
  of the connection (subscriptions accumulate; a `target` limits it to one instance). Events are
  serialized once per fan-out; subscribers with > 8 MiB unsent data miss events.
* **Batch.** Steps run sequentially through the same validation/routing, all against the batch's
  `target`, sharing the batch's time budget. A step's `method` may be a tool name (`tab_navigate`; MCP and
  tool-export users only see those); results report the wire method. A step's `params` may also be a
  JSON-encoded object string (the Gemini tool export declares it so, since Gemini cannot declare a
  free-form object); a string that is not a JSON object fails that step with `E_INVALID_PARAMS`. `batch`, `events.subscribe` and `daemon.stop` are not
  allowed as steps (`E_BAD_REQUEST`). Result: `completed` = steps executed, `failed` = failed steps. A
  batch that runs out of time still answers with this result: the step that was running (or could not
  start) fails with `E_TIMEOUT` and no further step runs, whatever `stopOnError` says.
* **Keepalive.** The daemon sends WebSocket pings every 20 s (`pingIntervalMs`) and terminates
  connections with no traffic or pong for a whole interval. It answers app-level `ping` with `pong`.
* **Files** (config dir: `$TABCTL_CONFIG_DIR` > `$XDG_CONFIG_HOME/tabctl` > `~/.config/tabctl`, mode 0700):
  `token` (0600), `config.json` (`host`, `port`, `logLevel`, `requireExtensionToken`, `insecureRemote`,
  `defaultInstance`),
  `daemon.pid` (JSON `{pid, startTime?, host, port, version, startedAt}`; the lock: one daemon per config
  dir, stale files are taken over. A pid alone is not proof: the owner counts as running only if it is a
  process of this user (EPERM = someone else's), with the recorded `startTime` (Linux `/proc/<pid>/stat`)
  where both are known, else a command line naming `tabctld` where readable — so a pid reused after a
  crash/reboot/container restart, or this very process, does not block the daemon or autostart.
  Discovery applies the same check, and `daemon stop` deletes a stale file when no daemon answers;
  the refusal hint names the pid file), `daemon.log` (JSON lines `{ts, level, msg, …}`, rotated to `.1` at
  10 MiB on start), `scripts/<name>.js` (first line `// @description …` holds the description).
* **Binary.** `tabctld [--host] [--port] [--config-dir] [--log-level debug|info|warn|error|silent]
  [--foreground] [--require-extension-token] [--insecure-remote]` (a bracketed IPv6 `--host [::1]` is
  accepted); bundled to `packages/daemon/dist/tabctld.js`, exported
  as `@tabctl/daemon/bin`. Programmatic: `createDaemon(options)` from `@tabctl/daemon`. SIGINT/SIGTERM
  stop it gracefully (pending requests fail with `E_BROWSER_DISCONNECTED`, pid file removed).
* **Client discovery** (`@tabctl/client`): URL = option > `TABCTL_URL` > `TABCTL_HOST`/`TABCTL_PORT` >
  `daemon.pid` of a live daemon > `config.json` host/port > `127.0.0.1:47321`; token = option >
  `TABCTL_TOKEN` > token file. A wildcard address (`0.0.0.0`, `::`) is dialed through loopback
  (`127.0.0.1`, `::1`), IPv6 literals are bracketed in URLs, and the endpoint's `host` is the bare address.
  `connectOrStart()` spawns `process.execPath <tabctld> --host --port --config-dir` detached (loopback and
  wildcard addresses only) and polls until ready (≤ 3 s); `ensureDaemon({explicitStart})` (used by
  `tabctl daemon start`) spawns any requested host. With port `0` the starter reads the bound port from
  the `daemon.pid` written by the process it spawned.

## 3. Security

* Daemon binds loopback by default. It speaks plain `ws://`: on another interface the client token in
  `hello` and every page byte would cross the network in clear text, so a non-loopback `--host` (incl.
  `0.0.0.0`/`::`) is refused (`E_INVALID_PARAMS`, `remoteBindError()` in `@tabctl/protocol`) unless
  `--insecure-remote` (config `insecureRemote: true`) is given; the daemon then logs and prints a warning
  on every start. Supported remote paths keep the daemon on loopback: an SSH tunnel
  (`ssh -N -L 47321:127.0.0.1:47321 <server>`) or a TLS-terminating reverse proxy, which clients
  (`--daemon-url wss://…`) and extensions (options page) reach over `wss://`. Token file `~/.config/tabctl/token` (0600, 32 random bytes hex,
  generated on first start). **Clients must present the token** in `hello`. Clients whose HTTP `Origin`
  header is a web origin (http/https) are rejected outright (prevents drive-by websites).
* Extensions: accepted when `Origin` is `chrome-extension://…` or `moz-extension://…` (any local process can
  send that header, so it proves nothing) **and** they pass a mutual challenge-response on the pairing
  token (the daemon's token; options page "Pairing token", written into `bootstrap.json` by `tabctl launch`).
  The token never crosses the wire: on connect the daemon sends `challenge {nonce: sn}`; the extension
  answers `hello {nonce: cn, proof: HMAC-SHA256(token, "tabctl-extension|sn|cn")}` (hex; 32-byte hex
  nonces, `extensionProofInput`); the daemon checks it in constant time (wrong proof → `4401`) and its
  `welcome` carries `proof: HMAC-SHA256(token, "tabctl-daemon|cn|sn")` (`daemonProofInput`). The extension
  serves no request before that proof checked out (requests right behind the welcome wait for the check)
  and closes (`4401`) on a daemon that skipped the challenge or cannot prove it knows the token, so a
  process squatting the daemon port while tabctld is down gets neither the token nor a browser. Pairing is
  required by default (`requireExtensionToken`, forced on for non-loopback binds); a loopback daemon may set
  it to `false`, then extensions without a token connect unverified (`daemonVerified: false` in their
  status) — a wrong proof is refused regardless. An extension `hello` carrying the raw `token` is refused.
* Extension only operates on tabs inside **controlled groups** (see §4). Commands targeting other
  tabs fail with `E_TAB_NOT_CONTROLLED`. `tab.open` always opens inside a controlled group.
* Extension pages are privileged (CDP can attach to the extension's own pages, whose code has the full
  `chrome.*` API), so they are never agent territory: `tab.open`, `tab.navigate`, `group.create` and
  `download.url` only accept `http(s):`, `data:`, `blob:` of a web origin and `about:blank` (anything else,
  e.g. `chrome-extension:`, `chrome:`, `about:config`, `file:`, `javascript:`, fails with `E_PERMISSION`);
  the tab guard refuses (`E_PERMISSION`) a controlled tab whose URL or pending URL is an extension page,
  the debugger never attaches to one and detaches when a tab goes there, and the popup/options message
  bridge ignores extension pages loaded in agent tabs (`tabs/url-policy.ts`).
* The extension popup shows connection state and offers a kill switch ("Pause agent control"). While
  paused the extension stays connected but rejects every command with `E_PERMISSION`. Pausing also stops
  commands already running (their response is `E_PERMISSION` at once, `HandlerContext.signal` aborts, and
  their next page step is refused) and tears down every effect the agent left behind (`PauseTeardown`):
  `js.inject` scripts, dialog policies (dialogs are the user's again), console/network capture, request
  blocking, emulation overrides and geolocation grants, and every debugger session. Resuming restores none
  of them.

## 4. Controlled tab groups

* A *controlled group* is a native tab group (`chrome.tabGroups`) the extension owns. Ownership is
  persisted in `chrome.storage.local` (`{groupId → {title,color,windowId,createdAt}}`) and recovered after
  browser restart by matching group title prefix (default title: `🤖 Agent`, configurable).
* `GroupProvider` interface with two implementations, chosen at startup by capability detection:
  * `NativeGroupProvider` — Chromium browsers and Firefox ≥ 138 (`tabGroups` API).
  * `VirtualGroupProvider` — fallback: extension-tracked set of tab ids (member tabs get an "AI"
    toolbar badge), persisted in `storage.local` with a browser-session marker in `storage.session`.
    Membership lasts one browser session: after a browser restart tab ids are reused by unrelated tabs,
    so stored groups are dropped (only the group id counter survives); a service-worker restart keeps
    them. Group ids are small integers (1, 2, …); tabs opened from a member tab (links, `window.open`)
    join its group.
* Recovery detail: each persisted record whose group id vanished re-adopts one live group, first by equal
  title, then by the configured title prefix; released groups are dropped from the records and are never
  re-adopted. Browsers cannot keep pinned tabs inside tab groups, so `tab.pin` (pinned=true) fails with
  `E_UNSUPPORTED` for native groups (it would silently drop the tab out of agent control).
* Popup actions: *Create agent group* (from current tab or new tab), *Add current tab to agent group*,
  *Remove current tab*, *Release group*, *Pause/Resume*, shows instance label + connection status.
* Options page: daemon URL (default `ws://127.0.0.1:47321/ext`), pairing token, instance label,
  default group title/color, debugger usage (`auto|always|never`), auto-create group when agent opens a
  tab and none exists (default **on**), allow JavaScript evaluation (default **on**; off: the registry
  commands marked `evaluatesCode` — `js.eval`, `js.run`, `js.inject`, `wait.function`, and so
  `script.exec` — fail with `E_PERMISSION`; the popup says so).
* **Named groups** (`--group <name>`, env `TABCTL_GROUP`; request frame field `group`, 1–40 characters):
  the request works only in the controlled group titled `<default group title> · <name>` (e.g.
  `🤖 Agent · shop`), so several agents in one browser keep their own group and current tab. `tab.open`
  creates the group when it does not exist (subject to auto-create), `group.create` without a title
  creates it (`E_INVALID_PARAMS` if it exists); other commands fail with `E_NO_GROUP` until it exists.
  `tab.list` lists only its tabs; an explicit `tab` from another group fails with `E_TAB_NOT_CONTROLLED`.
  The daemon passes `group` on to the extension and to every call a daemon command makes (batch steps,
  `script.exec`). Without a name, commands use the most recently used group as before.
* "Current tab": each controlled group tracks the last tab the agent acted on (or the active tab of
  that group). Commands without `--tab` use it. `tab.select` changes it explicitly. When the current
  tab leaves the group (closed, moved, released) the previously current tab of that group takes over
  (groups remember a short stack of recently current tabs).
* **Bootstrap file.** If the extension package contains `bootstrap.json` (`{daemonUrl?, token?, label?}`,
  all strings), the background reads it at startup (`fetch(runtime.getURL('bootstrap.json'))`, missing file =
  no-op) and applies the present keys over the stored settings (persisting them). `tabctl launch` writes it
  into a per-profile copy of the extension (`<profile>/tabctl-extension-<target>/`) with the pairing token
  (whenever the token file exists), plus `daemonUrl` when it is not `ws://127.0.0.1:47321/ext` and
  `label` when `--label` is given; the build in `packages/extension/dist` is never modified. `daemonUrl` is
  the URL the CLI reached the daemon through with `/client` swapped for `/ext` (`extensionUrlFor()`), so a
  browser launched on a desktop dials a remote daemon through the same SSH tunnel or `wss://` proxy; the
  daemon's own address is the fallback.

## 5. Execution drivers (inside the extension)

`Driver` interface — two implementations chosen per call:
* `CdpDriver` (via `chrome.debugger`, Chromium only): trusted input events (`Input.dispatch*`),
  full-page/element screenshots (`Page.captureScreenshot` with clip/captureBeyondViewport), PDF
  (`Page.printToPDF`), `Runtime.evaluate` (works under strict page CSP), emulation, network & console
  capture, file upload (`DOM.setFileInputFiles`), dialog handling. Attaches lazily per tab, detaches
  after 30 s idle or when the tab leaves the group. A new attach waits for a detach of the tab still in
  flight. Chromium reports every double attach as "Another debugger is already attached", also one by
  this extension (attachments outlive a service-worker restart): the session probes the attachment and
  adopts it when commands reach it (a foreign one, e.g. DevTools, fails them with "not attached" →
  `E_PERMISSION`). A command that finds its session detached without an `onDetach` event reports the
  detach (`reason: 'not_attached'`, so features drop their CDP state and re-enable domains) before it
  re-attaches once and retries.
  Chromium refuses the debugger on a page that contains a frame of another extension (a password
  manager's inline menu, a wallet; "Cannot access a chrome-extension:// URL of different extension"),
  and drops it when such a frame appears. The tab is then marked blocked for 60 s or until it loads a new
  document: the refused primitive runs on the `ScriptingDriver` instead (it never reached the page, so
  it runs once), `select(..., tabId)` picks Scripting for that tab, and `required` commands fail with
  `E_PERMISSION` naming the cause.
* `ScriptingDriver` (via `chrome.scripting` / `browser.scripting`): works everywhere (Firefox).
  Synthetic events, `captureVisibleTab` screenshots (activates tab first), DOM-based everything else.
  `captureVisibleTab` captures whatever its window shows, so the agent tab must be under agent control and
  the window's active tab right before and right after the capture; otherwise the image is discarded
  (`E_TIMEOUT` "lost focus", retryable; `E_TAB_NOT_CONTROLLED`/`E_TAB_NOT_FOUND` when it left or closed).
* Selection: option `debugger: auto` → CDP when the capability exists and the command benefits, else
  Scripting. Each command result includes `driver: 'cdp' | 'scripting'` when relevant.
  `DriverSelector.select('required' | 'preferred' | 'none')`; `always` prefers CDP for everything,
  `never` disables it (commands whose registry entry `requires: ['debugger']` then fail with `E_UNSUPPORTED`).
  `el.upload` needs no debugger: the daemon reads the files (absolute paths, up to 32 MiB together;
  missing files fail with `E_INVALID_PARAMS`) and adds their contents to the request frame (`files`,
  daemon → extension only). With CDP the paths go to `DOM.setFileInputFiles`; without it the page agent
  sets them through a `DataTransfer` and fires `input` and `change`.
* Hidden tabs: agent tabs are usually background tabs, which Chromium hides (no compositor frames, so
  rAF-aligned input such as `mouseMoved` and `Page.captureScreenshot` can wait forever). Every debugger
  attach therefore enables `Emulation.setFocusEmulationEnabled` (the page sees itself visible and focused
  while the debugger is attached), and CDP screenshots run inside a tiny `Page.startScreencast` that keeps
  the tab rendering. A debugger session is never detached for idleness while a command is in flight.
* Load states: `domcontentloaded`/`load` come from `webNavigation` (fallback `tabs.onUpdated`);
  `networkidle` = load, then no resource-timing entry for 500 ms: an in-page tracker (`PerformanceObserver`
  plus the resource-timing buffer, installed once per document) only records when the last resource
  finished; the service worker polls it and owns the deadline (page timers are throttled in background tabs).
  An aborted top-frame load (`net::ERR_ABORTED`, Gecko's NS_BINDING_ABORTED "Error code 2152398850", which
  Firefox also reports when it restarts a navigation in another process) is not an error: the wait goes on
  until a document loads; so is Gecko's NS_ERROR_ABORT ("Error code 2147500036", a redirect or script
  that replaced the navigation). Other Gecko codes are named in the `E_NAVIGATION` message
  (`NS_ERROR_UNKNOWN_HOST (DNS lookup failed), Error code 2152398878`). A `load`/`networkidle` wait that
  times out after the new document's DOMContentLoaded does not fail navigation commands (`tab.open`,
  `tab.navigate/back/forward/reload`): they return with a `warning` (heavy apps often never fire `load`).
  `tab.back`/`tab.forward` are no-ops without an entry; Firefox's
  `goBack`/`goForward` then resolve silently, so a traversal that has not started 1.5 s after the call
  counts as none (also with `--wait none`, which then waits for the start only).
  `tab.navigate/back/forward/reload` return `{tabId, url, title, status, navigated, httpStatus?}`:
  `navigated: false` for such a no-op; `httpStatus` is the last top-frame `main_frame` response status
  (`webRequest.onHeadersReceived`, so a redirect's final one) seen while the waiter was armed — absent
  for history/bfcache restores, non-network documents and `--wait none`.
* Extension handler modules: see `packages/extension/src/background/dispatch/handler.ts` (one class per
  command family, registered in the composition root; the dispatcher validates params, checks
  `requires`, the pause switch and resolves the guarded tab before a handler runs).
* Agent control is re-checked at every page-level step, not only at dispatch (`tabs/access.ts`): each CDP
  command or hold (`CdpSessions.send/hold`, also before and after attaching), each `scripting.executeScript`
  and each page-agent call fails with `E_TAB_NOT_CONTROLLED` once the tab left its group (and `E_PERMISSION`
  while paused), so multi-step commands (typing with a delay, polling waits, auto-wait then click) stop at
  their next step. Cleanup of the agent's own effects never attaches (`sendIfAttached`) or runs as an
  explicit `cleanup` script.

## 6. Element addressing (the "mapper")

`page.map` (CLI: `tabctl map`) runs the page agent (§6.1), which walks the DOM (incl. shadow roots
and same-origin iframes), collects **visible, interactive or meaningful** elements (links, buttons,
inputs, selects, textareas, [role], [onclick], contenteditable, headings, images with alt, labels), and
assigns stable refs stored in the page's isolated world (`WeakRef` map). A ref is `e<n>` followed by a
3-char tag of the document that issued it (a letter, then two letters/digits: `e1k3f, e2k3f…`), so the
numbering restarting on a new page can never make a ref copied from an earlier page name a new element. Output is a compact,
token-efficient outline intended for LLMs:

```
# Example Domain — https://example.com/  (viewport 1280x720, scroll 0/1200)
[e1k3f] heading "Example Domain" level=1
[e2k3f] link "More information..." -> https://www.iana.org/domains/example
[e3k3f] textbox "Email" value="" required
[e4k3f] button "Sign in" disabled
```
Options: `--all` (include non-interactive text blocks), `--within <ref|selector>`, `--viewport-only`,
`--max <n>`, `--format text|json`. JSON form gives role, name, tag, rect, attributes, state.

Every element-targeting command accepts a **locator**: `e12k3f` (a ref from `map`, `find`, …), `css=<selector>` or
any string starting with `#`, `.`, `[` (treated as CSS), `text=<visible text>`, `role=button[name="Save"]`,
`xpath=<expr>` (or any string starting with `//` / `(//`); `ref=e12k3f` is accepted too (a bare `e12` parses as
a ref and fails as not found, see below); anything else is
treated as CSS. `text=foo` is a case-insensitive substring, `text="foo"` exact; in `role=…[name="x"]`
the name is a case-insensitive substring unless suffixed `s` (`[name="x"s]`); other attributes
(`[level=2]`, `[checked=false]`, `[disabled]`) are typed. Parser: `parseLocator()` in `@tabctl/protocol`
(throws `E_INVALID_PARAMS`). Refs invalidate on navigation (`E_REF_NOT_FOUND` with hint "run tabctl map again"):
every element-addressing result of a new document (`map`, `find`, `links`, `forms`, element actions) carries
that document's tag, and a ref with another tag (or none) never resolves, even when the new page has
assigned the same number.
Interactions auto-wait (default 5 s) for the element to be attached, visible, enabled and stable, and
scroll it into view.

### 6.1 Page agent and extension implementation notes (`packages/extension`)

* **Page agent.** All DOM work runs in one bundle, `page-agent.js` (`src/page/`), injected once per
  document into the extension's **isolated world** of the top frame (guarded by `AGENT_VERSION`) and
  called by name with `scripting.executeScript` (`src/background/page/agent.ts`; contract in
  `src/page/protocol.ts`). It holds the refs (stable per document: an element keeps its ref across
  maps; `page.map` results carry the store's `generation`, the document tag every ref ends with;
  `AGENT_VERSION` 2 introduced tagged refs, 3 the `focused` op and scroll targets; an older agent in a
  page is replaced). Same-origin iframes and open shadow roots
  are walked from the top frame; closed shadow roots are reached through the extension API on custom
  elements only. Cross-origin iframes are listed as `iframe "title" -> src` but not entered.
* **Mapper output.** Roles are explicit `role` or implicit HTML-AAM roles; generic elements with
  `cursor: pointer` (outermost one) are listed as `clickable`, `--all` text blocks as `text` (or their
  implicit role, e.g. `paragraph`). Checkables always show `checked`/`unchecked`/`mixed`; password
  values are masked (`••••`); `type=` is shown for non-text inputs. A hidden checkbox whose `<label>`
  is visible is listed through its `label`.
* **Locator semantics.** `text=` matches the *smallest* elements whose text matches (no matching
  descendant). When several elements match, actions use the first visible one; `count` reports how many
  matched (in `el.info` and in every element action's result, which then also carries a `warning` naming
  the count and suggesting a ref from `map`). `role=…[include-hidden]` also matches hidden elements.
* **Auto-wait.** The service worker polls an in-page probe (page timers are throttled in background
  tabs): visible → enabled (→ editable for fill/clear) → stable (same rect in two consecutive probes)
  → receives the click (hit test at the center of the visible part; the covering element is named in
  `E_ELEMENT_NOT_INTERACTABLE`, whose hint suggests `--force`: every command whose auto-wait hit-tests —
  `el.click`, `el.dblclick`, `el.hover`, `el.check`, `el.uncheck`, the `el.drag` source — takes `force`).
  Never found → `E_ELEMENT_NOT_FOUND`. `el.check/uncheck` act on the visible `<label>` of a hidden input.
  Probes that hit a navigation are retried; so is a page agent call whose document was replaced between
  injecting the agent and calling it (`E_NAVIGATION` after three injections; `E_INTERNAL` only when the
  browser reports the same document).
* **Serialized actions.** Acting commands (`el.*` except `el.info`, `input.*`) on one tab run one at a time
  (`TabLocks`, FIFO per tab), so a concurrent command cannot scroll or move focus between an action's
  locate step and its input; waiting for the lock is bounded by the request budget (`E_TIMEOUT` naming the
  busy tab). Reads and waits stay concurrent.
* **Typing.** `el.type` with a locator auto-waits for an editable element and fails
  (`E_ELEMENT_NOT_INTERACTABLE`) when it does not take focus; without a locator it fails when nothing but
  the document body has focus, and when the focused element does not accept text the keys are still sent
  (keyboard-driven widgets) and the result carries `warning`.
* **Results.** Element actions return `{ok, locator, ref, count, driver, warning?}` (`el.select` adds
  `selected`, `el.upload` `files`; `el.type` without a locator has `locator: null` and no `ref`/`count`;
  `el.drag` reports `from`, `to`, `fromRef`, `toRef`, `fromCount`, `toCount`); `el.check/uncheck` add `changed`;
  `page.find` matches and `page.links` entries add `visible`; `js.eval`/`js.run` return
  `{value, type, driver}` where values are JSON-safe (`toJsonSafe`: DOM nodes as `<tag#id.class>`,
  cycles `"[Circular]"`, NaN/Infinity/BigInt as strings, 16 MiB cap) and script errors carry the stack
  in `error.data.stack`. Without CDP, an expression that does not parse as one is run as a statement
  list (indirect eval: global scope, completion value, like the console). Firefox applies the
  extension's MV3 CSP to content scripts, so string evaluation in the isolated world fails there with
  `E_UNSUPPORTED` (hint: `--world main`, the default).
* **Drivers per family.** Trusted CDP input when available (click, hover, drag, type, press, fill via
  `Input.insertText` with value verification and a native-setter fallback); synthetic events otherwise
  (`el.select`, `el.focus`, HTML5 drag-and-drop sources with `draggable="true"` always use the page).
  `capture.snapshot` uses CDP `Page.captureSnapshot` when the debugger is available, else `pageCapture`.
* **Devtools state** is per tab and dropped when the tab leaves agent control. `console.*` and
  `network.*` use CDP (`Runtime`/`Log`, `Network`) or, without the debugger, a main-world console hook
  (re-installed on every navigation) and `webRequest` events (the manifest requests `webRequest`).
  `console.read`/`network.read` start capture implicitly; console capture only records messages logged
  after it started (CDP replays older messages on `Runtime.enable`; they are dropped by timestamp); `network.har` needs a debugger recording
  (`E_BAD_REQUEST` otherwise). Features that keep CDP state (capture, emulation, dialog policies, init
  scripts) hold the debugger session so it is not detached for idleness; `emulate.reset` releases it.
  Without the debugger, dialog policies and `js.inject` use main-world scripts injected at each
  navigation commit (subject to page CSP); these registrations (and the console hook) are persisted in
  `storage.session` (`DocumentScriptStore`) and rebuilt at background start-up for tabs still under agent
  control, so they survive a terminated service worker/event page (`js.inject` ids keep counting; console
  and dialog entries the old background had buffered are lost). Dialogs: every debugger attach enables the `Page` domain
  (`BASELINE_DOMAINS`, never disabled by `CdpDomains`), so `Page.javascriptDialogOpening` is seen for every
  dialog while the debugger is attached, including one opened by the agent's own click. A CDP policy
  answers it; without one it stays open and is recorded in `PendingDialogs`: page commands on that tab
  (CDP sends, scripts, page-agent calls; also commands in flight, answered at once by the dispatcher)
  fail with `E_DIALOG_OPEN` (message names the dialog, hint: `tabctl dialog accept|dismiss`) instead of
  timing out, the session is not idle-detached, `dialog.accept {promptText?}`/`dialog.dismiss` close it
  (`Page.handleJavaScriptDialog`; `E_BAD_REQUEST` when none is open, `E_UNSUPPORTED` without the
  debugger), and setting an accept/dismiss policy handles it at once. Without the debugger a dialog
  cannot be seen; a command still running 125 ms before its deadline is answered by the dispatcher with
  `E_TIMEOUT` (and aborted), whose hint names an unseen dialog as the likely cause for tab commands. `dialog.list` lists dialogs seen
  (with the debugger: all; without: those handled by a policy) and `pending` (the open one, or null).
  `wait.idle` tracks in-flight requests with CDP, else the in-page resource-timing probe.
* **Geolocation.** `emulate.geolocation` also allows the `location` content setting for the tab's origin
  (`chrome.contentSettings`, Chromium manifest permission `contentSettings`; CDP `Browser.grantPermissions`
  is not available to tab debuggers). The setting applies to that origin in every tab of the profile, so
  `GeolocationGrants` keeps it only while an agent tab with an override needs it: it is revoked on
  `emulate.reset`, debugger detach (e.g. the user cancels the infobar), when the tab leaves agent control
  and on pause. Revoking clears the extension's `location` rules (the user's own setting, e.g. `block`,
  applies again) and re-grants the patterns still in use; granted patterns are persisted in
  `storage.local` and any left at startup are cleared.
* **Events.** `tab.created`/`tab.updated` carry `tabId` next to the tab info (`id`), like every tab event.
* **Scoping.** `cookies.*` accept a URL whose host equals, or is a parent/subdomain of, the host of a
  controlled tab (`anyUrl` lifts it). `network.block` rules are DNR session rules with
  `condition.tabIds = [tab]`, rebuilt from `getSessionRules()` (stateless). Downloads count as the
  agent's when started by `download.url`, or when their referrer is a controlled tab's URL or their URL
  was a recent (60 s) top-frame navigation of a controlled tab — only when no tab outside the agent groups
  shares that referrer or navigation URL (such a download may be the user's: its URL and local path never
  reach the agent).
* **Firefox manifest** is desktop only (no `gecko_android`: the extension needs the daemon on the same
  machine), declares `data_collection_permissions: {required: ['none']}` and its own
  `content_security_policy.extension_pages` (`script-src 'self'; object-src 'self'`): Firefox's MV3 default
  adds `upgrade-insecure-requests`, which would turn the daemon's `ws://127.0.0.1` into `wss://`.
  Every Firefox the manifest accepts (≥ 140) has `tabGroups`, so it uses `NativeGroupProvider`.

## 7. Command catalog (registry)

**The registry in `packages/protocol/src/registry` is authoritative for exact param names, types and
defaults** (generated reference: `docs/cli-reference.md`). Additions beyond the list below:
`group.list {all?}` (also list uncontrolled groups for adoption), `tab.list {groupId?}`,
`page.find {text, regex?=false, limit?}`, `el.type {clear?}`, `input.press {keys: string[], locator?, delayMs?}`,
`js.uninject {id?}`, `console.stop`, `network.stop`, `network.read {type?, failed?}`,
`emulate.timezone {timezoneId}`, `download.url {wait?}`, `tools {methods?}` (filter), `wait.function {pollMs?}`.
URL params are normalized with `normalizeUrl()` (bare host → `https://`, localhost → `http://`).
Event names and payloads: `EVENTS` in `packages/protocol/src/events.ts`. Device presets for
`emulate.device`: `DEVICES` in `packages/protocol/src/devices.ts`.

Notation: `ns.name` = wire method; CLI = `tabctl <ns> <name>` with aliases listed. All tab-scoped
commands accept `tab?: number` (CLI `--tab/-t`), browser selection via `--browser/-b`.
`[D]` executes in daemon, `[E]` in extension. Results are JSON objects.

**daemon / browsers** [D]
- `daemon.status` (`tabctl status`) — version, uptime, port, connected instances, pid.
- `daemon.stop` (`tabctl daemon stop`), CLI-only `tabctl daemon start [--foreground]`, `tabctl daemon logs [-f]`.
- `browser.list` (`tabctl browsers`) — connected instances.
- `browser.use {selector}` — pin default instance (persisted in config).
- `events.subscribe {events?: string[]}` (`tabctl events [-f]`) — stream events as NDJSON.

**groups** [E]
- `group.create {title?, color?, windowId?, url?}` → `{groupId, tabId}` (opens a tab if needed).
- `group.list` → controlled groups with tabs.
- `group.adopt {groupId}` / `group.adoptByTitle {title}` — take control of an existing group.
- `group.release {groupId?}` — stop controlling (tabs stay open). `group.close {groupId?}` — close its tabs.
- `group.update {groupId?, title?, color?, collapsed?}`.

**tabs** [E] (only controlled tabs)
- `tab.list` → `{tabs:[{id,title,url,active,status,groupId,windowId,current}]}`.
- `tab.open {url?, active?=false, groupId?}` (alias `tabctl open <url>`) → tab info; waits for load by default (`wait?: 'none'|'load'|'domcontentloaded'|'networkidle'`).
- `tab.close {tab?}` · `tab.select {tab}` (make it the "current" tab, alias `tabctl use-tab`) · `tab.activate {tab?}` (focus in browser UI)
- `tab.navigate {url, wait?}` (alias `tabctl goto <url>`) · `tab.back` · `tab.forward` · `tab.reload {hard?}`
- `tab.info` · `tab.duplicate` · `tab.wait {state|url|timeoutMs}` · `tab.pin {pinned}` · `tab.mute {muted}` · `tab.zoom {factor}`

**page reading** [E]
- `page.map` (see §6) · `page.text {locator?, maxChars?, offset?=0}` (visible text, whitespace-normalized)
- `page.html {locator?, outer?=true, maxChars?, offset?}` · `page.markdown {locator?, maxChars?, offset?}`
  (readability-lite DOM→Markdown). The three read in chunks: the result is `{text|html|markdown, length,
  offset, nextOffset?, truncated}` with `length` the full size and `nextOffset` (set when more follows,
  then `truncated: true`) the `offset` of the next chunk.
- `page.links {filter?}` · `page.forms` (fields with current values, labels, refs) · `page.find {text|regex}` (matches with refs;
  searches hidden elements too: visible matches first, each with `visible`; `count` counts all, `truncated`
  when `limit` cut the list)
- `page.query {selector, attrs?: string[], limit?}` — structured extraction (text + chosen attributes).
- `page.info` — url, title, readyState, viewport, scroll, document size, frames.
- `page.accessibility` — CDP `Accessibility.getFullAXTree` compacted (CDP only).

**interaction** [E] (all take `locator` + `timeoutMs?`)
- `el.click {locator, button?, clickCount?, modifiers?}` (alias `tabctl click`) · `el.dblclick` · `el.hover`
- `el.type {locator?, text, delayMs?}` (types into locator or focused element) · `el.fill {locator, value}` (sets value, fires input/change) · `el.clear`
- `el.select {locator, values: string[]}` · `el.check` · `el.uncheck` · `el.focus` · `el.scrollIntoView`
- `el.upload {locator, files: string[]}` (absolute paths on the daemon's machine; CDP when available, else set from the page, up to 32 MiB)
- `el.drag {from, to}` · `el.info {locator}` (rect, visible, enabled, attributes, computed role/name)
- `input.press {keys}` (e.g. `Enter`, `Control+A`, `Shift+Tab`; alias `tabctl press`) · `input.scroll {x?, y?, to?: 'top'|'bottom', locator?}`
  → `{scroll, atBottom, moved, scrollable, target}`: without a locator, a page that cannot scroll along the
  axis (app shell) scrolls its scroll container under the viewport center (else the largest visible one);
  `atBottom` is only true for a target that can scroll.
- `input.mouse {action: move|down|up|click, x, y}` (coordinate-level, CDP preferred)

**waiting** [E]
- `wait.selector {locator, state?: attached|visible|hidden|detached}` · `wait.text {text}` · `wait.url {pattern}` · `wait.idle {idleMs?=500}` (network idle) · `wait.function {expression}` · `wait.time {ms}` [D]

**scripts** [E]+[D]
- `js.eval {expression, world?: 'main'|'isolated', awaitPromise?=true, args?}` (alias `tabctl eval`) — returns JSON-serialized value. Uses CDP `Runtime.evaluate` when available (bypasses page CSP), else `scripting.executeScript` with a function wrapper.
- `js.run {code | file (CLI reads file), args?}` — run a multi-statement script body (`return` allowed, `args` available).
- `script.save {name, code, description?}` · `script.list` · `script.get {name}` · `script.delete {name}` · `script.exec {name, args?}` [D library, executes via js.run]. Stored in `~/.config/tabctl/scripts/*.js`.
- `js.inject {code, runAt?: 'now'|'document_start'}` — persistent init script for the tab (re-applied on navigation).

**capture** [E]
- `capture.screenshot {format?='png'|'jpeg'|'webp', quality?, fullPage?, locator?, clip?, scale?}` (alias `tabctl screenshot [path]`; CLI writes file, prints path; `--base64` prints data).
- `capture.pdf {landscape?, printBackground?, paperFormat?}` (CDP).
- `capture.snapshot` — MHTML (`pageCapture`) where available.

**devtools-ish** [E]
- `console.start/console.read {level?, clear?}` — buffered console messages per tab (CDP or MAIN-world hook).
- `network.start/network.read {filter?, clear?}` — request log (url, method, status, type, timing, size); `network.har` export (CDP);
  `network.body {id, maxChars?, offset?}` — one response body by `network.read` id (CDP: kept by
  `--capture-bodies`, else `Network.getResponseBody` on demand; textual base64 decoded; chunked like `page.text`).
- `network.block {patterns}` / `network.unblock` (declarativeNetRequest session rules scoped to tab).
- `cookies.get {url?, name?}` · `cookies.set {...}` · `cookies.clear {url?}` (scoped to URLs of controlled tabs unless `--any-url`).
- `storage.get {area: local|session, key?}` · `storage.set` · `storage.clear`.
- `emulate.viewport {width,height,deviceScaleFactor?,mobile?}` · `emulate.userAgent {ua}` · `emulate.device {name}` (presets) · `emulate.media {colorScheme?, media?}` · `emulate.geolocation` · `emulate.offline` · `emulate.reset` (CDP).
- `dialog.policy {action: accept|dismiss|none, promptText?}` · `dialog.list` (seen dialogs + `pending`) ·
  `dialog.accept {promptText?}` / `dialog.dismiss` (close the dialog that is open now; CDP).
- `download.url {url, filename?}` · `download.list` (downloads started from controlled tabs) ·
  `download.wait {id?, since?, timeoutMs?}` (waits until a download finishes; without `id` the oldest agent
  download started since `since`, default 10 s before the call, that no earlier `download.wait` returned and
  that `download.url` did not start, else the next one; result as a `download.list` entry).

**meta** [D]
- `batch {steps: [{method, params (object or JSON-object string)}], stopOnError?=true}` (CLI: `tabctl batch < steps.json` or `tabctl batch -e "goto https://x" -e "map"`). One round-trip for many steps.
- `schema {method?}` (`tabctl schema`) — JSON-schema registry for agents.
- `tools {format: 'openai'|'anthropic'|'gemini'|'mcp'|'json-schema'}` (`tabctl tools --format openai`) — export tool definitions so any LLM framework can call tabctl.

CLI-only (`CLI_COMMANDS`): `tabctl help [command…]`, `tabctl doctor` (diagnose daemon/extension/browser
setup; exit 1 when a check fails), `tabctl config get [key]` / `set <key> <value>` / `unset <key>` (keys of
`config.json`, validated), `tabctl completion bash|zsh|fish`, `tabctl mcp` (MCP stdio server exposing the
registry as MCP tools), `tabctl daemon start [--foreground] [--host] [--port] [--log-level]
[--insecure-remote]` (result `{started, url, port, pid}`; `--port 0` picks a free port, and reuses the
running daemon of the config dir if there is one; a refused remote bind fails at once),
`tabctl daemon logs [-f] [-n]`, `tabctl launch [--browser chrome|chromium|edge|brave|vivaldi|opera|firefox]
[--headless] [--profile dir] [--executable path] [--open url] [--label name] [--arg <browser-arg>]…
[--detach false]` (start a browser with the extension loaded — essential for headless servers/VPS),
`tabctl extension path [--target chrome|firefox]` (print built extension dir for "Load unpacked").

`tabctl launch` details: `chrome` means Chrome for Testing (Playwright/Puppeteer caches, `TABCTL_CHROME`),
else Chromium, else Google Chrome (warned: branded Chrome 137+ ignores `--load-extension`). Profile default
`<config>/profiles/<kind>`, except for a snap browser (`BrowserBinary.snap`: `/snap/bin/<name>`, or a wrapper
script exec'ing it), which cannot read hidden directories or the host's `/tmp`: its default profile is
`~/snap/<name>/common/tabctl/profiles/<kind>`, it always gets an extension copy, and an unreadable `--profile`
is warned about. A profile whose lock (`SingletonLock` → `host-pid`, Firefox `lock` → `addr:+pid`) names a
live process of this host (whose command line names the profile, where readable) fails with `E_BAD_REQUEST`
before anything starts; a Chromium profile path with a comma fails with `E_INVALID_PARAMS`. Without `--headless`, a Linux machine with neither
`$DISPLAY` nor `$WAYLAND_DISPLAY` launches headless anyway (with a note; `--headless false` there fails with
`E_BAD_REQUEST`), and a browser exit whose log names a missing display or a held profile says so. Headless
Chromium gets `--window-size=1280,960` (a viewport of about 1280x720–760) unless `--arg=--window-size` is given.
Browser output goes to `<config>/logs/browser-<profile>.log`. Chromium gets
`--load-extension`/`--disable-extensions-except`, `--headless=new` when headless, and `--no-sandbox` when
the sandbox cannot work (root, or unprivileged user namespaces disabled) or after a "No usable sandbox"
crash (one automatic retry). Firefox runs through `web-ext run` (`MOZ_HEADLESS=1` when headless); it is
found as `TABCTL_FIREFOX`, then the `pnpm setup:firefox` install (`$XDG_CACHE_HOME|~/.cache/tabctl/firefox/firefox`,
`scripts/setup-firefox.mjs`: latest Linux release, or `--channel esr`, unpacked without root and checked with a
headless start), then PATH/standard locations. Before each start `launch` deletes the profile's
`startupCache/webext.sc.lz4` (Firefox would otherwise reuse a cached manifest of the same add-on version);
for Chromium, when the hash of the extension's `manifest.json` + `background.js` differs from the profile's
`tabctl-extension.stamp` (or there is none), it deletes `Default/Service Worker/{Database,ScriptCache}`
(`dropStaleWorker`): Chromium otherwise keeps running the cached service worker of an unpacked extension
whose version did not change.
Browsers are spawned as process-group leaders and signalled as a group (web-ext's Firefox goes too). The
command waits (default 30 s, `--timeout`) until a *new* instance connects, prints `{pid, instance, …}`,
and by default leaves the browser running (`--detach false` stays attached; Ctrl-C closes it).

## 8. CLI behaviour

* Wire commands come from the registry (`resolveCli(words)` does longest-match over paths/aliases);
  CLI-only commands and global flags are declared in `CLI_COMMANDS` / `GLOBAL_FLAGS`
  (`packages/protocol/src/registry/cli.ts`). Registry entries may declare CLI-only flags
  (`cli.flags`, e.g. `--file`, `--path`, `--base64`, `--follow`, `-e/--exec`); a positional may name such a
  flag (e.g. `tabctl screenshot out.png`). An array param as last positional is variadic. Param
  validation: `validate(schema, params, { coerce: true })` (strings → numbers/booleans, scalar → array).
* Output: `--json` (default when stdout is not a TTY) prints exactly one JSON document
  (`{"ok":true,"result":…}` / `{"ok":false,"error":{code,message,hint?}}`); TTY default is human text.
  `--quiet`, `--raw` (print bare result value, e.g. text content). NDJSON for streams.
* Positional args map to registry params via `cli.positionals` in the registry entry; every param is
  also available as `--kebab-case` flag; `--params '<json>'` accepts raw JSON.
* Global flags: `--browser/-b`, `--group` (env `TABCTL_GROUP`), `--tab/-t`, `--timeout`, `--daemon-url` (env `TABCTL_URL`), `--token`, `--json`,
  `--raw`, `--quiet/-q`, `--params`, `--no-autostart`, `--verbose/-v` (full list: `GLOBAL_FLAGS` in
  `@tabctl/protocol`). The daemon URL flag is `--daemon-url`, not `--url`, because `--url` is a command
  param (`tab.open`, `cookies.get`, …). Boolean flags accept an optional explicit `true`/`false` value
  (`--pinned false`).
* Cold start budget: `tabctl --version` < 80 ms; `tabctl tab list` round-trip with warm daemon < 150 ms
  wall clock. Bundle with esbuild; lazy-import heavy modules (MCP server).

Implementation notes (`packages/cli`, the contract for scripts and agents):

* **Binary.** `packages/cli/dist/tabctl.mjs` (package bin) + content-hashed chunks loaded on demand
  (the MCP SDK chunk only for `tabctl mcp`), plus `dist/tabctld.mjs`, the bundled daemon that the CLI
  spawns for autostart and `daemon start`. `tabctl --version [--json]` never loads the registry. The CLI
  talks to `ws://` daemons through its own minimal RFC 6455 channel over `node:net` (the `ws` package,
  ~25 ms to load, is only used for `wss://`). Env `TABCTL_EXTENSION_DIR` overrides where the extension
  build (`<dir>/chrome`, `<dir>/firefox`) is looked up.
* **Arguments.** `[global flags] <command words> [positionals and flags in any order]`. Command words may
  also be a wire method or tool name (`tabctl tab.open x`, `tabctl tab_open x`). `--flag=value` and
  `--flag value`; booleans also as `--no-<flag>`; clustered boolean shorts (`-qv`); `--` ends flags;
  negative numbers are values. Array params repeat (`--keys a --keys b`) or take a JSON array literal;
  object params take JSON; untyped values (script `args`) are parsed as JSON when possible, else strings
  (a bare number JSON cannot carry exactly — an integer beyond 2⁵³, `1e999` — stays a string).
  `--tab` given before the command words still targets the tab param. Positionals fill `cli.positionals`
  in order (`positionalSlots()` in `@tabctl/protocol`, also used by the registry tests): slots given as
  flags are skipped while the rest fit, and with fewer positionals than open slots an optional slot before
  a required one is left out, so `tabctl type hello` (usage `[locator] <text>`) binds `text`. `--timeout` takes ms (or `2s`, `1m`),
  at least 1 ms (`E_INVALID_PARAMS` otherwise); larger than `MAX_TIMEOUT_MS` (2³¹−1 ms ≈ 24.8 days, the
  largest timer delay) is clamped to it, here, in the client and in the daemon.
  Unknown commands/flags fail with `E_UNKNOWN_METHOD`/`E_INVALID_PARAMS` and a "did you mean" hint.
  `tabctl <namespace>` (e.g. `tabctl tab`) prints that namespace's help.
* **Output.** `--raw` > `--json` > JSON when stdout is not a TTY > human. Errors: JSON on stdout in JSON
  mode, otherwise `error: <message> [<code>]` + `hint:` on stderr. Documents (help, completion scripts,
  `extension path`) print as plain text unless `--json` is explicit, so `$(tabctl extension path)` works.
  `--raw` prints the bare value: `text`/`markdown`/`html`/`code`/`value`/`path`/`data` field, or the only
  array of a list result, strings unquoted. `--quiet` prints nothing on success.
* **Exit codes.** From the error code (§2). `batch` prints its result and exits with the code of the first
  failed step; `doctor` exits 1 when a check fails.
* **Closed stdout.** When the reader of stdout goes away (`tabctl schema --json | head -c 100`), further
  output is dropped without an error or stack trace (`EPIPE` is handled in `bin.ts` and `ProcessIo`, whose
  `flush()` never hangs); long-running streams (`events -f`, `daemon logs -f`) stop as if interrupted,
  clean up and exit 0.
* **Files.** `screenshot`/`pdf`/`mhtml`/`network har` write `./<base>-<ISO timestamp>.<ext>` (or the given
  path; a directory gets the default name) and print `{path, bytes, …}`; `--base64` keeps the data.
  `js run`/`js inject`/`script save --file <path|->` read code from a file or stdin.
* **Batch.** Steps from repeated `-e "<command line>"` (per-step CLI flags such as a screenshot path are
  honoured), `--params '{"steps":…}'`, or stdin: a JSON array, `{steps, stopOnError?}`, or one step per line
  (NDJSON `{method, params}` or a command line; blank lines and `#` comments skipped). Steps may use tool
  names. `--browser`/`--group`/`--daemon-url`/`--token`/`--timeout` inside a step are rejected (they apply to the whole
  batch; a step's own wait is its `--timeout-ms`).
* **Events.** `tabctl events [names…]` prints NDJSON `{event, instanceId?, data}`; without `-f` it exits
  after the first match (`--timeout` bounds the wait, `E_TIMEOUT`), with `-f` it streams until Ctrl-C.
* **Local commands.** `schema` and `tools` are answered by the CLI from its own registry (no daemon).
  `daemon stop` never auto-starts a daemon and waits until the process is gone (`daemon.stop` answers
  `{stopping, pid}`: the pid of the daemon reached, which is only waited for when that daemon is local).
* **MCP.** `tabctl mcp` lists every `tool: true` registry command (`toToolDefinitions('mcp')`) and runs only
  those (any other name is `E_UNKNOWN_METHOD`; a cancelled MCP request stops waiting for its answer), validates
  arguments with coercion, returns page text/markdown/html/map/a11y text verbatim (`page.text/markdown/html`
  default to `maxChars` 40000 there, and a cut result ends with `[truncated: showing characters a-b of n;
  call again with offset=…]`), screenshots as image
  content (+ JSON metadata), writes PDF/MHTML/HAR to `$TMPDIR/tabctl-mcp/` and returns their paths, and
  reports failures as `isError` results `CODE: message\nhint: …`. It reconnects after daemon restarts.

## 9. Performance requirements

* Daemon: no per-request allocation of heavy objects, request map keyed by id, O(1) routing. Frame
  forwarding without re-serialising params where possible.
* Extension: lazily attach debugger; cache injected helper (content function injected once per
  document, guarded by a version flag); `page.map` on a 5 000-node page < 150 ms.
* Batch command to amortise round trips. Benchmark script `pnpm bench` (`scripts/bench.mjs`) reporting
  p50/p95/max: self-contained by default (temp config dir, daemon on a free port, `tabctl launch --headless`,
  a local server for `tests/e2e/fixtures/big.html`), `--attach` uses the current environment. Scenarios:
  `--version` cold start, `status`, 200 sequential `tab list` (CLI wall clock), 200 `tab.list` over a warm
  SDK connection, `page.map` on the 5 000-element page (SDK and CLI), a 3-step batch. `--strict` exits 1
  when a p50 exceeds its budget.

## 10. Testing

* Unit (vitest): di, protocol validator/registry invariants, daemon router (with fake sockets), CLI
  argument parsing & output formatting, extension pure modules (locator parsing, map formatter,
  group provider with fake chrome API).
* E2E (vitest, `tests/e2e`): launches Chrome for Testing at `~/.cache/ms-playwright/chromium-*/chrome-linux64/chrome`
  (env `TABCTL_CHROME` override) with `--headless=new --load-extension`, fixture server serving
  `tests/e2e/fixtures/*.html`, real daemon on a random port, real CLI binary. Cover every command
  family. `firefox.e2e.test.ts` runs the main families against real headless Firefox launched with
  `tabctl launch --browser firefox --headless` (Firefox from `TABCTL_FIREFOX`, the `pnpm setup:firefox` cache
  dir or PATH; the file is skipped with a message when none is found).
  Harness (`tests/e2e/src/harness/`, wired by `src/global-setup.ts`): rebuilds the packages when a
  source is newer than `packages/cli/dist/tabctl.mjs`, `packages/daemon/dist/tabctld.js` or the
  extension build (`TABCTL_E2E_BUILD=auto|always|never`); serves `tests/e2e/fixtures` plus dynamic routes
  (`/slow?ms=`, `/redirect?to=`, `/api/data.json`, `/files/report.txt` attachment, a strict CSP header on
  `/csp.html`) on a random port; starts `tabctld --foreground --port 0` with a temp config dir (port read
  from `daemon.pid`); launches Chrome with a copy of `dist/chrome` whose `bootstrap.json` sets the daemon
  URL and label; and runs the bundled CLI as a subprocess with `TABCTL_CONFIG_DIR` (inherited
  `TABCTL_*` variables are dropped) and `--json`. Every process gets its own process group and is killed
  (SIGTERM, then SIGKILL) at teardown or on runner exit; `TABCTL_E2E_KEEP=1` keeps the temp dir. One
  browser is shared by all files (they run serially, each in its own agent group); files needing more
  browsers launch them (`instances.e2e.test.ts` also exercises `tabctl launch`; `ui.e2e.test.ts` starts one
  with `--remote-debugging-port=0` and drives the popup and options pages over CDP (`harness/cdp.ts`):
  creating and releasing groups, the pause switch, saving options). The browser profile sets
  its download directory to `<run>/browser-main/downloads` (`downloadDir` in the provided context). Extra
  fixtures: `interact.html` (every `el.*`/`input.*`/`wait.*` target), `big.html` (5 000 elements), route
  `/headers` (echoes request headers). `streams.e2e.test.ts` drives `tabctl events` as a live NDJSON stream
  and `tabctl mcp` through the MCP SDK client; `perf.e2e.test.ts` prints p50/p95 and fails when a median
  exceeds budget × `TABCTL_E2E_PERF_SLACK` (default 1.5).
* `pnpm verify` = lint + typecheck + unit + build + e2e. Must pass green.

## 11. Docs (`docs/`)

`README.md` (pitch, 60-second quick start), `docs/getting-started.md`, `docs/architecture.md`,
`docs/cli-reference.md` (**generated from the registry** by `pnpm gen:docs` via `renderCliReference()`
in `@tabctl/protocol`; `packages/protocol/test/reference.test.ts` fails if stale),
`docs/protocol.md`, `docs/extension.md` (install in Chrome/Edge/Brave/Vivaldi/Opera/Firefox, multiple
profiles), `docs/agents.md` (how to use from Claude/GPT/Gemini/local models, tool export, MCP, prompt
snippet), `docs/headless-servers.md` (VPS/no GUI, `tabctl launch`, Xvfb), `docs/security.md`,
`docs/development.md`, `docs/troubleshooting.md`, `CHANGELOG.md`.
