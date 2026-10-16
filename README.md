# tabctl

Control real browsers (Chrome, Chromium, Edge, Brave, Vivaldi, Opera, Firefox) from the command line,
so that **any AI agent, from any model or provider**, can drive a browser by running shell commands.
The browser extension only touches tabs inside the agent tab group(s) it controls.

> Work in progress. The design contract lives in [SPEC.md](SPEC.md); full docs will live in [`docs/`](docs/).

## Layout

| package | purpose |
|---|---|
| `packages/di` | tiny typed DI container |
| `packages/protocol` | wire protocol, error codes, command registry, validator, locator grammar |
| `packages/client` | Node SDK for the daemon |
| `packages/daemon` | `tabctld` broker |
| `packages/cli` | `tabctl` binary (incl. MCP server and tool export) |
| `packages/extension` | MV3 WebExtension for Chromium browsers and Firefox |
| `tests/e2e` | end-to-end tests with headless Chrome for Testing and Firefox |

## Development

```sh
pnpm install
pnpm build && pnpm test && pnpm lint
```

Firefox without root (Linux): `pnpm setup:firefox` installs the latest release into `~/.cache/tabctl/firefox`
(`--channel esr` for ESR), where `tabctl launch --browser firefox --headless` and the Firefox E2E suite find it
(`TABCTL_FIREFOX=<path>` overrides).

License: MIT © Justin Rondeau
