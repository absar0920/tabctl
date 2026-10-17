# Architecture

This page explains how tabctl is put together. The binding design contract between the packages,
with every rule in detail, is [SPEC.md](../SPEC.md). When the two disagree, SPEC.md wins (and this
page has a bug).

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

## Packages

| Package | Path | Purpose |
|---|---|---|
| `@tabctl/di` | [packages/di](../packages/di) | tiny typed DI container: tokens, singleton/transient/scoped lifetimes, factories, disposal, child scopes, cycle and captive-dependency detection. Zero dependencies |
| `@tabctl/protocol` | [packages/protocol](../packages/protocol) | wire frame types, error codes and exit codes, the **command registry**, a dependency-free JSON-schema validator, the locator parser, tool export and the CLI reference renderer. Used by every other package, including the extension |
| `@tabctl/client` | [packages/client](../packages/client) | Node SDK: `TabctlClient` (connect, call, batch, events), daemon discovery and autostart |
| `@tabctl/daemon` | [packages/daemon](../packages/daemon) | `tabctld`: WebSocket server, authentication, instance registry, routing, timeouts, event fan-out, script library, pid lock, log file |
| `@tabctl/cli` | [packages/cli](../packages/cli) | `tabctl`: commands generated from the registry, output modes, `launch`, `doctor`, `mcp`, `tools`. Bundled with esbuild |
| `@tabctl/extension` | [packages/extension](../packages/extension) | the MV3 WebExtension: background (service worker or event page), page agent, popup, options. Builds `dist/chrome` and `dist/firefox` |
| e2e | [tests/e2e](../tests/e2e) | real daemon, real CLI binary and headless Chrome for Testing (and Firefox) against a fixture server |

Dependencies point one way: `di` and `protocol` at the bottom, `client` on top of `protocol`,
`daemon`/`cli`/`extension` on top. The extension uses `protocol` and `di` only.

## Why a daemon

Browser extensions cannot listen on sockets, so something else has to be the meeting point. The
daemon `tabctld` is a small broker. Every extension instance dials *out* to it over WebSocket and
keeps the connection open: it reconnects with exponential back-off (capped at 2 s for a daemon on the
same machine, keeping the service worker awake meanwhile, 30 s for a remote one) and pings every
20 s, which also keeps the MV3 service worker alive. A daemon that has just started holds requests for
up to 8 s while no matching browser is connected yet, so the first command after an autostart does
not fail with `E_NO_BROWSER`.

The CLI is a thin client. It connects, sends one request, prints the answer and exits. If no daemon
is running, it starts one detached and waits (at most 3 s) for it to be ready.

The daemon:

- authenticates clients (token in `hello`) and extensions (mutual challenge-response on the same
  token), see [security.md](security.md);
- keeps a registry of connected **instances** (one extension install in one browser profile) and
  routes each request to exactly one of them (`--browser`, a pinned default, or the only one
  connected);
- validates params against the command registry, applies defaults and enforces timeouts, so that
  every request gets exactly one response;
- answers some commands itself: `daemon.*`, `browser.*`, `events.subscribe`, the `script.*` library,
  `batch`, `wait.time`, `schema` and `tools`;
- fans extension events out to subscribed clients (`tabctl events`).

## The command registry

`packages/protocol/src/registry` is the single source of truth for every command: method name,
summary and description, JSON-schema params with defaults, result shape, where it runs (daemon or
extension), required capabilities, whether it is an agent tool, and the CLI mapping (path, aliases,
positionals, CLI-only flags, examples). Everything else is derived from it:

- CLI parsing, help and shell completion (`resolveCli()` does a longest match over paths and aliases);
- daemon-side validation and routing, and the extension dispatcher's validation;
- `tabctl schema`, `tabctl tools` (OpenAI, Anthropic, Gemini, MCP, JSON schema) and the MCP server's
  tool list;
- [cli-reference.md](cli-reference.md) (`pnpm gen:docs`; a unit test fails when it is stale).

## Dependency injection and composition roots

Services depend on **interfaces and tokens**, never on concrete classes. Each package wires its
services in exactly one place, its *composition root*, and tests swap in fakes by overriding tokens.

