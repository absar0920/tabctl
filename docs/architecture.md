# Architecture

```
 ┌──────────┐  ws://127.0.0.1:47321/client  ┌──────────────┐  ws://127.0.0.1:47321/ext  ┌──────────────────────┐
 │ tabctl   │ ──────── JSON frames ───────▶ │  tabctld     │ ◀──────── JSON frames ──── │ extension instance A │ Chrome profile "work"
 │ (CLI)    │                               │  (daemon /   │ ◀───────────────────────── │ extension instance B │ Firefox
 └──────────┘                               │   broker)    │ ◀───────────────────────── │ extension instance C │ Vivaldi
 ┌──────────┐                               └──────────────┘                            └──────────────────────┘
 │ tabctl   │ ── same client SDK ──▶
 │ mcp      │    (MCP stdio server)
 └──────────┘
```

## Why a daemon

Browser extensions cannot listen on sockets, so something else has to be the meeting point. The
daemon `tabctld` is a small broker. Every extension instance dials *out* to it over WebSocket and
keeps the connection open. It reconnects with exponential back-off (capped at 2 s for a daemon on the
same machine, and keeping the service worker awake meanwhile) and pings every 20 s, which also keeps the
MV3 service worker alive. A daemon that just started holds requests for up to 8 s while no matching
browser is connected yet, so the first command after an autostart does not fail with `E_NO_BROWSER`. The CLI is a thin client: it connects, sends one request, prints
the answer and exits. If no daemon is running, the CLI starts one detached and waits (at most 3 s)
for it to be ready.

The daemon:

- authenticates clients (token) and extensions (challenge-response on the same token), see
  [security.md](security.md);
- keeps a registry of connected **instances** (one extension install in one browser profile) and
  routes each request to exactly one of them (`--browser`, a pinned default, or the only one
  connected);
- validates params against the command registry, applies defaults and enforces timeouts. Every
  request gets exactly one response;
- answers some commands itself: `daemon.*`, `browser.*`, `events.subscribe`, the `script.*` library,
  `batch`, `wait.time`, `schema`, `tools`;
- fans extension events out to subscribed clients (`tabctl events`).

The wire format is in [protocol.md](protocol.md).

## The command registry

`packages/protocol/src/registry` is the single source of truth for every command: method name,
summary and description, JSON-schema params with defaults, result shape, where it runs (daemon or
extension), required capabilities, and CLI mapping (path, aliases, positionals, CLI-only flags).
Everything else is generated from it:

- CLI parsing, help and shell completion;
- daemon-side validation and routing;
- the extension dispatcher's validation;
- `tabctl schema`, `tabctl tools` (OpenAI/Anthropic/Gemini/MCP/JSON-schema) and the MCP server's
  tool list;
- `docs/cli-reference.md` (`pnpm gen:docs`; a test fails when it is stale).

## The extension

The extension's background (a service worker on Chromium, an event page on Firefox) is composed in
one composition root, `packages/extension/src/background/container.ts`:

- **connection/**: the daemon connection (pairing, back-off, ping, a watchdog alarm that redials).
- **dispatch/**: the dispatcher validates each request, checks capabilities and the pause switch,
  resolves and guards the target tab, then runs the handler with a deadline.
- **groups/**: `GroupProvider`, implemented by `NativeGroupProvider` (`tabGroups` API: Chromium,
  Firefox ≥ 138) and `VirtualGroupProvider` (an extension-tracked set of tabs with a badge, the
  fallback). Ownership is persisted and recovered after restarts.
- **tabs/**: the tab guard and access checks, navigation waiting (`webNavigation` with a
  `tabs.onUpdated` fallback), per-tab action locks and URL policy.
- **drivers/**: two ways to act on a page, picked per call:
  - `CdpDriver` uses `chrome.debugger` (Chromium only): trusted input events, full-page screenshots,
    PDF, `Runtime.evaluate` under strict CSP, emulation, network and console capture, file upload,
    dialog handling. It attaches lazily and detaches after 30 s idle.
  - `ScriptingDriver` uses `scripting.executeScript` (every browser): synthetic events,
    `captureVisibleTab` screenshots, DOM-based everything else.

  The **Debugger usage** option (`auto|always|never`) and each command's needs decide which one runs.
  Results report `driver: 'cdp' | 'scripting'`.
- **page/** and `src/page/`: the **page agent**, one bundle injected once per document into the
  extension's isolated world. It walks the DOM (shadow roots, same-origin iframes), builds the `map`,
  holds the refs (`WeakRef`s tagged with the document), resolves locators and runs the actionability
  probes. The service worker polls those probes, because page timers are throttled in background
  tabs.
- **devtools/**: console and network capture, request blocking, emulation, dialogs, downloads,
  injected scripts. Their state is per tab and dropped when a tab leaves agent control.
- **handlers/**: one class per command family, registered in the composition root.

Agent control is checked again at every page-level step, not only at dispatch. A tab that leaves its
group mid-command stops that command at its next step.

## The CLI

`packages/cli` is bundled with esbuild into `dist/tabctl.mjs` plus lazily loaded chunks. The MCP SDK
only loads for `tabctl mcp`, so `tabctl --version` stays under 80 ms. It talks to `ws://` daemons over
its own minimal RFC 6455 implementation on `node:net`. Its services are composed in
`packages/cli/src/container.ts`. Per-command behaviour that the registry cannot express (reading
`--file`, writing screenshots, streaming events, `daemon stop` waiting for the process) lives in
**hooks** (`src/wire/`).

## Packages

| Package | Path | Purpose |
|---|---|---|
| `@tabctl/di` | packages/di | tiny typed DI container (tokens, lifetimes, scopes, disposal) |
| `@tabctl/protocol` | packages/protocol | wire frames, error codes, command registry, validator, locator parser, tool export |
| `@tabctl/client` | packages/client | Node SDK: connect, call, batch, events, discovery, autostart |
| `@tabctl/daemon` | packages/daemon | `tabctld` |
| `@tabctl/cli` | packages/cli | `tabctl`, `tabctl mcp`, `tabctl tools` |
| `@tabctl/extension` | packages/extension | the MV3 extension (`dist/chrome`, `dist/firefox`) |
| e2e | tests/e2e | real daemon + real CLI + headless Chrome for Testing and Firefox |

Every service in the daemon, the CLI and the extension depends on interfaces and tokens, and is
wired in one composition root per package, so tests swap in fakes. [development.md](development.md)
covers the conventions.
