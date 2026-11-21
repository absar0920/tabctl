# The browser extension

The tabctl extension is an MV3 WebExtension built from `packages/extension`. It comes in two builds
that differ only in their manifest:

| Build | Folder (`tabctl extension path [--target …]`) | Browsers |
|---|---|---|
| `chrome` | `packages/extension/dist/chrome` | Chrome, Chromium, Chrome for Testing, Edge, Brave, Vivaldi, Opera (Chromium ≥ 120) |
| `firefox` | `packages/extension/dist/firefox` | Firefox ≥ 140 |

`TABCTL_EXTENSION_DIR` points the CLI at another build directory (`<dir>/chrome`, `<dir>/firefox`).

The easiest install is `tabctl launch`, which starts a browser with the extension and the pairing
token already set up (see [getting-started.md](getting-started.md)). The steps below put the
extension into a browser you already use.

## Installing

After loading the extension, always do the same last step: open its **options** (the popup's **⚙**
button, or the browser's extension details) and paste the **pairing token**, the
contents of `~/.config/tabctl/token`. The daemon creates the token on its first start, so run
`tabctl status` first if the file is missing. Save, and the popup should say **Connected**.

### Chrome, Chromium, Edge, Brave, Vivaldi, Opera

1. Open the extensions page: `chrome://extensions`, `edge://extensions`, `brave://extensions`,
   `vivaldi://extensions` or `opera://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder printed by `tabctl extension path`.
4. Paste the pairing token in the options.

Branded Google Chrome 137+ ignores the `--load-extension` command-line switch, so `tabctl launch`
prefers Chrome for Testing or Chromium. *Load unpacked* by hand still works in branded Chrome.

The Chromium build can use the `debugger` permission (Chrome DevTools Protocol) for trusted input,
full-page screenshots, PDF, emulation and network bodies. While the debugger is attached, the browser
shows a "being debugged" bar. To avoid it, set **Debugger usage** to `never` in the options: commands
that need the debugger then fail with `E_UNSUPPORTED`.

### Firefox

- **Temporary (until restart):** open `about:debugging#/runtime/this-firefox`, click **Load Temporary
  Add-on…** and pick `manifest.json` in `tabctl extension path --target firefox`.
- **With web-ext:** `npx web-ext run --source-dir "$(tabctl extension path --target firefox)"`. This
  is what `tabctl launch --browser firefox` does, with a dedicated profile.
- **Permanently:** release Firefox only installs signed add-ons. Unsigned builds can be installed
  permanently in Firefox Developer Edition, Nightly or ESR with `xpinstall.signatures.required` set
  to `false` (`pnpm --filter @tabctl/extension package:firefox` builds the `.zip`).

Firefox has no `debugger` API for extensions, so a Firefox instance runs everything through page
scripts and extension APIs. The commands that need the debugger fail there with `E_UNSUPPORTED`:
`capture.pdf`, full-page screenshots, `emulate.*`, `page.accessibility`, `el.upload`,
`network.body`, `network.har` and `dialog.accept`/`dismiss`. `capture.snapshot` (MHTML) also needs
the Chromium-only `pageCapture` API. `tabctl browsers` shows each instance's `capabilities`. The same
limits apply on Chromium with **Debugger usage** set to `never`.

## Agent tab groups in each browser

The extension decides at start-up how to mark the tabs it controls:

- **Native tab groups** where the browser has the `tabGroups` extension API (Chrome, Chromium, Edge,
  Brave, Firefox ≥ 138; `tabctl browsers` lists `tabGroups` among the instance's `capabilities`). The
  agent group is a real, titled and colored group in the tab strip; it is recognised again by its
  title after a browser restart.
- **Virtual groups** everywhere else (browsers whose tab grouping is not exposed to extensions, which
  may include Opera and Vivaldi). The extension keeps the set of agent tabs itself and puts an **AI**
  badge on the toolbar icon while such a tab is active; tabs opened from an agent tab join its group.
  Virtual groups last one browser session: after a restart they are gone (tab ids are reused), so the
  agent creates a new one. The options page shows which kind is in use ("Tab groups: native/virtual").

Either way, the agent can only touch tabs in its groups, and `tabctl group create` / the popup's
*New group* buttons work the same.

## Several profiles and browsers

Every install (one browser profile with the extension) is a separate **instance** with its own id,
and any number of them can be connected to one daemon at the same time: two Chrome profiles, a
Firefox, a headless browser started by `tabctl launch`. To set one up:

- **Another browser:** install the extension there as above.
- **Another profile of the same browser:** switch to that profile and load the extension again. Each
  profile keeps its own settings, so paste the token there too.
- **More launched browsers:** give each one its own profile and label,
  `tabctl launch --headless --profile ~/agent-2 --label second`.

Give each instance a recognisable **instance label** in the options (or `tabctl launch --label …`),
then pick one per command:

```console
$ tabctl browsers
ID                                    LABEL          BROWSER                PROFILE  CAPABILITIES
56b9371b-d2fd-46cc-a8ba-fa53d477e965  chromium-56b9  Chromium 156.0.8078.4           debugger,tabGroups,…
1e862671-771c-4525-8eb7-5dcbfafd589d  tunneled       Chromium 156.0.8078.4           debugger,tabGroups,…
a259f8da-3e90-480e-b1f8-3ebb5b46eb13  xvfb           Chromium 156.0.8078.4           debugger,tabGroups,…
ffcffc37-e805-4dbd-a600-6db1d6ce1f21  ff             Firefox 158.0                   tabGroups,scripting…
$ tabctl tabs
error: 4 browser instances are connected [E_AMBIGUOUS_BROWSER]
hint: Several browsers are connected. Pick one with --browser <id|label|name> or `tabctl browser use`.
```

```sh
tabctl -b ff open https://example.com    # by label
tabctl -b firefox tabs                   # by browser name (must be unique)
tabctl -b 56b9 map                       # by an instance id prefix (4+ characters)
tabctl browser use ff                    # pin a default (persisted in config.json); `auto` clears it
export TABCTL_BROWSER=ff                 # or per shell
```

Selection tries, in order: exact instance id, label, browser name, profile, then an id prefix (all
case-insensitive). With one instance connected it is the default. With several and no pin, a command
without `--browser` fails with `E_AMBIGUOUS_BROWSER` and lists the candidates (`data.candidates` in
JSON). A pinned default that is not connected fails with `E_NO_BROWSER` instead of silently using
another browser.

Each instance has its own agent groups. Agents that share one browser should each use their own
**named group**: `--group <name>` (or `TABCTL_GROUP=<name>`) keeps an agent in the group titled
`🤖 Agent · <name>`, with its own current tab, so agents do not act on each other's tabs. The first
`tabctl open … --group <name>` creates the group.

```sh
TABCTL_GROUP=shop tabctl open https://shop.example   # agent 1
TABCTL_GROUP=zap  tabctl open https://zapier.com     # agent 2, same browser
```

## Options

| Option | Default | Meaning |
|---|---|---|
| Daemon URL | `ws://127.0.0.1:47321/ext` | where to connect (`wss://…` through a TLS proxy, see [security.md](security.md)) |
| Pairing token | (empty) | the daemon's token. Required unless the daemon sets `requireExtensionToken: false` |
| Instance label | browser name + id, e.g. `chromium-56b9` | name for `--browser` |
| Default group title / color | `🤖 Agent` / purple | used when a group is created |
| Auto-create group | on | `tab open` creates a group when none exists |
| Debugger usage | `auto` | `auto`: use CDP when a command benefits; `always`: prefer it for everything; `never`: scripting only |
| Allow JavaScript evaluation | on | off: `eval`, `js run`, `js inject`, `script exec` and `wait function` fail with `E_PERMISSION` (the popup shows a banner). Scripts already injected with `js inject` stay until `js uninject` or the tab closes |

## The popup

The popup shows the instance label and browser, the connection state, the current tab's status and
the agent groups:

- **Connection.** *Connected* (with the daemon URL and version), *Connecting…*, *Daemon not
  reachable, retrying in Ns* (with the last error, e.g. a refused pairing), or *Stopped*. A
  connection to a daemon that did not have to prove the pairing token (no token set, and the daemon
  allows that) adds **unverified daemon: no pairing token**.
- **This tab.** *Controlled by the agent (group "…")* or *Not controlled: the agent cannot touch this
  tab*, with **Add to agent group** / **Remove from agent group**.
- **Agent groups.** Each group with its color and tab count (*(virtual)* for virtual groups), and the
  buttons **New group from this tab**, **New group + tab** and **Release group**.
- **Pause agent control** / **Resume agent control**: the kill switch (below).
- **Reconnect** forces a new connection attempt at once, and **⚙** opens the options.

## The kill switch

**Pause agent control** in the popup stops the agent at once, without disconnecting:

- every new command fails with `E_PERMISSION` (hint: resume in the popup);
- commands already running are answered with `E_PERMISSION` immediately and stop at their next page
  step;
- everything the agent left behind is torn down: injected scripts (`js inject`), dialog policies,
  console and network capture, request blocking, emulation overrides and geolocation grants, and
  every debugger session (so the "is being debugged" bar disappears).

The popup shows *Agent control is paused. Commands are rejected.* while paused. **Resume agent
control** lets commands in again, but restores none of the torn-down state. To end control of the
tabs instead, use **Release group**: the tabs stay open and are yours again.

## What the extension may touch

Only tabs inside its controlled groups. Commands on other tabs fail with `E_TAB_NOT_CONTROLLED`.
Extension pages and browser-internal URLs (`chrome:`, `about:config`, `file:`…) are never agent
territory. [security.md](security.md) has the details.