| Package | Composition root | What it wires |
|---|---|---|
| daemon | [packages/daemon/src/container.ts](../packages/daemon/src/container.ts) | logger, config store, token, authenticator, pid lock, instance registry, event bus, script library, handler table, router, connection hub, WebSocket transport |
| CLI | [packages/cli/src/container.ts](../packages/cli/src/container.ts) | I/O, printer, locations, daemon connector, process runner, browser finder, hooks, wire runner, CLI-only commands (`launch`, `doctor`, `mcp`, …), the app |
| extension | [packages/extension/src/background/container.ts](../packages/extension/src/background/container.ts) | browser API, settings, group provider, tab guard and access, navigation waiter, CDP sessions and drivers, page agent, devtools features, one handler module per command family, dispatcher, connection, pause teardown, UI bridge |

The popup and options pages are separate small bundles without DI. The container API
(`@tabctl/di`):

```ts
const LOGGER = token<Logger>('Logger');
const c = new Container();
c.register(LOGGER, { useFactory: () => new ConsoleLogger(), lifetime: 'singleton' });
c.register(CONFIG, { useValue: cfg });
c.register(ROUTER, { useClass: Router, deps: [REGISTRY, LOGGER] });
const scope = c.createScope();   // 'scoped' services live per scope
c.resolve(ROUTER);
await c.dispose();               // dispose()/[Symbol.asyncDispose] in reverse creation order
```

Registering a token twice throws (tests use `c.override(token, provider)`), a cycle is reported with
its resolution path, and a singleton that depends on a scoped service fails as a *captive
dependency*.

## Request lifecycle

What happens on `tabctl click e3qdv`:

```
 tabctl (CLI)                   tabctld (daemon)                     extension (background)                page
 ────────────                   ────────────────                     ──────────────────────                ────
 resolveCli(["click","e3qdv"])
 → el.click {locator:"e3qdv"}
 validate with coercion
 discover daemon (env, pid file,
 config); autostart if absent
 ── hello {token} ─────────────▶ check token (constant time)
 ◀───────────────── welcome ───
 ── req {id:"1", el.click} ────▶ Router:
                                 · validate params (no coercion),
                                   apply defaults (timeoutMs 5000,
                                   force false, …)
                                 · select instance: target >
                                   pinned default > the only one
                                 · capability check (`requires`)
                                 · budget = max(30 s, 5 s + 1 s)
                                 ── req {id:"a7", timeoutMs} ──────▶ Dispatcher:
                                                                     · validate, pause switch, `requires`
                                                                     · TabGuard: current tab of the
                                                                       agent group, still controlled?
                                                                     · TabLocks: one action per tab
                                                                     ElementHandlers → Actionability ──── probe (page agent):
                                                                       polls until visible, enabled,       ref → element, rect,
                                                                       stable, hit-test passes             hit test
                                                                     DriverSelector → CdpDriver ───────── Input.dispatchMouseEvent
                                                                     (re-checks agent control before
                                                                      every CDP command)
                                 ◀── res {id:"a7", ok, result} ────
                                 rewrite id, exactly one answer
 ◀── res {id:"1", ok, result} ─
 print "ok e3qdv (cdp)", exit 0
```

- **Timeouts.** The daemon answers `E_TIMEOUT` when the budget runs out, whatever the extension does;
  the extension answers a little before its deadline (`ctx.remainingMs()`) so that its own, more
  specific error arrives first. A disconnecting browser fails its pending requests with
  `E_BROWSER_DISCONNECTED`.
- **Large responses** (≥ 16 KiB, such as screenshots) are forwarded without being parsed: only the id
  is rewritten.
- **Daemon-executed commands** (`status`, `batch`, `script.exec`, …) run in the daemon's handler table
  with an abort signal at the deadline.
- **`batch`** runs its steps through the same validation and routing, one after another, against
  one instance, sharing one budget.

## The extension

The background is a service worker on Chromium and an event page on Firefox. Its parts, by folder
under `packages/extension/src/background/`:

