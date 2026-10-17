# Development

## Setup

```sh
pnpm install
pnpm build            # every package: tsc -b + esbuild bundles (CLI, daemon, extension)
pnpm verify           # lint + typecheck + unit + build + e2e (about 2 minutes), must stay green
```

Node ≥ 22.12 and pnpm. The end-to-end tests need Chrome for Testing
(`npx playwright install chromium`, or `TABCTL_CHROME=/path/to/chrome`). The Firefox suite runs when
a Firefox is found (`pnpm setup:firefox`) and is skipped otherwise.

## Repository layout

```
SPEC.md                    the design contract between the packages (binding)
README.md, CHANGELOG.md, docs/
packages/
  di/                      @tabctl/di: the DI container
  protocol/                @tabctl/protocol: frames, errors, registry, validator, locators, tool export
    src/registry/commands/   one file per command family: the source of truth for every command
    src/registry/cli.ts      CLI-only commands and global flags
    src/reference.ts         renders docs/cli-reference.md
  client/                  @tabctl/client: Node SDK, discovery, autostart
  daemon/                  @tabctl/daemon: tabctld
    src/container.ts         composition root
    src/router.ts, hub.ts    routing, timeouts, handshake
    src/handlers/            daemon-executed commands
  cli/                     @tabctl/cli: tabctl
    src/container.ts         composition root
    src/argv/                argument parsing
    src/wire/                registry commands: params, hooks (files, streams), runner
    src/commands/            CLI-only commands (launch, doctor, mcp, config, …)
    src/output/              JSON, raw and human output
    src/mcp/                 MCP server
  extension/               @tabctl/extension: the MV3 extension
    src/background/          service worker / event page (composition root: container.ts)
    src/page/                page agent (map, refs, locators, probes, reading)
    src/popup/, src/options/ the extension UI
    scripts/                 build, smoke test
tests/e2e/                 end-to-end suites, harness and fixtures
scripts/                   gen-docs.mjs, bench.mjs, setup-firefox.mjs
```

The package READMEs ([client](../packages/client/README.md), [daemon](../packages/daemon/README.md),
[extension](../packages/extension/README.md), [cli](../packages/cli/README.md),
[protocol](../packages/protocol/README.md), [di](../packages/di/README.md)) describe each package in
more detail.

## Scripts

| Script | What it does |
|---|---|
| `pnpm build` | builds every package |
| `pnpm verify` | lint, typecheck, unit tests, build, e2e tests |
| `pnpm lint` / `pnpm lint:fix` / `pnpm format` | biome |
| `pnpm typecheck` | `tsc -b` over every package and its `test/` project (TypeScript 7) |
| `pnpm test` / `pnpm test:watch` | unit tests (vitest, one project per package) |
| `pnpm test:e2e` | end-to-end tests (`tests/e2e`) |
| `pnpm gen:docs` | regenerates `docs/cli-reference.md` from the registry |
| `pnpm bench [--attach] [--strict]` | latency benchmark ([performance.md](performance.md)) |
| `pnpm setup:firefox [--channel esr]` | installs Firefox without root for `launch` and the e2e suite |
| `pnpm --filter @tabctl/extension build:dev` | unminified extension build with source maps |
| `pnpm --filter @tabctl/extension smoke` | extension against a fake daemon in headless Chrome for Testing |
| `pnpm --filter @tabctl/extension lint:firefox` / `package:firefox` | web-ext lint / `.zip` of the Firefox build |

Packages export their TypeScript sources under the `@tabctl/source` export condition, which vitest
and esbuild use, so unit tests never need a prior build. `dist/` is for Node.

## Conventions

- **SPEC.md is the contract.** When the implementation forces a change, update SPEC.md in the same
  commit.
- **The registry is the source of truth** for commands. CLI parsing, help, completion, validation,
  tool export, MCP and the CLI reference all come from it.
- **Dependency injection:** services depend on interfaces and tokens, never on concrete classes.
  Each package wires everything in one composition root (`src/container.ts`; the extension's is
  `src/background/container.ts`). Tests override tokens to inject fakes.
- **Strict TypeScript, no stubs.** Do not weaken a test to make it pass: fix the code.
- **Errors** are `TabctlError(code, message, {hint, data})`. The hint says what to do next.
- **Docs** are part of the change: `pnpm gen:docs` for the reference, the guides in `docs/` by hand.
  A unit test fails when the reference is stale or a relative link in the docs is broken.
- Commit messages describe the behaviour change, and each commit keeps `pnpm verify` green.

## Tests

### Unit (`packages/*/test`)

vitest, with fakes injected through the DI tokens:

- `protocol`: registry invariants (every command documented, positionals valid, tool names unique),
  validator, locator parser, tool-export snapshots (`test/__snapshots__`), the CLI reference
  staleness check and the docs link check.
- `daemon`: router, hub and handlers against fake sockets, plus a real daemon on a random port.
- `cli`: argument parsing, output formatting, hooks, `launch`/`doctor` with fake process runners and
  browser finders, the MCP executor; most tests run `main()` against a real in-process daemon
  (`startEnv()` in `test/helpers.ts`).
- `extension`: the whole background on a `FakeBrowser`
  (`packages/extension/test/fakes/fake-browser.ts`), an in-memory model of tabs, groups, storage,
  navigation events and the debugger. `bootBackground()` in `fakes/helpers.ts` boots the composition
  root against it. A test checks that every extension command in the registry has a handler.

```sh
pnpm test                                  # all
pnpm vitest run --project extension        # one package
pnpm vitest run packages/cli/test/launch.test.ts
```

### End-to-end (`tests/e2e`)

The harness (`tests/e2e/src/harness/`, wired in `src/global-setup.ts`):

