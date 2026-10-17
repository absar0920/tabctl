# @tabctl/cli

`tabctl`, the command-line client: every registry command as a sub-command, plus `launch`, `doctor`,
`config`, `completion`, `mcp` (an MCP stdio server) and `tools` (tool definitions for LLM APIs).
User documentation: [getting started](../../docs/getting-started.md),
[agents](../../docs/agents.md), [CLI reference](../../docs/cli-reference.md).

```sh
pnpm --filter @tabctl/cli build         # tsc -b + esbuild → dist/tabctl.mjs, chunks, dist/tabctld.mjs
node packages/cli/dist/tabctl.mjs --version
pnpm vitest run --project cli           # unit tests (most run main() against a real in-process daemon)
```

## Build output

- `dist/tabctl.mjs`: the executable entry (the package `bin`). `--version` is answered before the
  registry loads.
- content-hashed chunks loaded on demand: the MCP SDK only for `tabctl mcp`, the `ws` package only
  for `wss://` daemons (`ws://` uses a small RFC 6455 client on `node:net`).
- `dist/tabctld.mjs`: the bundled daemon the CLI spawns for autostart and `daemon start`.

## Layout

| Path | Role |
|---|---|
| `src/bin.ts`, `src/main.ts` | entry, version fast path, closed-stdout handling |
| `src/container.ts` | composition root (`@tabctl/di`); tests override its tokens |
| `src/argv/` | argument parser: global flags, command words (`resolveCli()`), positionals, `--flag=value`, `--no-flag`, clustered shorts |
| `src/wire/` | registry commands: params from argv (with coercion), hooks for files (`--file`, screenshot paths), streams (`events -f`), `batch -e`, `daemon stop` |
| `src/output/` | JSON, `--raw` and human output; errors and exit codes |
| `src/commands/` | CLI-only commands: `launch`, `doctor`, `config`, `daemon start/logs`, `mcp`, `help`, `completion`, `extension path` |
| `src/browsers/` | finding browser binaries (Chrome for Testing caches, Chromium, Edge, Brave, Vivaldi, Opera, Firefox, snaps) |
| `src/mcp/` | the MCP server: tool list from the registry, text and image results, files for PDF/MHTML/HAR |
| `src/connector.ts` | daemon discovery and autostart through `@tabctl/client` |
| `src/transport/` | the minimal WebSocket client used for `ws://` daemons |
| `src/help.ts`, `src/completion.ts` | help pages and shell completion, generated from the registry |

## Behaviour

- **Output:** `--raw` > `--json` > JSON when stdout is not a TTY > human. Errors go to stdout as JSON
  in JSON mode, else `error: <message> [<code>]` and `hint:` on stderr.
- **Exit codes** follow the error code (0 success, 2 bad input, 4 browser selection, 5 tab scope,
  6 element, 7 timeout, …); `batch` exits with its first failed step's code, `doctor` with 1 when a
  check fails.
- **Autostart:** commands start a local daemon when none answers, unless `--no-autostart`.
- **Environment:** `TABCTL_URL`, `TABCTL_HOST`, `TABCTL_PORT`, `TABCTL_TOKEN`, `TABCTL_BROWSER`,
  `TABCTL_CONFIG_DIR`, `TABCTL_CHROME`, `TABCTL_FIREFOX`, `TABCTL_EXTENSION_DIR`.
