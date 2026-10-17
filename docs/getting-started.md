# Getting started

## What you are installing

- **`tabctl`**, the CLI. It starts the daemon by itself the first time you run a command.
- **`tabctld`**, the daemon: a small broker on `127.0.0.1:47321`. Browsers cannot listen on sockets,
  so both the CLI and the extension dial *out* to it.
- **The extension**, an MV3 WebExtension. It runs in each browser you want to drive, connects to the
  daemon and executes commands. It only acts on tabs inside the **agent tab groups** it controls.

[architecture.md](architecture.md) explains how the pieces fit together.

## Install

Requirements: Node ≥ 22.12, pnpm, and a Chromium-based browser ≥ 120 or Firefox ≥ 140.

```sh
git clone <this repo> tabctl && cd tabctl
pnpm install
pnpm build
ln -s "$PWD/packages/cli/dist/tabctl.mjs" ~/.local/bin/tabctl   # any directory on your PATH
tabctl --version
```

The build writes the CLI (`packages/cli/dist/tabctl.mjs`, its lazily loaded chunks and the bundled
daemon `tabctld.mjs`) and the extension (`packages/extension/dist/chrome` and `dist/firefox`).

Shell completion: `tabctl completion bash >> ~/.bashrc` (also `zsh` and `fish`).

## Connect a browser

### Option A: `tabctl launch` (simplest, and the way to go on servers)

```sh
tabctl launch                 # a visible browser (needs a display)
tabctl launch --headless      # no display needed; also the default when there is none
tabctl launch --browser firefox --headless
```

`launch` starts a browser with its own persistent profile (`~/.config/tabctl/profiles/<browser>`),
loads the extension with the pairing token already set, and waits until the extension connects. It
then prints `{pid, instance, …}`, and the browser keeps running after the command exits.

`--browser` picks `chrome` (Chrome for Testing if installed, else Chromium, else Google Chrome),
`chromium`, `edge`, `brave`, `vivaldi`, `opera` or `firefox`. No browser installed yet? Chrome for
Testing needs no root: `npx playwright install chromium`, or
`npx @puppeteer/browsers install chrome@stable --path ~/.cache/puppeteer` (both caches are searched).
For Firefox, `pnpm setup:firefox` downloads one ([firefox.md](firefox.md)).

### Option B: your own browser

Load the unpacked extension (`tabctl extension path` prints its folder), open its options and paste
the pairing token (`cat ~/.config/tabctl/token`). [extension.md](extension.md) has step-by-step
instructions for each browser.

### Check

```sh
tabctl doctor     # node, config dir, token, daemon, each connected browser (probed), builds, binaries, display
tabctl status     # daemon version, pid, port and connected instances
```

```console
$ tabctl status
tabctld 0.1.0  pid 2698298  ws://127.0.0.1:47321  up 13m 25s

ID                                    LABEL          BROWSER                PROFILE  CAPABILITIES
56b9371b-d2fd-46cc-a8ba-fa53d477e965  chromium-56b9  Chromium 156.0.8078.4           debugger,tabGroups,…
```

## A first session

In a terminal, output is human-readable:

```console
$ tabctl open https://example.com
tab 889641874 (current)  complete  Example Domain
https://example.com/
$ tabctl map
# Example Domain — https://example.com/  (viewport 1280x726, scroll 0/824)
[e1sgq] link "Learn more" -> https://iana.org/help/example-domains
$ tabctl click e1sgq
ok e1sgq (cdp)
$ tabctl wait url iana.org
url:      https://www.iana.org/help/example-domains
waitedMs: 1
$ tabctl map --max 5
# Example Domains — https://www.iana.org/help/example-domains  (viewport 1280x726, scroll 0/910)
[e1kra] link "Homepage" -> https://www.iana.org/
[e2kra] link "Domains" -> https://www.iana.org/domains
[e3kra] link "Protocols" -> https://www.iana.org/protocols
[e4kra] link "Numbers" -> https://www.iana.org/numbers
[e5kra] link "About" -> https://www.iana.org/about
… truncated at 5 elements (use --max, --within or --viewport-only)
$ tabctl back
tabId:      889641874
url:        https://example.com/
title:      Example Domain
status:     complete
navigated:  yes
httpStatus: 200
$ tabctl click e1sgq
error: Ref e1sgq is from another page: the tab navigated or reloaded since it was issued (refs on this page end in "gex"). [E_REF_NOT_FOUND]
hint: Run `tabctl map` again to get fresh refs.
$ tabctl text --max-chars 120
This domain is for use in documentation examples without needing permission. This is not a service; avoid relying on it
[characters 0-120 of 916; more with --offset 120]
$ tabctl screenshot
/home/me/screenshot-2026-10-17T00-59-39-829Z.png  (1280x726, 82.3 KB)
```

