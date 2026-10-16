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

After loading the extension, always do the same last step: open its **options** (popup ⚙, or the
browser's extension details) and paste the **pairing token**, the contents of
`~/.config/tabctl/token`. The daemon creates the token on its first start, so run `tabctl status`
first if the file is missing. Save, and the popup should say *connected*.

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

## Several profiles and browsers

Every install (one browser profile with the extension) is a separate **instance** with its own id.
Give each one a recognisable **instance label** in the options (or `tabctl launch --label work`).
Then:

```sh
tabctl browsers                          # instanceId, label, browser, profile, capabilities
tabctl -b work open https://example.com  # by label
tabctl -b firefox tabs                   # by browser name
tabctl browser use work                  # pin a default (persisted in config.json); `auto` clears it
```

With one instance connected, it is the default. With several and no pin, a command without `--browser`
fails with `E_AMBIGUOUS_BROWSER` and lists the candidates.

## Options

| Option | Default | Meaning |
|---|---|---|
| Daemon URL | `ws://127.0.0.1:47321/ext` | where to connect (`wss://…` through a TLS proxy, see [security.md](security.md)) |
| Pairing token | (empty) | the daemon's token. Required unless the daemon sets `requireExtensionToken: false` |
| Instance label | browser name | name for `--browser` |
| Default group title / color | `🤖 Agent` / purple | used when a group is created |
| Auto-create group | on | `tab open` creates a group when none exists |
| Debugger usage | `auto` | `auto`: use CDP when a command benefits; `always`: prefer it for everything; `never`: scripting only |

## The popup

The popup shows the connection state, instance label and the agent groups. It offers:

- **Add to agent group** / **Remove from agent group** for the current tab
- **New group from this tab** / **New group + tab**, and **Release group**
- **Pause agent control**: the kill switch. While paused, every command fails with `E_PERMISSION`,
  running commands stop, and everything the agent set up (injected scripts, dialog policies,
  captures, request blocking, emulation, debugger sessions) is torn down
- **Reconnect**

## What the extension may touch

Only tabs inside its controlled groups. Commands on other tabs fail with `E_TAB_NOT_CONTROLLED`.
Extension pages and browser-internal URLs (`chrome:`, `about:config`, `file:`…) are never agent
territory. [security.md](security.md) has the details.
