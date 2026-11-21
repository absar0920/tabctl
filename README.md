# tabctl

Control real browsers (Chrome, Chromium, Edge, Brave, Vivaldi, Opera, Firefox) from the command line,
so that **any AI agent, from any model or provider**, can drive a browser by running shell commands.

```console
$ tabctl open https://example.com
$ tabctl map --raw
# Example Domain — https://example.com/  (viewport 1280x760, scroll 0/833)
[e1r8r] link "Learn more" -> https://iana.org/help/example-domains
$ tabctl click e1r8r
```

## Why

- **Real browsers, real sessions.** A small extension runs in your browser (or in a headless one on a
  server) and acts on real tabs, with the logins, cookies and extensions of that profile. It does not
  start a separate automation browser that is easy to tell apart from yours.
- **Fenced in.** The extension only touches tabs inside the *agent tab groups* it controls. Your own
  tabs stay off-limits, privileged pages (`chrome:`, extension pages, `file:`) are refused, and the
  popup's **Pause agent control** switch stops everything at once.
- **Built for LLMs.** `tabctl map` prints a compact outline of the page, one line per element, with
  refs (`[e3qdv] textbox "Email"`) that the next command targets. Results are small JSON objects,
  errors carry a hint and a stable exit code, and stale refs fail loudly instead of hitting another
  element.
- **Any agent.** Shell agents use the CLI. MCP clients use `tabctl mcp`. Function-calling APIs
  (OpenAI, Anthropic, Gemini, local models) use `tabctl tools --format …`. All three run the same
  commands.
- **Several browsers at once.** Every extension install (one per browser profile) is an *instance*.
  Address it with `--browser work`, `-b firefox`, or pin a default.
- **Several agents at once.** `--group <name>` (or `TABCTL_GROUP`) gives each agent its own tab group
  and current tab in the same browser.

## How it works

```
 ┌──────────────┐                              ┌────────────────┐                            ┌───────────────────────────┐
 │ tabctl (CLI) │ ─┐                           │    tabctld     │ ◀───────────────────────── │ extension: Chrome "work"  │
 └──────────────┘  │   ws://127.0.0.1:47321    │  (the daemon)  │                            └───────────────────────────┘
 ┌──────────────┐  │   /client                 │                │   ws://127.0.0.1:47321     ┌───────────────────────────┐
 │ tabctl mcp   │ ─┼─────────────────────────▶ │ token auth     │ ◀───────────────────────── │ extension: Firefox        │
 └──────────────┘  │   token in hello,         │ routing        │   /ext, extensions dial    └───────────────────────────┘
 ┌──────────────┐  │   one request per         │ timeouts       │   out, mutual pairing      ┌───────────────────────────┐
 │ your client  │ ─┘   command                 │ batch, events  │   proof                    │ extension: headless CfT   │
 └──────────────┘                              └────────────────┘ ◀───────────────────────── └─────────────┬─────────────┘
                                                                                                          │ acts only on tabs
                                                                                                          ▼ in agent tab groups
```

Extensions cannot listen on sockets, so a small daemon on loopback is the meeting point. The CLI
starts it on demand. [docs/architecture.md](docs/architecture.md) has the details.

## 60-second quick start

Requirements: Node ≥ 22.12 and pnpm. Install once:

```sh
git clone <this repo> tabctl && cd tabctl
pnpm install && pnpm build
ln -s "$PWD/packages/cli/dist/tabctl.mjs" ~/.local/bin/tabctl   # any directory on your PATH
tabctl --version                                                 # 0.1.1
```

### On a desktop (your own browser)

```sh
tabctl status                  # starts the daemon, which creates the pairing token
tabctl extension path          # the folder to load (add --target firefox for Firefox)
cat ~/.config/tabctl/token     # the pairing token
```

1. Open `chrome://extensions` (or `edge://`, `brave://`, `vivaldi://`, `opera://extensions`), turn on
   **Developer mode**, click **Load unpacked** and pick the folder `tabctl extension path` printed.
2. Open the extension's options, paste the token into **Pairing token**, and save. The popup now says
   *Connected*.
3. `tabctl open https://example.com`, then `tabctl map`.

Firefox and the other browsers are covered in [docs/extension.md](docs/extension.md). Prefer a
separate browser that does not touch your everyday profile? Use `tabctl launch` (next section),
which also works with a display.

### On a headless server (VPS, container, CI)

```sh
npx playwright install chromium   # Chrome for Testing, no root needed (skip if you have Chromium)
tabctl launch --headless          # starts the daemon and a headless browser with the extension
tabctl open https://example.com
tabctl map --raw
tabctl text --raw
tabctl screenshot page.png
```