Things to notice:

- **Refs** (`e1sgq`) are `e<n>` plus a tag of the page that issued them. Your refs will differ, so
  always use the ones from *your* `map`. After a navigation the old refs fail with
  `E_REF_NOT_FOUND` (exit code 6) and never hit an element of the new page.
- A click that navigates returns as soon as the click is done. Wait for the result
  (`wait url`, `wait text`, `wait-for <locator>`) before you map the new page.
- `text`, `md` and `html` read in chunks: continue with `--offset`.

When stdout is not a terminal (a pipe, an agent's shell tool), every command prints one JSON document
instead (`{"ok":true,"result":…}`). `--raw` prints only the value (handy for `map`, `text`, `md`), and
`--json` forces JSON in a terminal.

## Everyday commands

| Task | Command |
|---|---|
| open / navigate | `tabctl open <url>`, `tabctl goto <url> [--wait load\|domcontentloaded\|networkidle\|none]` |
| history | `tabctl back`, `tabctl forward`, `tabctl reload [--hard]` |
| see the page | `tabctl map [--all] [--within <locator>] [--viewport-only] [--max <n>]` |
| read | `tabctl text`, `tabctl md`, `tabctl html <locator>`, `tabctl links`, `tabctl forms`, `tabctl find <text>` |
| act | `tabctl click`, `dblclick`, `hover`, `fill <loc> <value>`, `type [loc] <text>`, `select <loc> <values…>`, `check`, `uncheck`, `upload <loc> <files…>`, `drag <from> <to>` |
| keyboard / mouse | `tabctl press Enter`, `tabctl press Control+A`, `tabctl scroll --to bottom`, `tabctl mouse click 100 200` |
| wait | `tabctl wait text <text>`, `wait url <pattern>`, `wait-for <locator>`, `wait idle`, `sleep <ms>` |
| JavaScript | `tabctl eval "document.title"`, `tabctl js run --file script.js` |
| capture | `tabctl screenshot [path] [--full-page]`, `tabctl pdf`, `tabctl mhtml` |
| devtools | `tabctl console`, `tabctl requests`, `tabctl block <pattern>`, `tabctl cookies`, `tabctl device "iPhone 15"` |
| many steps at once | `tabctl batch -e "goto https://example.com" -e "map"` |

Element arguments are **locators**: a ref from `map` (`e12k3f`), `css=…` (or anything starting with
`#`, `.`, `[`), `text=…`, `role=button[name="Save"]`, or `xpath=…`. Actions wait up to 5 s
(`--timeout-ms`) for the element to be visible, enabled, stable and not covered, and scroll it into
view.

Every command has help: `tabctl help`, `tabctl help el`, `tabctl click --help`.
[cli-reference.md](cli-reference.md) lists everything.

## Tabs and groups

- `tabctl open` creates the agent group when there is none (the extension option *auto-create* is on
  by default). The group is titled `🤖 Agent`.
- Commands without `--tab` act on the group's *current* tab: the last one the agent acted on, or the
  one picked with `tabctl use-tab <id>`.
- To hand a tab you opened yourself to the agent, open the extension popup and choose
  **Add to agent group**, or adopt a whole group with `tabctl group adopt <groupId>`
  (`tabctl group list --all` lists every group).
- `tabctl group release` gives the tabs back (they stay open). `tabctl group close` closes them.

## Several browsers

Each extension install in each browser profile is one **instance**. With several connected, choose
one per command with `--browser <id|label|browser name>` (`-b firefox`), or pin a default with
`tabctl browser use <selector>` (`tabctl browser use auto` clears it). `tabctl browsers` lists them.
Without a choice, a command fails with `E_AMBIGUOUS_BROWSER` and lists the candidates.

## Configuration

Files live in `~/.config/tabctl` (or `$XDG_CONFIG_HOME/tabctl`, or `$TABCTL_CONFIG_DIR`): `token`,
`config.json`, `daemon.pid`, `daemon.log`, `scripts/`, `profiles/` and `logs/`.
`tabctl config get` shows the effective settings, and `tabctl config set <key> <value>` changes one:

```console
$ tabctl config get --json
{"ok":true,"result":{"path":"/home/me/.config/tabctl/config.json","config":{},"effective":{"host":"127.0.0.1","port":47321,"logLevel":"info","requireExtensionToken":true,"insecureRemote":false}}}
```

The environment variables are listed in [headless-servers.md](headless-servers.md#configuration-and-environment).

## Next

- Give it to an agent: [agents.md](agents.md)
- Run it on a server: [headless-servers.md](headless-servers.md)
- Understand what the agent can and cannot reach: [security.md](security.md)