- **connection/**: the daemon connection (pairing proof, back-off, ping, a watchdog alarm that
  redials).
- **dispatch/**: the dispatcher validates each request, checks capabilities and the pause switch,
  resolves and guards the target tab, then runs the handler with a deadline. Browser errors are
  mapped to tabctl error codes.
- **groups/**: agent tab groups (below).
- **tabs/**: the tab guard and per-step access checks, navigation waiting (`webNavigation` with a
  `tabs.onUpdated` fallback), per-tab action locks and the URL policy that keeps privileged pages out
  of reach.
- **drivers/**: CDP or scripting (below).
- **page/**: the bridge to the page agent and the auto-wait loop.
- **devtools/**: console and network capture, request blocking, emulation, dialogs, downloads,
  injected scripts. Their state is per tab and dropped when a tab leaves agent control.
- **handlers/**: one class per command family (`group`, `tab`, `page`, `el`, `input`, `wait`, `js`,
  `capture`, `console`, `network`, `cookies`+`storage`, `emulate`, `dialog`, `download`).

Agent control is checked again at every page-level step, not only at dispatch. A tab that leaves its
group mid-command stops that command at its next step.

### Group providers

The extension may only act on tabs in the groups it controls. `GroupProvider` has two
implementations, chosen at start-up by capability detection:

- **`NativeGroupProvider`** where the browser exposes the `tabGroups` API (Chromium browsers, Firefox
  ≥ 138). The agent group is a real titled and colored group in the tab strip. Ownership is persisted
  in `storage.local` and recovered after a browser restart by matching the title (default
  `🤖 Agent`). Released groups are never re-adopted.
- **`VirtualGroupProvider`** everywhere else: an extension-tracked set of tab ids, with an **AI** badge
  on the toolbar icon while a member tab is active. Tabs opened from a member tab join its group.
  Membership lasts one browser session, because tab ids are reused after a restart.

Each group remembers its *current* tab (the last one the agent acted on), which commands without
`--tab` use.

### Drivers

Two ways to act on a page, picked per call by `DriverSelector.select('required' | 'preferred' |
'none')`:

- **`CdpDriver`** uses `chrome.debugger` (Chromium only): trusted input events, full-page and element
  screenshots, PDF, `Runtime.evaluate` under strict page CSP, emulation, network and console capture,
  file upload, dialog handling. It attaches lazily per tab and detaches after 30 s idle (never while a
  command runs). Background tabs are kept rendering with focus emulation and a short screencast during
  screenshots.
- **`ScriptingDriver`** uses `scripting.executeScript` (every browser): synthetic events,
  `captureVisibleTab` screenshots, DOM-based everything else.

The **Debugger usage** option (`auto`, `always`, `never`) and each command's needs decide which one
runs. Results report `driver: "cdp"` or `"scripting"`. Commands whose registry entry requires the
debugger fail with `E_UNSUPPORTED` without it (Firefox, or `never`).

### The page agent and the mapper

All DOM work runs in one bundle, `page-agent.js` (`packages/extension/src/page/`). It is injected once
per document into the extension's isolated world and called by operation name. It:

- **maps** the page (`tabctl map`): walks the DOM including open shadow roots and same-origin iframes,
  collects visible elements that are interactive or meaningful (links, buttons, inputs, selects,
  `[role]`, `[onclick]`, contenteditable, headings, images with alt, labels, and clickable elements
  with `cursor: pointer`), and prints one line per element with its role, accessible name and state:

  ```
  # Forms — http://localhost:8765/forms.html  (viewport 1280x760, scroll 0/760)
  [e1qdv] heading "Sign up" level=1
  [e3qdv] textbox "Email" type=email value="pre@example.com"
  [e4qdv] textbox "Password" type=password value="••••"
  [e6qdv] checkbox "I accept the terms" unchecked
  [e10qdv] button "Create account"
  ```
- **holds the refs.** A ref is `e<n>` plus a three-character tag of the document that issued it. An
  element keeps its ref across maps of the same document, and a ref from another document never
  resolves (`E_REF_NOT_FOUND`), even when the numbers match.
- **resolves locators** (`ref`, `css=`, `text=`, `role=…[name=…]`, `xpath=`). `parseLocator()` in
  `@tabctl/protocol` parses them.
- **runs the actionability probes** (visible → enabled → stable → receives the click). The service
  worker polls them, because page timers are throttled in background tabs.
- **reads** text, Markdown, HTML, links, forms and structured queries, in chunks.

Password values are masked in the map. Cross-origin iframes are listed but not entered.

## The CLI

`packages/cli` is bundled with esbuild into `dist/tabctl.mjs` plus lazily loaded chunks. The MCP SDK
only loads for `tabctl mcp`, so `tabctl --version` stays well under 80 ms (see
[performance.md](performance.md)). It talks to `ws://` daemons over its own minimal RFC 6455
implementation on `node:net` (the `ws` package is only loaded for `wss://`). Behaviour that the
registry cannot express (reading `--file`, writing screenshots, streaming events, `daemon stop`
waiting for the process) lives in **hooks** (`src/wire/`). CLI-only commands (`launch`, `doctor`,
`config`, `mcp`, …) are classes registered in the composition root.

## Further reading

- [protocol.md](protocol.md): frames, handshake, errors, writing your own client
- [security.md](security.md): what is protected and how
- [development.md](development.md): repo layout, tests, adding a command end to end
- [SPEC.md](../SPEC.md): the full contract
