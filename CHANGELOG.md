# Changelog

All notable changes to tabctl. The format follows [Keep a Changelog](https://keepachangelog.com/),
and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **File upload without the debugger.** `tabctl upload` works in Firefox (and with the debugger off):
  the daemon reads the files (up to 32 MiB together) and the page sets them on the input, firing
  `input` and `change`. Missing or relative paths fail with `E_INVALID_PARAMS` before the browser is
  involved. The request frame has a new optional `files` field (daemon → extension).
- In Firefox, `eval` of a plain property path (`ytInitialData.contents`, `document.title`) works on
  pages whose CSP forbids eval.

### Fixed

- Brave/Chrome: a page with a frame of another extension (password manager, wallet) made commands fail
  at random with `E_PERMISSION` "Cannot access a chrome-extension:// URL of different extension". tabctl
  now falls back to page scripts for that tab, and debugger-only commands explain the cause.
- A navigation whose page never fires `load` (heavy apps) returns with a `warning` once the DOM is ready,
  instead of `E_TIMEOUT`. The timeout hint suggests `--wait domcontentloaded`.
- "Frame with ID 0 is showing error page" is `E_NAVIGATION` with a hint (the site refused the request or
  failed to load), not `E_INTERNAL`.
- Firefox: numeric navigation errors are named (`NS_ERROR_UNKNOWN_HOST`, ...), and NS_ERROR_ABORT from a
  redirect no longer fails the navigation. "Illegal URL" (e.g. `data:` URLs) is `E_PERMISSION` with a hint.

## [0.1.1] - 2026-11-21

### Added

- **Named agent groups.** `--group <name>` (or `TABCTL_GROUP`) keeps a command in the agent group
  titled `🤖 Agent · <name>`, with its own current tab and tab list, so several agents can share one
  browser without acting on each other's tabs. `tabctl open` creates the group; `tabctl mcp --group`
  applies it to a whole MCP session. The request frame has a new optional `group` field.
- **Allow JavaScript evaluation** option (on by default). Off: `eval`, `js run`, `js inject`,
  `script exec` and `wait function` fail with `E_PERMISSION`, and the popup says so.

### Fixed

- A click that navigates the page while it is being sent no longer fails with `E_INTERNAL`
  ("Detached while handling command"): it succeeds with `navigated: true`.
- The Firefox build is desktop only (no `gecko_android`): the extension needs the daemon on the same
  machine.
- Tests that only hold on Linux are skipped elsewhere, and a test server no longer crashes with EPIPE
  on macOS.

### Changed

- Author and copyright: Muhammad Absar.

## [0.1.0] - 2026-11-21 (submitted to addons.mozilla.org)

The first release: a complete implementation of [SPEC.md](SPEC.md). Control real browsers from the
command line, built for AI agents.

### Daemon (`tabctld`)

- WebSocket broker on `127.0.0.1:47321`, started on demand by the CLI. Browsers dial out to it, so
  any number of browser instances (profiles, browsers, headless or not) can be connected at once.
- Client authentication with a token file (`~/.config/tabctl/token`, 0600). Extensions pair through
  a mutual HMAC challenge-response, so the token never crosses the wire and neither side talks to
  an impostor. Web origins are refused. A non-loopback bind needs `--insecure-remote`; SSH tunnels
  and TLS proxies are the supported remote paths.
- Routing by instance id, label, browser name, profile or id prefix, with a pinnable default
  (`browser use`). Params are validated against the registry with defaults applied. Every request
  gets exactly one response: `E_TIMEOUT` at the deadline, `E_BROWSER_DISCONNECTED` when a browser
  goes away. A freshly started daemon holds requests for up to 8 s while browsers reconnect.
- Daemon-side commands: status, browser list/use, event fan-out (`events`), `batch` (many steps, one
  round trip), a script library (`script save/list/get/delete/exec`), `wait.time`, `schema`, `tools`.
- Pid lock (one daemon per config dir, stale files taken over safely), JSON-lines log with rotation.

### CLI (`tabctl`)

- 106 commands generated from one registry, with shortcuts (`open`, `goto`, `map`, `click`, `fill`,
  `text`, `md`, `screenshot`, …), `--kebab-case` flags for every param, positionals, `--params` JSON,
  "did you mean" hints, per-namespace help and shell completion (bash, zsh, fish).
- Output: human text in a terminal, one JSON document when piped, `--raw` for the bare value. Exit
  codes per error class (2 bad input … 13 dialog open).
- `tabctl launch`: starts Chrome for Testing, Chromium, Edge, Brave, Vivaldi, Opera or Firefox with
  the extension and the pairing token, headless or headed, in a persistent profile; headless by
  itself on a machine without a display; handles snap browsers, busy profiles, sandbox-less
  machines and rebuilt extensions; points the extension at the URL the CLI used, so a desktop
  browser can join a server's daemon through an SSH tunnel.
- `tabctl doctor` (probes every connected browser), `tabctl config`, `tabctl daemon start/stop/logs`,
  `tabctl extension path`.
- `tabctl mcp`: an MCP stdio server with 103 tools, text results returned verbatim, screenshots as
  images, chunked page reads, reconnection after daemon restarts.
- `tabctl tools --format openai|anthropic|gemini|mcp|json-schema`: tool definitions for any
  function-calling API, filterable by method or namespace.
- Fast: `tabctl --version` in about 45 ms and a warm `tabctl tab list` in under 90 ms on a small
  VPS ([docs/performance.md](docs/performance.md)).

### Extension (Chromium ≥ 120, Firefox ≥ 140)

- Acts only on tabs inside agent tab groups: native tab groups where the browser has the API,
  virtual groups (with an "AI" badge) elsewhere. Agent control is checked at every page step, not
  only at dispatch. Privileged pages (`chrome:`, extension pages, `file:`, `about:config`) are never
  agent territory.
- A popup with connection state, group actions and **Pause agent control**, a kill switch that
  rejects commands, stops running ones and tears down everything the agent set up. An options page
  for the daemon URL, pairing token, label, group defaults and debugger usage. Both show when a
  daemon was not verified (no pairing token).
- Two drivers: CDP (`chrome.debugger`, Chromium) for trusted input, full-page screenshots, PDF,
  emulation, network bodies and dialogs; scripting for everything else and for Firefox.
- The page agent: `map` with refs tagged per document (a stale ref fails, it never hits another
  element), locators (`css=`, `text=`, `role=…[name=…]`, `xpath=`), auto-waiting actions with
  hit-testing, shadow DOM and same-origin iframes, chunked text/Markdown/HTML reading, links, forms,
  find and structured queries.
- Element actions report how many elements the locator matched and warn when it was ambiguous.
  Navigation commands report `navigated` and the document's `httpStatus`.
- JavaScript (`eval`, `run`, persistent `inject`), screenshots, PDF, MHTML, console and network
  capture with HAR export and response bodies, request blocking, cookies and web storage scoped to
  the agent's sites, device/viewport/media/geolocation/timezone/offline emulation, dialog policies,
  and downloads (only the agent's own).

### Documentation and tests

- README, getting started, agents (map/act loop, MCP setup for each client, tool export, prompt
  snippet, best practices), extension, Firefox, headless servers (Xvfb, SSH tunnels in both
  directions), security, performance, architecture, protocol (with a standard-library Python
  client), troubleshooting and development guides. The CLI reference is generated from the
  registry, and a test checks every relative link in the docs.
- Unit tests for every package, and end-to-end suites that drive the real CLI and daemon against
  headless Chrome for Testing and Firefox, including the popup and options pages.
- `pnpm bench` latency benchmark, `pnpm setup:firefox` (Firefox without root).
