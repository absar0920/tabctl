# Changelog

All notable changes to tabctl. The format follows [Keep a Changelog](https://keepachangelog.com/),
and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Element actions (`el.*`) report `count`, the number of elements the locator matched. When the
  locator was ambiguous, a `warning` says that the first visible match was used. `el.drag` reports
  `fromRef`, `toRef`, `fromCount` and `toCount`.
- `tab.navigate`, `tab.back`, `tab.forward` and `tab.reload` share one result,
  `{tabId, url, title, status, navigated, httpStatus?}`. `navigated: false` reports a back/forward
  without a history entry, and `httpStatus` is the main document's HTTP status.
- `daemon.stop` answers with the stopped daemon's `pid`.
- Documentation: getting started, agents (with a system-prompt snippet), extension,
  headless servers, security, architecture, protocol, development and troubleshooting guides.

### Changed

- `networkidle` waits are polled from the service worker against an in-page activity tracker, so
  throttled background tabs no longer delay them past their deadline.
- Registry result strings (and so the exported tool descriptions) match what the handlers return.
  The `tab.pin` description now says that pinning fails on native tab groups.

### Fixed

- `tools --format gemini` no longer declares an `OBJECT` without properties, which Gemini rejects
  for the whole request. Tools without arguments have no `parameters`, script `args` drop the
  object alternative, and `batch` steps may give `params` as a JSON-encoded object string.
- A download from the user's own tab on the same page as an agent tab is no longer attributed to the
  agent (its URL and local path were sent to clients).
- `tabctl mcp` only runs the tools it lists (`daemon_stop` and `events_subscribe` were callable), and a
  cancelled MCP request stops waiting.
- `tabctl daemon stop` with `--daemon-url` reports the pid of the daemon it stopped, and only waits for
  a local process.
- `tabctl daemon logs -n 0` printed the last 64 KiB of the log.
- Untyped CLI values (`js eval`/`js run`/`script exec` args) keep long digit strings and `1e999` as
  strings instead of corrupting them.
- The extension reconnects at once after a ping or handshake timeout, instead of waiting up to a
  minute for the browser's closing handshake on a dead peer.
- Stopping console or network capture while it was starting no longer leaks its debugger hold and
  listeners.

## [0.1.0] (not yet published)

The first complete implementation of [SPEC.md](SPEC.md):

- **Daemon** `tabctld`: WebSocket broker on loopback with token auth, mutual challenge-response
  pairing with extensions, instance routing, timeouts, event fan-out, batch, script library, pid
  lock and log file.
- **CLI** `tabctl`: commands generated from the registry, human/JSON/raw output, exit codes by error
  code, batch from `-e` or stdin, `tabctl launch` for Chromium browsers and Firefox (headless included),
  `doctor`, `config`, shell completion, `tabctl mcp` (MCP stdio server) and `tabctl tools` (OpenAI,
  Anthropic, Gemini, MCP, JSON-schema tool export).
- **Extension** for Chromium browsers and Firefox: native or virtual agent tab groups, CDP and
  scripting drivers, a page agent with refs tagged per document, auto-waiting actions, page reading
  in chunks, JavaScript, screenshots/PDF/MHTML, console and network capture, request blocking,
  cookies and storage, emulation, dialogs, downloads, a pause switch that tears down every agent
  effect, and agent-control checks at every page step.
- **Firefox**: connects over `ws://`, handles Gecko navigation aborts and silent history no-ops, and
  installs without root with `pnpm setup:firefox`.
- **Tests**: unit tests for every package and end-to-end suites against headless Chrome for Testing
  and Firefox.
