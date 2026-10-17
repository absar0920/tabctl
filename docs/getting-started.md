# Getting started

## What you are installing

- **`tabctl`**, the CLI. It starts the daemon on its own the first time you run a command.
- **`tabctld`**, the daemon. It is a small broker on `127.0.0.1:47321`. Browsers cannot listen on
  sockets, so both the CLI and the extension dial *out* to it.
- **The extension**, an MV3 WebExtension. It runs in each browser you want to drive, connects to the
  daemon and executes commands. It only acts on tabs inside the **agent tab groups** it controls.

[architecture.md](architecture.md) explains how the pieces fit together.

## Install

Requirements: Node ≥ 22.12, pnpm, and a Chromium-based browser ≥ 120 or Firefox ≥ 140.

```sh
git clone <this repo> tabctl && cd tabctl
pnpm install
pnpm build
ln -s "$PWD/packages/cli/dist/tabctl.mjs" ~/.local/bin/tabctl
tabctl --version
```

The build writes the CLI (`packages/cli/dist/tabctl.mjs` plus its chunks and `tabctld.mjs`) and the
extension (`packages/extension/dist/chrome` and `dist/firefox`).

Shell completion: `tabctl completion bash >> ~/.bashrc` (also `zsh`, `fish`).

## Connect a browser

### Option A: `tabctl launch` (simplest, and needed on servers)

```sh
tabctl launch                 # a visible browser (needs a display)
tabctl launch --headless      # no display needed
tabctl launch --browser firefox --headless
```

`launch` starts a browser with its own persistent profile (`~/.config/tabctl/profiles/<browser>`),
loads the extension with the pairing token already set, and waits until the extension connects. It
then prints `{pid, instance, …}`, and the browser keeps running after the command exits.
`--browser` picks `chrome` (Chrome for Testing if installed, else Chromium, else Google Chrome),
`chromium`, `edge`, `brave`, `vivaldi`, `opera` or `firefox`. No browser installed yet? Chrome for
Testing needs no root: `npx playwright install chromium` or
`npx @puppeteer/browsers install chrome@stable --path ~/.cache/puppeteer` (both locations are searched).
Firefox: `pnpm setup:firefox` downloads it (see [headless-servers.md](headless-servers.md)).

### Option B: your own browser

Load the unpacked extension (`tabctl extension path`), open its options and paste the pairing token
(`cat ~/.config/tabctl/token`). Step-by-step instructions for each browser are in
[extension.md](extension.md).

### Check

```sh
tabctl doctor     # node, config dir, token, daemon, connected browsers (probed), extension builds, binaries
tabctl status     # daemon version, pid, port and connected instances
```

## A first session

```sh
tabctl open https://example.com      # new tab in the agent group (the group is created if needed)
tabctl map                           # interactive elements with refs
tabctl click e2k3f                   # use a ref from *your* map output
tabctl back
tabctl text                          # visible text
tabctl screenshot                    # ./screenshot-<timestamp>.png
tabctl tabs                          # your agent tabs
```

In a terminal, output is human-readable. When stdout is a pipe, it is one JSON document per command
(`{"ok":true,"result":…}`). `--raw` prints only the value (handy for `map`, `text`, `md`), and
`--json` forces JSON.

## Everyday commands

| Task | Command |
|---|---|
| open / navigate | `tabctl open <url>`, `tabctl goto <url> [--wait load\|domcontentloaded\|networkidle\|none]` |
| history | `tabctl back`, `tabctl forward`, `tabctl reload [--hard]` |
| see the page | `tabctl map [--all] [--within <locator>] [--viewport-only]` |
| read | `tabctl text`, `tabctl md`, `tabctl html <locator>`, `tabctl links`, `tabctl forms`, `tabctl find <text>` |
| act | `tabctl click`, `dblclick`, `hover`, `fill <loc> <value>`, `type [loc] <text>`, `select <loc> <values…>`, `check`, `uncheck`, `upload <loc> <files…>`, `drag <from> <to>` |
| keyboard / mouse | `tabctl press Enter`, `tabctl press Control+A`, `tabctl scroll --to bottom`, `tabctl mouse click 100 200` |
| wait | `tabctl wait text <text>`, `wait url <pattern>`, `wait-for <locator>`, `wait idle`, `sleep <ms>` |
| JavaScript | `tabctl eval "document.title"`, `tabctl js run --file script.js` |
| capture | `tabctl screenshot [path] [--full-page]`, `tabctl pdf`, `tabctl mhtml` |
| devtools | `tabctl console`, `tabctl requests`, `tabctl block <pattern>`, `tabctl cookies`, `tabctl device "iPhone 15"` |
| many steps at once | `tabctl batch -e "goto https://x" -e "map"` |

Element arguments are **locators**: a ref from `map` (`e12k3f`), `css=…` (or anything starting with
`#`, `.`, `[`), `text=…`, `role=button[name="Save"]`, or `xpath=…`. Actions wait up to 5 s
(`--timeout-ms`) for the element to be visible, enabled, stable and not covered.

Every command has help: `tabctl help`, `tabctl help el`, `tabctl click --help`.
[cli-reference.md](cli-reference.md) lists everything.

## Tabs and groups

- `tabctl open` creates the agent group automatically when there is none (the extension option
  "auto-create" is on by default). The group is titled `🤖 Agent`.
- Commands without `--tab` act on the group's *current* tab: the last one the agent acted on, or the
  one picked with `tabctl use-tab <id>`.
- To hand a tab you opened yourself to the agent, open the extension popup and choose
  *Add to agent group*, or adopt a whole group with `tabctl group adopt <groupId>`
  (`tabctl group list --all` lists every group).
- `tabctl group release` gives the tabs back (they stay open). `tabctl group close` closes them.

## Several browsers

Each extension install in each browser profile is one **instance**. With several connected, choose
one per command with `--browser <id|label|browser name>` (e.g. `-b firefox`), or pin a default with
`tabctl browser use <selector>`. `tabctl browsers` lists them.

## Next

- Give it to an agent: [agents.md](agents.md)
- Run it on a server: [headless-servers.md](headless-servers.md)
- Understand what the agent can and cannot reach: [security.md](security.md)
