# tabctl

Control real browsers (Chrome, Chromium, Edge, Brave, Vivaldi, Opera, Firefox) from the command line,
so that **any AI agent, from any model or provider**, can drive a browser by running shell commands.

- **Real browsers, real sessions.** A small extension runs in your browser (or a headless one on a
  server) and acts on real tabs with your logins, cookies and extensions.
- **Fenced in.** The extension only touches tabs inside the *agent tab groups* it controls. Your own
  tabs stay off-limits, and a popup switch pauses all agent control.
- **Built for LLMs.** `tabctl map` prints a compact outline of the page with refs (`[e3g32] textbox
  "Email"`) that the next command can target. Results are small JSON objects, and errors carry a hint
  and an exit code.
- **Any agent.** Shell agents use the CLI, MCP clients use `tabctl mcp`, and function-calling APIs
  (OpenAI, Anthropic, Gemini, local models) use `tabctl tools --format …`.

```
tabctl (CLI) ──ws──▶ tabctld (daemon on 127.0.0.1) ◀──ws── extension in Chrome / Firefox / …
```

## 60-second quick start

You need Node ≥ 22.12 and pnpm.

```sh
git clone <this repo> tabctl && cd tabctl
pnpm install && pnpm build
ln -s "$PWD/packages/cli/dist/tabctl.mjs" ~/.local/bin/tabctl   # or anywhere on your PATH
npx playwright install chromium   # only if you have no Chrome for Testing/Chromium yet (no root needed)

tabctl launch --headless          # starts the daemon and a headless browser with the extension
                                  # (Chrome for Testing/Chromium; --browser firefox for Firefox)
tabctl open https://example.com   # opens a tab in the agent group
tabctl map --raw                  # e.g. [e1k3f] heading "Example Domain" level=1
                                  #      [e2k3f] link "More information..." -> https://www.iana.org/…
tabctl click e2k3f                # act on a ref from your map (refs differ per page)
tabctl text --raw                 # read the page
```

To use your everyday browser instead, load the extension (`tabctl extension path` prints its folder;
see [docs/extension.md](docs/extension.md)) and paste the pairing token from `~/.config/tabctl/token`
into its options page. `tabctl doctor` checks the whole setup.

Hook it up to an agent:

```sh
claude mcp add tabctl -- tabctl mcp             # MCP clients
tabctl tools --format openai --raw > tools.json # function calling
```

[docs/agents.md](docs/agents.md) has a system-prompt snippet for shell agents.

## Documentation

| | |
|---|---|
| [Getting started](docs/getting-started.md) | install, first session, everyday commands |
| [Agents](docs/agents.md) | the map/act loop, output modes, batch, MCP, tool export, prompt snippet |
| [CLI reference](docs/cli-reference.md) | every command, flag and result (generated) |
| [Extension](docs/extension.md) | installing in each browser, profiles, options, popup |
| [Headless servers](docs/headless-servers.md) | VPS without a display: `tabctl launch`, Firefox, Xvfb, remote access |
| [Security](docs/security.md) | threat model, pairing, scoping, kill switch |
| [Architecture](docs/architecture.md) | daemon, extension, drivers, packages |
| [Protocol](docs/protocol.md) | wire frames, errors, routing, events |
| [Troubleshooting](docs/troubleshooting.md) | common failures and fixes |
| [Development](docs/development.md) | building, testing, conventions |
| [Changelog](CHANGELOG.md) | |

The design contract between the packages is [SPEC.md](SPEC.md).

License: MIT © Justin Rondeau
