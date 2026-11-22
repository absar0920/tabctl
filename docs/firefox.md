# Firefox

tabctl supports Firefox ≥ 140 with the same extension code as Chromium, built with a Firefox
manifest (`packages/extension/dist/firefox`). Most commands behave the same. The differences come
from one fact: **Firefox gives extensions no debugger (CDP) API**, so a Firefox instance runs
everything through page scripts and WebExtension APIs (the *scripting* driver).

## Installing Firefox (no root)

```console
$ pnpm setup:firefox
Firefox release: 158.0 (https://download-installer.cdn.mozilla.net/pub/firefox/releases/158.0/linux-x86_64/en-US/firefox-158.0.tar.xz)
already installed: /home/me/.cache/tabctl/firefox/firefox (158.0); use --force to reinstall.
verified: headless Firefox starts.

Ready. `tabctl launch --browser firefox [--headless]` and the Firefox E2E suite find it automatically
(TABCTL_FIREFOX=<path> overrides).
```

The script downloads the official Linux build (x86_64 or aarch64) into
`$XDG_CACHE_HOME/tabctl/firefox` (default `~/.cache/tabctl/firefox`), unpacks it next to the old
install and swaps it in only when complete. It checks the install with one headless start and names
missing shared libraries if that fails. Options: `--channel esr`, `--dir <path>`, `--force`,
`--no-verify`.

`tabctl launch --browser firefox` looks for Firefox in `TABCTL_FIREFOX`, then that cache directory,
then on PATH and in standard locations.

## Launching

```sh
tabctl launch --browser firefox --headless --label ff
tabctl -b ff open https://example.com
```

`launch` runs Firefox through `web-ext run` (from the repository's dependencies, or on PATH), with a
persistent profile in `~/.config/tabctl/profiles/firefox` and `MOZ_HEADLESS=1` when headless. Before
each start it deletes the profile's cached add-on manifest (`startupCache/webext.sc.lz4`), so a
rebuilt extension is picked up. A headless Firefox has a viewport of about 1366x682.

To load the extension into a Firefox you already use, see [extension.md](extension.md#firefox):
`about:debugging` for a temporary add-on, or an unsigned install in Developer Edition, Nightly or
ESR.

## What works differently

| | Chromium | Firefox |
|---|---|---|
| Input events | trusted (CDP `Input.*`) | synthetic DOM events (`isTrusted` is false) |
| Screenshots | viewport, element, full page (CDP) | viewport and element (`captureVisibleTab`); the tab is activated first |
| `js eval` | CDP `Runtime.evaluate`, any page CSP | page scripts; `--world main` (default) only |
| Dialogs | seen while the debugger is attached; `dialog accept/dismiss` close one on demand | only a `dialog policy` set *before* the dialog opens handles it |
| Console / network capture | CDP | a main-world console hook and `webRequest` (no response bodies, no HAR) |
| Agent tab groups | native | native (`tabGroups`, Firefox ≥ 138) |

Commands that **fail with `E_UNSUPPORTED`** (exit 10) on Firefox, because their registry entry
requires the debugger or `pageCapture`:

- `page.accessibility` (`a11y`), `capture.pdf`, `capture.snapshot` (MHTML),
  `network.body`, `network.har`
- every `emulate.*` command (`viewport`, `user-agent`, `device`, `media`, `geolocation`, `timezone`,
  `offline`, `reset`)

Also refused at run time: full-page screenshots (`screenshot --full-page`), `dialog accept` /
`dialog dismiss` (set `dialog policy accept|dismiss` beforehand instead), and `js eval --world
isolated` (Firefox applies the extension's CSP to its content scripts, which forbids evaluating
strings). The error says so and suggests the alternative.

`upload` works: the daemon reads the files (up to 32 MiB per call) and the page sets them on the
input, as the file picker would. A page whose CSP forbids eval (YouTube, Google) still answers `eval`
of a plain property path such as `ytInitialData.contents` or `document.title`; anything else needs
`text`/`html`, or a Chromium browser. Firefox does not let extensions open `data:` URLs
(`E_PERMISSION` "Illegal URL"); serve test pages over http instead.

```console
$ tabctl -b ff pdf
error: capture.pdf needs debugger, which Firefox ("ff") does not provide [E_UNSUPPORTED]
hint: Use a Chromium-based browser for this command (--browser).
$ tabctl -b ff eval --world isolated "1+1"
error: This browser does not allow evaluating code in the extension's isolated world. [E_UNSUPPORTED]
hint: Use --world main (the page itself), or a Chromium browser with the debugger enabled.
$ tabctl -b ff dialog accept
error: Open dialogs can only be closed on demand with the debugger. [E_UNSUPPORTED]
hint: Set `tabctl dialog policy accept|dismiss` before the action that opens the dialog.
```

`tabctl browsers` lists each instance's capabilities. A Firefox instance has `tabGroups, scripting,
downloads, cookies, declarativeNetRequest, webNavigation`, and no `debugger` or `pageCapture`. The
same limits apply to a Chromium browser whose **Debugger usage** option is `never`.

## Firefox-specific behaviour

- **`ws://` to the daemon.** Firefox's default MV3 policy for extension pages upgrades insecure
  requests, which would turn `ws://127.0.0.1` into `wss://`. The Firefox manifest declares its own
  `content_security_policy` without that upgrade.
- **Navigation.** Firefox reports an aborted load (`NS_BINDING_ABORTED`, also when it restarts a
  navigation in another process), which tabctl does not treat as an error: the wait goes on until a
  document loads. `back` and `forward` without a history entry resolve silently in Firefox, so a
  traversal that has not started 1.5 s after the call counts as none (`navigated: false`).
- **Strict page CSP.** Without CDP, `js eval`, `js inject` and the console/dialog hooks run as page
  scripts, so a strict page CSP can block them.
- **Downloads.** `tabctl launch --browser firefox` does not set a download folder: downloads go to
  Firefox's default (`~/Downloads`).

## Testing

`tests/e2e/src/firefox.e2e.test.ts` runs the main command families against headless Firefox started
with `tabctl launch --browser firefox --headless`. The file is skipped, with a message, when no
Firefox is found.