`tabctl launch` finds the browser, gives it its own profile under `~/.config/tabctl/profiles/`,
loads the extension with the pairing token already set, and returns once the extension is
connected. `tabctl launch --browser firefox --headless` does the same with Firefox (`pnpm
setup:firefox` installs one without root). See [docs/headless-servers.md](docs/headless-servers.md).

`tabctl doctor` checks the whole setup:

```console
$ tabctl doctor
✓ node               v22.23.3
✓ config dir         /home/me/.config/tabctl
✓ token              present (/home/me/.config/tabctl/token)
✓ daemon             ws://127.0.0.1:47321 (pid 2698298, v0.1.0)
✓ browsers           1 connected: chromium-56b9 [Chromium 156.0.8078.4, 56b9371b-d2fd-46cc-a8ba-fa53d477e965]
✓ browser chromium-56b9 answers; 1 agent group(s), 1 tab(s)
✓ extension chrome   /home/me/tabctl/packages/extension/dist/chrome (v0.1.0)
✓ extension firefox  /home/me/tabctl/packages/extension/dist/firefox (v0.1.0)
✓ browser binaries   Chrome for Testing (/home/me/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome), Firefox (/home/me/.cache/tabctl/firefox/firefox)
✓ display            no display (headless server): `tabctl launch` runs headless, or start Xvfb and set DISPLAY

Everything looks good.
```

### Hook it up to an agent

```sh
claude mcp add tabctl -- tabctl mcp                 # Claude Code (any MCP client works, see docs/agents.md)
tabctl tools --format openai --raw > tools.json     # function calling: openai | anthropic | gemini | mcp
```

Shell agents need nothing but the CLI and the system-prompt snippet in
[docs/agents.md](docs/agents.md#system-prompt-snippet).

## Features

| Area | Commands (shortcuts) |
|---|---|
| Tabs and groups | `open`, `goto`, `back`, `forward`, `reload`, `tabs`, `use-tab`, `tab close`, `group create/adopt/release/close` |
| Seeing the page | `map` (refs), `text`, `md` (Markdown), `html`, `links`, `forms`, `find`, `query`, `a11y` |
| Acting | `click`, `dblclick`, `hover`, `fill`, `type`, `select`, `check`, `uncheck`, `upload`, `drag`, `press`, `scroll`, `mouse`. Actions auto-wait until the element is visible, enabled, stable and not covered |
| Locators | refs from `map` (`e3qdv`), `css=`, `text=`, `role=button[name="Save"]`, `xpath=` |
| Waiting | `wait text`, `wait url`, `wait-for <locator>`, `wait idle`, `wait function`, `sleep` |
| JavaScript | `eval`, `js run --file`, `js inject` (init scripts), a saved script library (`script save/exec`) |
| Capture | `screenshot` (viewport, full page, element), `pdf`, `mhtml` |
| DevTools | `console`, `requests`, `network har/body`, `block`, `cookies`, `storage`, `device`, `viewport`, `emulate media/geolocation/timezone/offline`, `dialog`, `download` |
| Throughput | `batch` (many steps, one round trip), `events` (NDJSON stream) |
| Agents | `tabctl mcp`, `tabctl tools`, `tabctl schema`, exit codes per error class |
| Operations | `launch` (headless or headed, Chromium or Firefox), `doctor`, `status`, `browsers`, `config`, `daemon start/stop/logs`, shell `completion` |

All 106 commands with flags and results: [docs/cli-reference.md](docs/cli-reference.md).

## Documentation

| Page | |
|---|---|
| [Getting started](docs/getting-started.md) | install, connect a browser, first session, everyday commands |
| [Agents](docs/agents.md) | the map/act loop, shell agents, MCP setup for each client, tool export, prompt snippet, best practices |
| [CLI reference](docs/cli-reference.md) | every command, flag, result and exit code (generated) |
| [Extension](docs/extension.md) | installing in each browser, several profiles and browsers, popup, options, tab groups, kill switch |
| [Firefox](docs/firefox.md) | what differs on Firefox, and installing it without root |
| [Headless servers](docs/headless-servers.md) | VPS without a display, `tabctl launch`, Xvfb, SSH tunnels in both directions |
| [Security](docs/security.md) | threat model, pairing, what the agent can reach, kill switch |
| [Performance](docs/performance.md) | latency numbers and how to measure them |
| [Architecture](docs/architecture.md) | packages, composition roots, request lifecycle, groups, drivers, mapper |
| [Protocol](docs/protocol.md) | wire frames, handshake, errors, writing a client in any language |
| [Troubleshooting](docs/troubleshooting.md) | common failures and fixes |
| [Development](docs/development.md) | repo layout, scripts, tests, adding a command end to end |
| [Changelog](CHANGELOG.md) | |

The design contract between the packages is [SPEC.md](SPEC.md).

License: MIT © Muhammad Absar