- rebuilds the packages when a source is newer than the builds (`TABCTL_E2E_BUILD=auto|always|never`);
- serves `tests/e2e/fixtures` plus dynamic routes (`/slow?ms=`, `/redirect?to=`, `/api/data.json`,
  `/files/report.txt`, `/headers`, a strict-CSP `/csp.html`) on a random port;
- starts `tabctld --foreground --port 0` with a temp config dir;
- launches Chrome for Testing headless with a copy of `dist/chrome` whose `bootstrap.json` points at
  that daemon;
- runs the bundled CLI as a subprocess with `--json`.

Files run serially and share one browser, each in its own agent group. `instances.e2e.test.ts` also
exercises `tabctl launch`, `ui.e2e.test.ts` drives the popup and options pages over CDP,
`streams.e2e.test.ts` covers `events` and `mcp`, `firefox.e2e.test.ts` runs the main families against
headless Firefox (skipped with a message when none is found), and `perf.e2e.test.ts` fails when a
median exceeds its budget × `TABCTL_E2E_PERF_SLACK` (default 1.5). `TABCTL_E2E_KEEP=1` keeps the temp
dir.

```sh
pnpm vitest run --config tests/e2e/vitest.config.ts tests/e2e/src/tabs.e2e.test.ts
```

Every process the harness starts gets its own process group and is killed at teardown. If you start
browsers or daemons by hand while debugging, kill them too (`tabctl daemon stop`, and `kill --
-<pid>` for a browser started by `tabctl launch`).

## Adding a command, end to end

Take `tab.zoom` (`tabctl tab zoom 1.5`) as the model of a small extension command. Every command
touches the same places.

**1. Registry entry** in `packages/protocol/src/registry/commands/<family>.ts`:

```ts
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
```

`defineCommand()` fills in the rest: `executor: 'extension'` (use `'daemon'` for a daemon command),
a `tab` param for tab-scoped commands, the CLI path from the method name (`tab zoom`), and
`tool: true`. Add `aliases` for a shortcut (`[['open']]`), `requires: ['debugger']` when it only
works with CDP, `flags` for CLI-only flags, and `readOnly`/`destructive` hints. The summary,
description and `result` become the help text, the tool description for every LLM format, and the
reference, so write them for a model that has never seen tabctl.

**2. Handler.**

- Extension command: add it to the family's handler class in
  `packages/extension/src/background/handlers/` (or create a class: a token in `HANDLERS` in
  `tokens.ts`, a registration in `container.ts`, and the token in `HANDLER_MODULE_TOKENS`):

  ```ts
  'tab.zoom': async (p: { factor: number }, ctx: HandlerContext) => {
    await this.api.tabs.setZoom(ctx.tabId, p.factor);
    return { factor: await this.api.tabs.getZoom(ctx.tabId) };
  },
  ```

  By the time it runs, the dispatcher has validated the params (with defaults), checked `requires` and
  the pause switch, and resolved `ctx.tabId` to a controlled tab. Use the page agent
  (`PageAgent.call`) for DOM work, `DriverSelector` to choose CDP or scripting,
  `Actionability.wait` for element actions, and `ctx.remainingMs()` / `ctx.signal` for long waits.
  New browser APIs go through `BrowserApi` (`browser/api.ts`) so that `FakeBrowser` can model them.
- Daemon command: add it to a module in `packages/daemon/src/handlers/` (`handlers()` returns
  `{method: (params, ctx) => result}`); `ctx.signal` aborts at the deadline.

**3. CLI behaviour** usually needs nothing: parsing, flags, help and JSON output come from the
registry. Add a human formatter in `packages/cli/src/output/human.ts` if the default rendering is
poor, and a hook in `packages/cli/src/wire/` for anything the registry cannot express (reading a
file, writing a binary result to disk, streaming).

**4. Tests.**

- Unit: the handler against `FakeBrowser` (`packages/extension/test/handlers.test.ts` has
  `tab.zoom`), or the daemon handler against a test daemon. The registry tests check the new entry's
  shape on their own.
- E2E: the command through the real CLI in a real browser (`tests/e2e/src/tabs.e2e.test.ts`
  checks `tab zoom 1.5`, and that `tab zoom 99` fails with `E_INVALID_PARAMS`, exit 2). Add Firefox
  coverage in `firefox.e2e.test.ts` if it behaves differently there.

**5. Generated output.**

```sh
pnpm gen:docs                                       # docs/cli-reference.md
pnpm vitest run --project protocol -u               # tool-export snapshots: review the diff first
```

**6. Docs and contract.** Mention the command where users look for it (a guide in `docs/`, the
README's feature table), list it in SPEC.md §7 if it is part of the contract, and add a CHANGELOG
entry. Then `pnpm verify`.

## Debugging

- `tabctl daemon logs -f` follows the daemon log. `tabctl daemon start --foreground --log-level debug`
  runs the daemon in a terminal.
- `--verbose` (`-v`) adds an error's `data` to the human error output, the stack of unexpected
  errors, and the browser command line `tabctl launch` spawns.
- Chromium: `chrome://extensions` → tabctl → *Inspect views: service worker*. For a browser started
  by `tabctl launch --headless`, add `--arg=--remote-debugging-port=9222` and open
  `chrome://inspect` from a desktop browser through an SSH tunnel.
- Firefox: `about:debugging#/runtime/this-firefox` → tabctl → *Inspect*.
- `tabctl doctor` checks the environment end to end.

## Releasing the extension

- Chromium: zip `packages/extension/dist/chrome`.
- Firefox: `pnpm --filter @tabctl/extension lint:firefox` and `package:firefox` (web-ext), then sign
  through AMO.
