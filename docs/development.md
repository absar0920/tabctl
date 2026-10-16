# Development

## Setup

```sh
pnpm install
pnpm build            # every package: tsc -b + esbuild bundles (CLI, daemon, extension)
pnpm verify           # lint + typecheck + unit + build + e2e, must stay green
```

Node ≥ 22.12 and pnpm. The workspace is ESM TypeScript with project references (`tsc -b`) and biome
for lint and format.

| Script | What it does |
|---|---|
| `pnpm lint` / `pnpm lint:fix` / `pnpm format` | biome |
| `pnpm typecheck` | `tsc -b` over every package and its `test/` project |
| `pnpm test` | unit tests (vitest) |
| `pnpm test:e2e` | end-to-end tests (`tests/e2e`) |
| `pnpm gen:docs` | regenerates `docs/cli-reference.md` from the registry |
| `pnpm bench [--attach] [--strict]` | latency benchmark (`scripts/bench.mjs`) |
| `pnpm setup:firefox` | installs Firefox without root for launch and e2e |
| `pnpm --filter @tabctl/extension build:dev` | unminified extension build |

Packages export their TypeScript sources under the `@tabctl/source` condition, so vitest and esbuild
use sources directly. `dist/` is for Node.

## Conventions

- **SPEC.md is the contract.** When the implementation forces a change, update SPEC.md in the same
  commit.
- **The registry is the source of truth** for commands. A new command needs a registry entry
  (`packages/protocol/src/registry/commands/*.ts`), a handler (daemon `src/handlers/` or extension
  `src/background/handlers/`) registered in the composition root, unit tests and an e2e test. Then
  run `pnpm gen:docs`. The tool-export snapshots (`packages/protocol/test/__snapshots__`) update with
  `vitest -u` once you have checked the diff.
- **Dependency injection:** services depend on interfaces and tokens, never on concrete classes.
  Each package wires everything in one composition root (`src/container.ts`; the extension's is
  `src/background/container.ts`). The container (`@tabctl/di`) supports singleton, transient and
  scoped lifetimes, factories and disposal, and detects cycles and captive dependencies.
- **Strict TypeScript, no stubs.** Do not weaken a test to make it pass: fix the code.
- **Errors** are `TabctlError(code, message, {hint, data})`, and the hint says what to do next.
- Commit messages describe the behaviour change, and each commit keeps `pnpm verify` green.

## Tests

### Unit (`packages/*/test`)

vitest, with fakes injected through the DI tokens. The extension tests run the whole background on a
`FakeBrowser` (`packages/extension/test/fakes/fake-browser.ts`), an in-memory model of tabs, groups,
storage, navigation events and the debugger. `bootBackground()` in `fakes/helpers.ts` boots the
composition root against it.

### End-to-end (`tests/e2e`)

The harness (`tests/e2e/src/harness/`, wired in `global-setup.ts`):

- rebuilds the packages when a source is newer than the builds (`TABCTL_E2E_BUILD=auto|always|never`);
- serves `tests/e2e/fixtures` plus dynamic routes (`/slow?ms=`, `/redirect?to=`, `/api/data.json`,
  `/files/report.txt`, `/headers`, a strict-CSP `/csp.html`) on a random port;
- starts `tabctld --foreground --port 0` with a temp config dir;
- launches Chrome for Testing (`~/.cache/ms-playwright/chromium-*/chrome-linux64/chrome`, or
  `TABCTL_CHROME`) headless with a copy of `dist/chrome`;
- runs the bundled CLI as a subprocess with `--json`.

Files run serially and share one browser, each file in its own agent group. `firefox.e2e.test.ts`
launches Firefox through `tabctl launch --browser firefox --headless` and is skipped (with a message)
when no Firefox is found. `TABCTL_E2E_KEEP=1` keeps the temp dir. `perf.e2e.test.ts` fails when a
median exceeds its budget × `TABCTL_E2E_PERF_SLACK` (default 1.5).

Every process the harness starts gets its own process group and is killed at teardown. If you start
browsers or daemons by hand while debugging, kill them too.

Run one file:

```sh
pnpm vitest run --config tests/e2e/vitest.config.ts tests/e2e/src/tabs.e2e.test.ts
```

## Debugging the extension

- `tabctl daemon logs -f` follows the daemon log. Start it with `--log-level debug` for more.
- Chromium: `chrome://extensions` → tabctl → *Inspect views: service worker*.
- Firefox: `about:debugging#/runtime/this-firefox` → tabctl → *Inspect*.
- `tabctl doctor` checks the environment end to end.

## Releasing the extension

- Chromium: zip `packages/extension/dist/chrome`.
- Firefox: `pnpm --filter @tabctl/extension lint:firefox` and `package:firefox` (web-ext), then sign
  through AMO.
