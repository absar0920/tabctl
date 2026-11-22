# Troubleshooting

Start with:

```sh
tabctl doctor          # node, config dir, token, daemon, browsers (each one probed: paused?), builds, binaries, display
tabctl status          # daemon pid/port and connected instances (with capabilities)
tabctl daemon logs -n 50
```

Every error has a code (and exit code) and usually a `hint` with the next step. In JSON mode both are
in `error`. Otherwise they are printed on stderr.

## Connection

**`E_DAEMON_UNAVAILABLE` (exit 12): cannot reach the daemon.**
Commands start the daemon on their own unless `--no-autostart` is set or `--daemon-url`/`TABCTL_URL`
points at a non-local daemon. Run `tabctl daemon start` and read `tabctl daemon logs`. A stale
`daemon.pid` whose process is gone is taken over automatically, and `tabctl daemon stop` removes it.

**`E_NO_BROWSER` (exit 4): no browser connected.**
On a server, run `tabctl launch --headless`. On a desktop, load the extension and paste the pairing
token ([extension.md](extension.md)). If you pinned a default with `tabctl browser use X` and X is not
connected, the error says so: `tabctl browser use auto` clears the pin.

**`E_AMBIGUOUS_BROWSER`:** several instances match. Pass `-b <id|label>` (the error lists the
candidates in `data.candidates`) or pin one with `tabctl browser use`.

**The popup says *Daemon not reachable, retrying in Ns*.** The line below it shows the URL and the
last error.
- Is the daemon running and on the URL in the options (`ws://127.0.0.1:47321/ext`)? `tabctl status`
  starts it.
- Is the pairing token the current content of `~/.config/tabctl/token`? A deleted config dir means a
  new token.
- *the daemon could not prove it knows the pairing token*: the extension reached something that is
  not your daemon, or the token in the options is wrong.
- The extension redials with back-off (at most every 2 s for a local daemon, 30 s for a remote one).
  **Reconnect** in the popup forces it.

**The popup says *unverified daemon: no pairing token*.** The extension has no token, and the daemon
allows that (`requireExtensionToken: false`). Paste the token to have the daemon prove itself.

**A browser on another machine, through an SSH tunnel, does not connect.** The extension's daemon URL
must be the *local* end of the tunnel (`ws://127.0.0.1:<local port>/ext`) and the token the
*server's*. See [headless-servers.md](headless-servers.md#browser-on-your-desktop-daemon-on-the-server).
A CLI that talks through a tunnel should use `--no-autostart`: otherwise, while the tunnel is down,
it starts a local daemon on the tunnel's port.

**Firefox never connects.** Check that the build is current: older builds let Firefox upgrade
`ws://127.0.0.1` to `wss://`. Rebuild, then `tabctl launch --browser firefox` (it clears the cached
manifest of its profile). For a hand-loaded temporary add-on, reload it in `about:debugging`.

## Launching

