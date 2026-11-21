# Using tabctl from AI agents

tabctl was built so that any agent that can run a shell command, or call a tool, can drive a real
browser. There are three ways in. Pick one per agent:

| Your agent… | Use | Section |
|---|---|---|
| runs shell commands (Claude Code, Codex CLI, Aider, OpenHands, a custom loop) | the `tabctl` CLI | [Shell agents](#shell-agents) |
| speaks MCP (Claude Code, Claude Desktop, Cursor, VS Code, Windsurf, Codex, Gemini CLI, Zed, Cline…) | `tabctl mcp` | [MCP](#mcp) |
| uses function calling through an API (OpenAI, Anthropic, Gemini, local models) | `tabctl tools` | [Tool export](#tool-export) |

All three run the same commands from the same registry, with the same parameters and results.
[cli-reference.md](cli-reference.md) lists every one of them.

Before an agent starts, a browser with the extension must be connected: `tabctl status` lists the
connected instances. On a server, `tabctl launch --headless` starts one (see
[headless-servers.md](headless-servers.md)).

## The loop: map, act, map again

Agents work best with this loop:

1. **Open a tab.** `tabctl open https://example.com` opens a tab in the agent tab group, waits for
   the load and makes it the *current* tab. Commands without `--tab` act on the current tab.
2. **Map the page.** `tabctl map --raw` prints one line per visible interactive or meaningful
   element:
   ```
   # Forms — http://localhost:8765/forms.html  (viewport 1280x760, scroll 0/760)
   [e1g32] heading "Sign up" level=1
   [e2g32] textbox "Full name" value="" required
   [e3g32] textbox "Email" type=email value="pre@example.com"
   [e5g32] combobox "Plan" value="Pro"
   [e6g32] checkbox "I accept the terms" unchecked
   [e10g32] button "Create account"
   ```
   The bracketed part (`e3g32`) is a **ref**: `e<n>` plus a tag of the page that issued it.
3. **Act on refs.** `tabctl fill e3g32 me@example.com`, `tabctl check e6g32`, `tabctl click e10g32`.
   Every action waits up to 5 s for the element to be visible, enabled, stable and not covered,
   and scrolls it into view first.
4. **Map again** after anything that changes the page. Refs expire when the page navigates: an
   old ref fails with `E_REF_NOT_FOUND` (exit code 6) and the hint "Run `tabctl map` again to get
   fresh refs.". It never silently hits a different element.

Read content with `tabctl text --raw` (visible text) or `tabctl md --raw` (Markdown). Both return
chunks: the JSON result has `length`, `offset`, `nextOffset` and `truncated`, and
`--max-chars`/`--offset` select a chunk. Use `tabctl find "Order #"` to locate text (it returns refs),
and `tabctl screenshot page.png` when you need to see the page.

### Locators other than refs

Refs are the most precise. Any element argument also accepts:

| Locator | Matches |
|---|---|
| `css=form .submit`, or any string starting with `#`, `.`, `[` | CSS selector |
| `role=button[name="Save"]` | ARIA role and accessible name (case-insensitive substring; `[name="Save"s]` is exact) |
| `text=Delete` / `text="Delete"` | the *smallest* element whose visible text contains (or, quoted, equals) it |
| `xpath=//td[2]`, or any string starting with `//` | XPath |

Two pitfalls:

- `text=Email` matches the *label* "Email", not its input box: filling it fails with
  `E_ELEMENT_NOT_INTERACTABLE … is not editable`. For form fields use the ref or
  `role=textbox[name="Email"]`.
- When a locator matches several elements, the action uses the first visible one. The result then
  says so:
  ```json
  {"ok":true,"locator":"role=button","ref":"e10g32","count":2,"driver":"cdp",
   "warning":"role=button matched 2 elements; acted on the first visible one. Use a ref from `tabctl map` (or `tabctl find`) to pick a specific one."}
  ```
  Treat a `warning` as a reason to check what happened.

### Navigation results

`goto`, `back`, `forward` and `reload` all return
`{tabId, url, title, status, navigated, httpStatus?}`:

- `navigated: false` means nothing happened. For example, `back` with no history entry.
- `httpStatus` is the HTTP status of the page's main document, when the browser fetched one. A
  404 or 500 page loads like any other page, so check this field before you read the page as
  content:
  ```json
  {"tabId":1085158263,"url":"http://localhost:8765/missing.html","title":"Error response","status":"complete","navigated":true,"httpStatus":404}
  ```

Network failures (DNS, refused connection, bad certificate) fail with `E_NAVIGATION` (exit 8).

## Shell agents

### Output: JSON by default, `--raw` for text

When stdout is not a terminal, which is how agents run commands, every command prints **one JSON
document**:

```json
{"ok":true,"result":{"count":13,"text":"# Forms — http://localhost:8765/forms.html  (viewport 1280x760 …)\n[e1g32] heading \"Sign up\" level=1\n…","url":"…","title":"Forms","viewport":{…},"scroll":{…}}}
```

That is fine for actions, whose results are small objects. For reading commands it wastes tokens:
the page text arrives JSON-escaped (every `"` becomes `\"`, every line break `\n`) next to metadata
the agent rarely needs. **Use `--raw` with `map`, `text`, `md`, `html`, `eval` and `find`.** It prints
the bare value (the `text`/`markdown`/`html`/`value` field, or the only list in the result) with
strings unquoted.

| Mode | When | Output |
|---|---|---|
| `--raw` | given | bare result value |
| `--json` | given, or stdout is not a TTY | `{"ok":true,"result":…}` / `{"ok":false,"error":{code,message,hint?}}` on stdout |
| human | stdout is a TTY | readable text |

With `--raw`, a failure prints `error: <message> [<CODE>]` and a `hint:` line on **stderr**. The
exit code says what kind of failure it was:

| Exit | Meaning | Typical next step |
|---|---|---|
| 0 | success | |
| 2 | bad command, flag or params | read the hint (it suggests the right name) |
| 4 | no browser connected, or ambiguous `--browser` | `tabctl status`; ask the user to run `tabctl launch` |
| 5 | tab or group not under agent control | `tabctl tabs`, `tabctl open <url>` |
| 6 | ref expired, element not found or not interactable | `tabctl map --raw` again; `--force` if covered on purpose |
| 7 | timeout | wait longer (`--timeout-ms`), or check the page |
| 8 | navigation failed | check the URL |
| 9 | page script threw | the error carries the stack |
| 10 | unsupported here (e.g. needs the debugger) | use another command |
| 13 | a JavaScript dialog is open | `tabctl dialog accept` / `dismiss` |

The full table is at the end of [cli-reference.md](cli-reference.md#exit-codes).

### Fewer round trips: batch

`tabctl batch` runs several steps in one call, in order, against the same browser:

```sh
tabctl batch -e "goto https://example.com/login" -e "fill e3g32 me@example.com" -e "press Enter" -e "wait url /dashboard"
```

Or pipe the steps on stdin, as a JSON array, as `{"steps":[…],"stopOnError":false}`, or one step per
line (NDJSON `{method, params}` or a command line):

```sh
printf '%s\n' 'goto https://example.com' 'map --max 50' | tabctl batch
```

The result lists each step and stops at the first failure unless `stopOnError` is false:

```json
{"ok":true,"result":{"results":[
  {"method":"tab.navigate","ok":true,"result":{"tabId":1085158263,"url":"…/forms.html","title":"Forms","status":"complete","navigated":true,"httpStatus":200}},
  {"method":"page.text","ok":true,"result":{"text":"Sign up\n\nFull name\n\nEmail\n\nPas","length":180,"offset":0,"nextOffset":30,"truncated":true}}
],"completed":2,"failed":0}}
```

The exit code is the first failed step's. A ref from a `map` inside a batch cannot be used by a later
step of the same batch (you have not seen it yet), so batch known sequences: navigate, wait, map.

### Discovering commands

- `tabctl help`, `tabctl help <namespace>`, `tabctl <command> --help`
- `tabctl schema el.click` gives the machine-readable spec: parameters, result and examples.

### System-prompt snippet

Paste this into the system prompt of a shell agent, then adjust it:

````text
You can control a real web browser with the `tabctl` command. Rules:
- You may only use tabs in your agent tab group. `tabctl open <url>` opens one there and makes it the
  current tab; later commands act on it (pass `--tab <id>` for another of your tabs, see `tabctl tabs`).
- See the page with `tabctl map --raw`. It prints one line per element, e.g.
  `[e3g32] textbox "Email" value=""`. The bracketed ref (e3g32) is how you target that element.
- Act with refs: `tabctl click e10g32`, `tabctl fill e3g32 "me@example.com"`, `tabctl type e3g32 "text"`,
  `tabctl select e5g32 Pro`, `tabctl check e6g32`, `tabctl press Enter`, `tabctl scroll --to bottom`.
- After a navigation or any big page change, run `tabctl map --raw` again: old refs stop working
  (E_REF_NOT_FOUND). Never guess refs.
- A click that starts a navigation returns before the new page loads: run `tabctl wait url "<part of
  the new URL>"` or `tabctl wait text "<text on the new page>"` before mapping again.
- Read content with `tabctl text --raw` or `tabctl md --raw`. If the result is cut, continue with
  `--offset <n>`. Search with `tabctl find "<text>"`.
- Navigation results include `httpStatus` (a 404 page is an error page, not content) and `navigated`
  (false = nothing happened, e.g. `back` without history).
- If an action result has a `warning`, read it (for example, the locator matched several elements).
- Wait for things with `tabctl wait text "<text>"`, `tabctl wait url "<pattern>"`, `tabctl wait idle`.
- Every command prints JSON unless you pass --raw. A non-zero exit code is a failure; the error
  message and hint say what to do. On E_NO_BROWSER, ask the user to start a browser.
- Do not run `tabctl daemon stop`, `tabctl group close` or `tabctl group release` unless asked.
````

## MCP

`tabctl mcp` is an MCP server on stdio. It exposes every agent-facing command (103 of them) as a
tool. Tool names are the method names with `_` in place of `.` (`tab_open`, `page_map`, `el_click`).
Every client below starts it the same way: command `tabctl`, arguments `["mcp"]`.

Two things to get right in every client:

- **PATH.** GUI apps (Claude Desktop, Cursor, …) often do not see your shell's PATH. Use absolute
  paths: `"command": "/usr/bin/node"` (or wherever `which node` points) and
  `"args": ["/path/to/tabctl/packages/cli/dist/tabctl.mjs", "mcp"]`, or the absolute path of the
  `tabctl` symlink if `node` is on the system PATH.
- **Which browser.** With several browser instances connected, pin one: add `"--browser", "<label>"`
  to the arguments, or set the environment variable `TABCTL_BROWSER`.
- **Several agents, one browser.** Give each MCP server its own named group: add `"--group",
  "<name>"` to the arguments, or set `TABCTL_GROUP`. Each agent then works in its own tab group.

**Claude Code**

```sh
claude mcp add tabctl -- tabctl mcp                       # this project only
claude mcp add -s user tabctl -- tabctl mcp               # every project
claude mcp add -s project tabctl -e TABCTL_BROWSER=work -- tabctl mcp   # shared via .mcp.json
```

The last one writes this `.mcp.json` (Claude Code asks once before it starts a project server):

```json
{
  "mcpServers": {
    "tabctl": {
      "type": "stdio",
      "command": "tabctl",
      "args": ["mcp"],
      "env": { "TABCTL_BROWSER": "work" }
    }
  }
}
```

**Claude Desktop** (`claude_desktop_config.json`: *Settings → Developer → Edit Config*; on macOS
`~/Library/Application Support/Claude/`, on Windows `%APPDATA%\Claude\`):

```json
{
  "mcpServers": {
    "tabctl": {
      "command": "/usr/local/bin/node",
      "args": ["/Users/me/tabctl/packages/cli/dist/tabctl.mjs", "mcp"]
    }
  }
}
```

**Cursor** (`~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project), **Windsurf**
(`~/.codeium/windsurf/mcp_config.json`), **Gemini CLI** (`~/.gemini/settings.json`) and most other
clients use the same `mcpServers` shape:

```json
{
  "mcpServers": {
    "tabctl": { "command": "tabctl", "args": ["mcp"] }
  }
}
```

**VS Code** (GitHub Copilot agent mode, `.vscode/mcp.json`):

```json
{
  "servers": {
    "tabctl": { "type": "stdio", "command": "tabctl", "args": ["mcp"] }
  }
}
```

**Codex CLI** (`~/.codex/config.toml`):

```toml
[mcp_servers.tabctl]
command = "tabctl"
args = ["mcp"]
```

Other clients (Zed, Cline, Continue, LibreChat, …): add a *stdio* server with command `tabctl` and
argument `mcp` in their MCP settings. When the client and the browser are on different machines, run
`tabctl --no-autostart mcp` where the client runs, with `TABCTL_URL` and `TABCTL_TOKEN` pointing at
the daemon through an SSH tunnel ([headless-servers.md](headless-servers.md#remote-access)).

The `claude mcp add` commands and the resulting `.mcp.json` above were checked with Claude Code. The
server itself is covered by an end-to-end test that drives it through the MCP SDK client. The other
file locations follow each client's documentation at the time of writing: if a client has moved its
config file, the server entry stays the same.

What MCP adds on top of the CLI:

- Page text, Markdown, HTML, `page_map` and the accessibility tree are returned verbatim, not as
  JSON. `page_text`/`page_markdown`/`page_html` return at most 40 000 characters per call by
  default; a cut result ends with
  `[truncated: showing characters a-b of n; call again with offset=…]`.
- `capture_screenshot` returns an image, plus a JSON block of metadata.
- PDF, MHTML and HAR files are written to `$TMPDIR/tabctl-mcp/` and their paths are returned.
- Failures are `isError` results: `CODE: message` followed by `hint: …`.
- The server reconnects when the daemon restarts, and a cancelled request stops waiting.
- Only the advertised tools can be called. `daemon.stop`, `events.subscribe` and `tools` are not
  agent tools.

The server's instructions tell the model the map, act, map-again loop. The `batch` tool takes
`{steps: [{method: "tab_navigate", params: {url: "…"}}, {method: "page_map"}], stopOnError?}`.
Steps can use tool names or wire methods. `batch`, `events.subscribe` and `daemon.stop` cannot be
steps.

## Tool export

`tabctl tools` prints tool definitions for function-calling APIs. It answers from the CLI's own
registry, so it needs no daemon. Add `--raw` to get the bare array:

```sh
tabctl tools --format openai --raw > tabctl-tools.json      # [{type:"function", function:{name, description, parameters}}]
tabctl tools --format anthropic --raw > tabctl-tools.json   # [{name, description, input_schema}]
tabctl tools --format gemini --raw > tabctl-tools.json      # [{functionDeclarations:[…]}]
tabctl tools --format mcp --raw                             # MCP tool list
tabctl tools --format json-schema --raw                     # plain JSON schemas (default format)
```

Each description ends with `Returns: …`, the shape of the result. To cut tokens, export only
what the agent needs, by method or by namespace prefix:

```sh
tabctl tools --format openai --raw tab. page. el. input. wait. batch
```

### Executing a tool call

Run the tool name as the command and pass the arguments as JSON:

```sh
tabctl el_click --params '{"locator":"e10g32"}'
tabctl tab_navigate --params '{"url":"https://example.com","wait":"load"}'
```

Send stdout (`{"ok":true,"result":…}` or `{"ok":false,"error":…}`) back as the tool result. For
`page_map`, `page_text` and `page_markdown`, add `--raw` to send the bare text instead. Arguments are
validated (with string-to-number coercion), and an unknown tool fails with `E_UNKNOWN_METHOD` and a
"did you mean" hint.

A minimal Python executor for OpenAI-style tool calls:

```python
import json, subprocess

READS = {"page_map", "page_text", "page_markdown", "page_html"}

def run_tool(name: str, arguments: str) -> str:
    cmd = ["tabctl", name, "--params", arguments or "{}"]
    if name in READS:
        cmd.append("--raw")
    out = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    return out.stdout or out.stderr
```

### Model notes

- **Claude (Anthropic API):** `--format anthropic`. Claude Code and Claude Desktop can use MCP
  instead.
- **GPT (OpenAI API, Responses or Chat Completions):** `--format openai`. The schemas are plain JSON
  Schema objects. If you use strict mode, check that your SDK accepts optional parameters.
- **Gemini:** `--format gemini`. Types are upper-cased (`STRING`, `OBJECT`) and one
  `functionDeclarations` block holds every tool. Gemini rejects an `OBJECT` with no properties, so
  tools without arguments (`daemon_status`, `browser_list`, …) have no `parameters`, `batch` declares
  each step's `params` as a JSON-encoded object string (the daemon decodes it), and the script
  `args` of `js_eval`, `js_run` and `script_exec` take strings, numbers and booleans only (pass an
  object as a JSON string and `JSON.parse` it in the script).
- **Local models (Ollama, llama.cpp, vLLM, LM Studio):** their OpenAI-compatible endpoints take
  `--format openai`. Small models do better with a short tool list, for example
  `tab.open tab.navigate page.map page.text el.click el.fill input.press`. Models without
  function calling can use the CLI as a shell agent with the system-prompt snippet above.

## Best practices

These hold whichever way the agent reaches tabctl.

**The loop.**
- Map, act, map again. Map after every navigation and after actions that change the page (opening a
  dialog, adding rows). Do not map after every keystroke: a ref stays valid as long as its element
  stays in the document, and an element keeps its ref across maps.
- A click that navigates returns as soon as the click is done. Follow it with `wait url`, `wait text`
  or `wait-for <locator>`, then map. `goto` and `open` wait for the load by themselves (`--wait`).
- Never guess refs or reuse refs from an earlier page. On `E_REF_NOT_FOUND`, map again.

**Tokens.**
- Use `--raw` for `map`, `text` and `md` from a shell. MCP already returns them as plain text.
- Narrow the map: `--within <ref|selector>` for one region, `--viewport-only` for what is on screen,
  `--max <n>` to cap it. `map --all` adds text blocks and is much larger; prefer `text` or `md` for
  reading.
- Read long pages in chunks with `--max-chars` and `--offset`, or search with `find "<text>"`, which
  returns refs.
- Export only the tools an agent needs (`tabctl tools … tab. page. el. input. wait. batch`).

**Locators.**
- Refs are the most precise. For a scripted flow that must survive reloads, use `role=` locators:
  `role=textbox[name="Email"]`, `role=button[name="Sign in"s]` (exact).
- `text=` matches the smallest element containing the text, usually a label rather than the input
  next to it. Do not `fill` a `text=` locator.
- Treat a result's `warning` (the locator matched several elements) as a reason to map and use a ref.

**Waits and timeouts.**
- Element actions auto-wait up to 5 s (`--timeout-ms`). Slow pages: raise that, not `--timeout`
  (the whole request's budget, which grows with `--timeout-ms` anyway).
- `wait idle` and `--wait networkidle` never finish on pages with long polling or beacons: prefer
  `wait text`, `wait-for` or `wait url` for the thing you actually need.
- Before an action that opens `confirm()` or `prompt()`, set `dialog policy accept` (or `dismiss`).
  Otherwise page commands fail with `E_DIALOG_OPEN` until `dialog accept` or `dialog dismiss`.

**Screenshots.**
- `map` and `text` are cheaper and more precise than an image. Take a screenshot when layout,
  images or canvas content matter, or to confirm a visual result.
- `screenshot --locator <ref>` captures one element. `--format jpeg --quality 60` makes the file
  much smaller. `--full-page` needs Chromium (the debugger).
- Through MCP, `capture_screenshot` returns an image block the model can see directly. From a shell,
  the agent gets a file path, so pass the file to a vision-capable model.

**Throughput.**
- Batch sequences you already know: `batch -e "goto …" -e "wait text …" -e "map --max 60"` is one
  round trip. Keep decisions (which ref to click) outside the batch.
- Several agents at once: give each one its own named group (`--group <name>` or `TABCTL_GROUP`),
  since commands without `--tab` act on the group's current tab. Each group keeps its own current tab.
  For full separation (cookies, logins) use separate browser instances (`tabctl launch --profile …
  --label …` and `--browser <label>`).

**Checking results.**
- Navigation results carry `httpStatus` (a 404 page is still a page) and `navigated` (false = nothing
  happened).
- Act on exit codes: 4 means no browser (ask the human), 5 means the tab is not the agent's, 6 means
  map again, 7 means wait longer or check the page, 13 means a dialog is open.

**Logins and safety.**
- Use a dedicated profile (what `tabctl launch` gives you) and let a human sign in there once:
  sessions persist in the profile. Do not put tabs with sensitive sessions into an agent group.
- The human can stop everything with **Pause agent control** in the extension popup. Commands then
  fail with `E_PERMISSION`: stop and ask, do not retry in a loop.

## Node SDK

Inside this monorepo, `@tabctl/client` is the SDK the CLI and MCP server use:

```ts
import { connectOrStart } from '@tabctl/client';

const client = await connectOrStart();           // finds (or starts) the local daemon
await client.call('tab.open', { url: 'https://example.com' });
const { text } = await client.call<{ text: string }>('page.map', {});
await client.close();
```

`client.batch(steps)` and `client.subscribe(['tab.'])` (events) are also available.
