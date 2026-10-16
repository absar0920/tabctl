# @tabctl/extension

The tabctl browser extension (Manifest V3). It connects out to the tabctl daemon over WebSocket and runs
commands, but only on tabs inside **agent tab groups**. One codebase is built for two targets:

| target | browsers | manifest differences |
|---|---|---|
| `dist/chrome` | Chrome, Chromium, Edge, Brave, Vivaldi, Opera | `background.service_worker`, `debugger` + `pageCapture` + `contentSettings` permissions |
| `dist/firefox` | Firefox ≥ 140 (and forks) | `background.scripts`, `browser_specific_settings.gecko` (`tabctl@tabctl.dev`) |

## Build and test

```sh
pnpm --filter @tabctl/extension build          # tsc -b + esbuild → dist/chrome, dist/firefox (≈250 ms)
pnpm --filter @tabctl/extension build:dev      # unminified, inline source maps
pnpm vitest run --project extension            # unit tests (fake browser API, no browser needed)
pnpm --filter @tabctl/extension smoke          # real headless Chrome for Testing against a fake daemon
pnpm --filter @tabctl/extension lint:firefox   # web-ext lint of dist/firefox
```

`scripts/smoke.mjs` starts a fixture HTTP server and a minimal WebSocket endpoint on a random port. It
then launches Chrome for Testing (`--headless=new --load-extension`; `TABCTL_CHROME` overrides the
binary). It points the extension at that port by writing `settings` into `chrome.storage.local` from the
extension's service-worker DevTools target. Finally it checks the `hello` frame and runs every `group.*`
and `tab.*` command, including the error paths, then every page-level family against the fixtures of
`scripts/smoke-fixtures.mjs` (checks in `scripts/smoke-pages.mjs`): map (shadow DOM, iframe, hidden
content), reading, CDP and synthetic interaction, waits, eval/inject, screenshots/PDF/MHTML,
console/network/HAR/blocking, cookies/storage, emulation, dialogs, downloads, and the `page.map`
performance budget on a ~6 000-node page. E2E tests can point the extension at a daemon on a random
port the same way.

## Layout

```
src/page/                  page agent bundle (page-agent.js), injected into the isolated world on demand
  protocol.ts              op contract shared with the background (AgentOps)
  index.ts / ops.ts        install guard + op table bound to the document's RefStore
  dom.ts, aria.ts          composed-tree walk, visibility, geometry; roles and accessible names
  refs.ts, locate.ts       WeakRef ref store; ref/css/text/role/xpath locators
  map.ts, format.ts        the mapper and its text formatter
  read.ts, markdown.ts     text/html/markdown/links/forms/find/query/info
  actions.ts, storage.ts   actionability probe, synthetic input, values, web storage
src/background/            service worker / event page (one DI container)
  index.ts                 entry: environment detection, sync MV3 listeners, boot
  container.ts             composition root (every service is wired here)
  tokens.ts                DI tokens
  browser/api.ts           typed view of chrome.* / browser.* (fakeable)
  env/                     browser + capability detection, InstanceInfo (persisted instanceId)
  connection/              WebSocket client (hello/welcome, back-off + jitter, 20 s ping), alarm watchdog
  dispatch/                dispatcher (validation, capabilities, pause, tab guard), handler registry, error mapping
  groups/                  GroupProvider: NativeGroupProvider, VirtualGroupProvider, shared GroupModel
  tabs/                    TabGuard, navigation/load-state waiter, URL patterns, TabInfo
  drivers/                 Driver interface, CdpDriver (+ DebuggerSessions), ScriptingDriver, DriverSelector
  page/                    PageAgent (inject + call the page agent), Actionability (auto-wait loop)
  devtools/                console/network (+ HAR), blocking (DNR), emulation, dialogs, downloads,
                           init scripts, CDP domain ref-counting, per-navigation main-world scripts
  capture/                 image sizes, paper formats
  handlers/                command handler modules, one per family (group, tab, page, el, input,
                           wait, js, capture, console, network, cookies+storage, emulate, dialog, download)
  events.ts                browser changes → protocol events (EVENTS)
  ui/bridge.ts             popup/options ↔ background messages
src/popup, src/options     plain TS + CSS pages (status, group actions, pause; all settings)
src/shared                 settings model/store, UI messages, logger, emitter
```

## Adding commands (handler modules)

Every command whose registry entry says `executor: 'extension'` is served by a handler. Handlers are
grouped into one class per command family:

```ts
// src/background/handlers/page.ts (excerpt)
export class PageHandlers implements HandlerModule {
  constructor(private readonly agent: PageAgent, private readonly drivers: DriverSelector) {}

  readonly handlers = defineHandlers({
    'page.info': (_p: unknown, ctx: HandlerContext) => this.agent.call(ctx.tabId, 'info', {}),
  });
}
```

To add a family:

1. Add a token to `HANDLERS` in `tokens.ts`.
2. Register the class in `container.ts`.
3. Append the token to `HANDLER_MODULE_TOKENS`.

Before a handler runs, the dispatcher has already done the following:

- Looked up the command.
- Validated the params and applied registry defaults.
- Checked the `requires` capabilities, including the `debugger: never` option.
- Rejected the call if the user paused agent control.
- For tab-scoped commands, resolved `ctx.tabId` through the TabGuard, so the tab is controlled and is
  now current.

Handlers can throw `TabctlError`. Browser errors are mapped to error codes automatically (see
`dispatch/errors.ts`). Long waits should use `ctx.remainingMs()`, so a response always arrives before
the daemon's timeout.

Use `DriverSelector.select('required' | 'preferred' | 'none')` to choose between CDP and scripting
(`requireCdp()` for raw CDP access). DOM work goes through the page agent: add an op to `AgentOps`
(`src/page/protocol.ts`) and implement it in `src/page/ops.ts`; `PageAgent.call(tabId, op, args)`
injects the agent on first use per document. `PageScripts.run(tabId, fn, args, { world })` runs a
self-contained function instead (main-world hooks). Element actions wait with
`Actionability.wait(tabId, locator, requirements)`.

## Behaviour notes

- **Native groups** carry ownership in `storage.local` (`groups.native`). After a browser restart they
  are recovered by title, and released groups are never re-adopted. The current tab and the
  most-recently-used group live in `storage.session`, so they survive service-worker restarts.
- **Pinning:** browsers never keep pinned tabs inside a group, so `tab.pin` is refused for native
  groups.
- **History:** `tab.back`/`tab.forward` fall back to the page's own history when Chromium refuses
  `tabs.goBack`. Chromium skips entries created without a user gesture.
- **`networkidle`:** the load event, then 500 ms without a new resource-timing entry.
- **Evaluation without CDP:** `ScriptingDriver.evaluate` uses `new Function` in the page. Strict page
  CSPs block it. Chromium with the debugger enabled is not affected. The same applies to `js.inject`
  and the console/dialog hooks used without the debugger.
- **Performance:** the page agent is injected once per document; the mapper reads computed style once
  per element and layout only for collected elements (~60 ms round trip for a 6 000-node page in the
  smoke test). Auto-wait polls from the service worker because page timers are throttled in
  background tabs.
- **Debugger holds:** console/network capture, emulation, dialog policies and init scripts keep the
  debugger attached (the "debugging this browser" banner in headful Chrome) until stopped/reset.