**`tabctl launch` cannot find a browser.** Install one
([headless-servers.md](headless-servers.md#1-get-a-browser)) or pass `--executable`
(`TABCTL_CHROME`, `TABCTL_FIREFOX`). For Firefox, `pnpm setup:firefox`.

**Branded Google Chrome starts without the extension.** Chrome 137+ ignores `--load-extension`. Use
Chrome for Testing or Chromium, or load the extension by hand.

**The browser crashes at start ("No usable sandbox").** `launch` retries once with `--no-sandbox`.
The browser log is at `~/.config/tabctl/logs/browser-<profile>.log`.

**"The profile … is in use by a running browser".** That browser's extension is most likely connected
already (`tabctl browsers`). For a second browser pass its own `--profile <dir>` (and `--label`).

**Snap browsers (Ubuntu's `chromium`, `firefox`).** Snap confinement hides `~/.config` and the host's
`/tmp` from the browser, so `launch` keeps a snap's profile under `~/snap/<snap>/common/tabctl/`.
`tabctl doctor` marks snap browsers with `[snap]`. In containers where snaps cannot run at all ("not a
snap cgroup"), install Chrome for Testing
(`npx @puppeteer/browsers install chrome@stable --path ~/.cache/puppeteer`).

**Wrong `--browser`.** When `-b` matches no connected instance, the error's hint lists the connected
ones (label, browser, instanceId).

**A rebuilt extension behaves like the old one.** `tabctl launch` refreshes it in its profiles. A browser
you loaded the extension into by hand needs **Reload** on its extensions page (`chrome://extensions`,
`about:debugging` for Firefox).

**Timed out waiting for the instance.** Read the browser log (its path is in the error). A slow
machine may need more time: `tabctl launch --timeout 60000`.

**"No display: a headed browser cannot start here".** You asked for `--headless false` on a machine
without `$DISPLAY`. Drop it (launch goes headless by itself), or start Xvfb and set `DISPLAY`
([headless-servers.md](headless-servers.md#xvfb-a-real-virtual-display)). A plain
`xvfb-run tabctl launch` does not work: xvfb-run ends the display, and the browser, as soon as
`launch` returns. Add `--detach false`.

## Tabs and elements

**`E_TAB_NOT_CONTROLLED` / `E_NO_GROUP` (exit 5).** The agent may only act on tabs in its agent
groups. Run `tabctl tabs` to see them, and `tabctl open <url>` to make a new one. A tab dragged out of
the group, or a released group, is no longer the agent's. With auto-create turned off in the options,
create a group first (`tabctl group create`).

**`E_REF_NOT_FOUND` (exit 6).** The ref belongs to a page that is gone (a navigation, a reload, an
SPA that replaced the DOM). Run `tabctl map` again and use the new refs.

**`E_ELEMENT_NOT_FOUND`.** Nothing matched within the auto-wait (default 5 s). Check the locator
against `tabctl map --all` or `tabctl find <text>`. Content inside cross-origin iframes is not
reachable.

**`E_ELEMENT_NOT_INTERACTABLE`.** The message says why:
- *covered by …*: an overlay (cookie banner, modal) sits on top. Close it, or pass `--force` if
  clicking through is intended.
- *is not editable*: the locator hit a label or a wrapper. `text=Email` matches the label, so use the
  ref or `role=textbox[name="Email"]`.
- *did not take focus*: the page moved focus away. Click the field first, or use `fill`.

**The action hit the wrong element.** If the result has a `warning` and `count` > 1, the locator was
ambiguous and the first visible match was used. Use a ref from `map`.

**`E_DIALOG_OPEN` (exit 13).** An `alert`/`confirm`/`prompt` blocks the page:
`tabctl dialog accept` / `tabctl dialog dismiss`, or set a policy (`tabctl dialog policy accept`)
before the action that opens it. Without the debugger (Firefox), dialogs cannot be seen. A command
that hangs until `E_TIMEOUT` with a hint about an unseen dialog needs a policy set beforehand.

**`E_TIMEOUT` on `goto` / `wait idle`.** Some pages never go network-idle (long polling, analytics
beacons), and heavy apps may never fire `load`. Use `--wait load` (the default) or `--wait
domcontentloaded` instead of `networkidle`. When the page's DOM is ready by the timeout, `goto`/`open`
return anyway with a `warning`; then `tabctl wait <locator>` for what you need.

**`E_NAVIGATION` "showing error page".** The browser shows its own error page instead of the site (the
site refused the request, e.g. HTTP 403 or 429 with no body, or the load failed). Look at `httpStatus`
in the `goto` result; wait or use another page.

**A page shows an error but `goto` succeeded.** HTTP errors are pages too. Check `httpStatus` in the
result.

**`back` did nothing.** `navigated: false` means there was no history entry in that direction.

## Debugger (Chromium)

**`E_PERMISSION` … "another debugger is attached".** DevTools (or another extension) is attached to
the tab. Close DevTools for that tab.

**`E_PERMISSION` … "chrome-extension:// URL of different extension".** The page contains a frame of
another extension (a password manager's inline menu, a wallet, Brave's built-in ones), and Chromium
refuses the debugger on such a page. tabctl switches that tab to page scripts (for 60 s, or until it
loads a new page), so clicks, typing, `eval` and `upload` keep working. Debugger-only commands (PDF,
emulation, accessibility tree) fail there; disable the other extension on that site to use them.

**The "started debugging this browser" bar.** That is Chromium showing that the debugger is in use.
Set **Debugger usage** to `never` to avoid it. Debugger-only commands then fail with
`E_UNSUPPORTED`.

**`E_UNSUPPORTED` (exit 10).** The instance lacks a capability: Firefox, or the debugger turned off.
`tabctl browsers` lists capabilities, and the command's help says what it requires.

## Firefox specifics

Firefox has no debugger API for extensions, so some commands fail with `E_UNSUPPORTED` there (PDF,
MHTML, full-page screenshots, emulation, accessibility tree, HAR, closing an open dialog),
`js eval --world isolated` is refused, and dialogs need a policy set beforehand.
[firefox.md](firefox.md) has the full list and the alternatives.

## Getting more detail

- `--verbose` / `-v` adds an error's `data` to the human output, prints stacks of unexpected errors,
  and shows the browser command line `tabctl launch` spawns.
- `tabctl daemon start --foreground --log-level debug` runs the daemon in the terminal.
- Inspect the extension background: [development.md](development.md#debugging).
