# Headless servers (VPS, containers, CI)

tabctl runs fine on a Linux server with no display and no root access. The daemon and the browser
both run on the server, and the agent runs `tabctl` there too (or reaches the daemon through a
tunnel, see [Remote access](#remote-access)).

## 1. Get a browser

### Chrome for Testing / Chromium (recommended)

`tabctl launch` looks for Chrome for Testing first, in the Playwright cache
(`~/.cache/ms-playwright/chromium-*/chrome-linux64/chrome`) and the Puppeteer cache
(`~/.cache/puppeteer/chrome/…`), then Chromium, then Google Chrome. Either tool installs it without root:

```sh
npx playwright install chromium        # → ~/.cache/ms-playwright
# or
npx @puppeteer/browsers install chrome@stable --path ~/.cache/puppeteer
```

`TABCTL_CHROME=/path/to/chrome` (or `tabctl launch --executable <path>`) overrides the search.
Branded Google Chrome 137+ ignores `--load-extension`, so prefer Chrome for Testing or Chromium. On a
minimal image, Chrome may need system libraries (`npx playwright install-deps chromium` installs
them, with root).

### Firefox

```sh
pnpm setup:firefox                 # latest release → ~/.cache/tabctl/firefox
pnpm setup:firefox --channel esr   # ESR instead
```

The script downloads the official Linux build (x86_64/aarch64), unpacks it without root, skips the
download when that version is already installed (`--force` re-installs), and checks the install with
one headless start (`--no-verify` skips it). If that start fails, it lists the missing shared
libraries. `tabctl launch --browser firefox` finds Firefox in `TABCTL_FIREFOX`, then that cache
directory (`$XDG_CACHE_HOME/tabctl/firefox` if set), then on PATH.

## 2. Launch

```sh
tabctl launch --headless                       # Chrome for Testing / Chromium
tabctl launch --browser firefox --headless     # Firefox through web-ext (MOZ_HEADLESS=1)
tabctl status                                  # the instance is listed
```

What `launch` does:

- starts the daemon if needed (every command does);
- goes headless by itself when there is no display (`$DISPLAY`/`$WAYLAND_DISPLAY` unset), so plain
  `tabctl launch` works on a VPS; `--headless false` refuses there (use Xvfb, below);
- uses a persistent profile per browser, `~/.config/tabctl/profiles/<browser>` (`--profile <dir>`),
  so logins survive restarts. A snap browser (Ubuntu's `chromium`/`firefox` packages) cannot read
  hidden directories or `/tmp`, so its default profile is `~/snap/<snap>/common/tabctl/profiles/<browser>`
  instead (a `--profile` it cannot read gets a warning);
- refuses at once (`E_BAD_REQUEST`) a profile that a running browser holds: start a second browser
  with its own `--profile`. Chromium profile paths must not contain commas (`--load-extension` splits
  on them);
- copies the extension into the profile with a `bootstrap.json` that holds the pairing token (plus
  the daemon URL when it is not the default, and `--label`);
- Chromium: `--headless=new` with a 1280x960 window (the toolbar is laid out even headless, so pages get
  a viewport of about 1280x720 to 1280x760; override with `--arg=--window-size=W,H`), `--load-extension`, and
  `--no-sandbox` only when the sandbox cannot work
  (running as root, or unprivileged user namespaces disabled; it also retries once after a
  "No usable sandbox" crash);
- picks up a rebuilt or upgraded extension: Firefox's cached add-on manifest is deleted, and when the
  extension build changed, Chromium's cached service workers of the profile are dropped (Chromium would
  otherwise keep running the old background code of an unchanged extension version);
- waits (default 30 s, `--timeout`) until a *new* instance connects, prints `{pid, instance, …}`, and
  leaves the browser running. `--detach false` keeps `launch` attached instead, and Ctrl-C closes the
  browser.

Browser output goes to `~/.config/tabctl/logs/browser-<profile>.log`. Extra browser switches:
`--arg=--window-size=1280,800` (repeatable). `--open <url>` opens a first agent tab.

To stop the browser, kill the printed pid. Browsers are started as process-group leaders, so
`kill -- -<pid>` also stops their helper processes.

Several browsers at once: give each one its own profile and label
(`tabctl launch --headless --profile ~/p2 --label second`) and select it with `-b second`.

## Xvfb: a real (virtual) display

Headless Chromium and Firefox are full browsers, but some sites treat headless browsers
differently. Under Xvfb the browser runs exactly as on a desktop, without `--headless`:

```sh
Xvfb :99 -screen 0 1920x1080x24 &
export DISPLAY=:99
tabctl launch                      # not headless
```

Start Xvfb yourself rather than wrapping a plain `tabctl launch` in `xvfb-run`: `launch` returns as
soon as the browser is connected, and `xvfb-run` then tears the display down, taking the browser
with it. If you want both to live and end together, keep `launch` attached:

```sh
xvfb-run -a tabctl launch --headless false --detach false   # Ctrl-C closes the browser and the display
```

On a machine without a display, `tabctl launch` alone goes headless, so `--headless false` is needed
to get a headed browser under `xvfb-run`.

`tabctl doctor` reports whether a display is available.

## Running the daemon under a supervisor

The daemon starts on demand, but on a server you may want it supervised:

```ini
# ~/.config/systemd/user/tabctld.service
[Unit]
Description=tabctl daemon

[Service]
ExecStart=/path/to/tabctl daemon start --foreground
Restart=on-failure

[Install]
WantedBy=default.target
```

`systemctl --user enable --now tabctld`. Logs go to stderr in the foreground. Otherwise they go to
`~/.config/tabctl/daemon.log` (`tabctl daemon logs -f`).

## Remote access

The daemon speaks plain `ws://` and binds `127.0.0.1`. **Do not expose it on a public interface.**
The client token and every page byte would cross the network unencrypted, which is why a
non-loopback `--host` is refused unless you pass `--insecure-remote`. Keep the daemon on loopback and
carry the connection over SSH instead. Both directions work.

### Agent on your laptop, browser on the server

The daemon and the browser run on the server. The CLI (or `tabctl mcp`) runs on your laptop and
reaches the daemon through a local port forward:

```sh
# laptop
ssh -N -L 47321:127.0.0.1:47321 me@server &           # laptop:47321 -> server's daemon
export TABCTL_TOKEN="$(ssh me@server cat ~/.config/tabctl/token)"
tabctl --no-autostart status
```

Always pass `--no-autostart` through a tunnel. A loopback address looks local to the CLI, so when
nothing answers (the tunnel is down) it would start a daemon of its own on that port, which then
blocks the tunnel. With the flag you get `E_DAEMON_UNAVAILABLE` (exit 12) instead. Without the token
you get `E_UNAUTHORIZED` (exit 3): `Missing token`.

If you also run a local daemon, forward another port and point the CLI at it:

```sh
ssh -N -L 47322:127.0.0.1:47321 me@server &
export TABCTL_URL=ws://127.0.0.1:47322 TABCTL_TOKEN="$(ssh me@server cat ~/.config/tabctl/token)"
tabctl --no-autostart status
```

### Browser on your desktop, daemon on the server

Here the agent runs on the server (next to the daemon) but drives a browser on your desktop, for
example one where you are signed in. The extension dials *out*, so forward a desktop port to the
server's daemon, and point the extension at it:

```sh
# desktop
ssh -N -L 47322:127.0.0.1:47321 me@server &
```

- **Your everyday browser:** in the extension options set **Daemon URL** to
  `ws://127.0.0.1:47322/ext` and paste the *server's* token (`ssh me@server cat
  ~/.config/tabctl/token`) as **Pairing token**.
- **A separate browser started by `tabctl launch`** (needs the repository built on the desktop too):

  ```sh
  export TABCTL_URL=ws://127.0.0.1:47322 TABCTL_TOKEN="$(ssh me@server cat ~/.config/tabctl/token)"
  tabctl --no-autostart launch --label desktop
  ```

  `launch` writes the URL it reached the daemon through (`ws://127.0.0.1:47322/ext`) and the token into
  the profile's copy of the extension, so the browser dials the server through the same tunnel.

On the server, the new instance shows up like a local one: `tabctl -b desktop open https://…`. When
the tunnel drops, the instance disconnects; once it is back, the extension reconnects by itself
(within a few seconds; **Reconnect** in the popup forces it). Keep the tunnel up with `autossh` or a
systemd unit if you rely on it.

This setup was checked with a TCP forwarder standing in for `ssh -L`: the launched browser connected
through it, disappeared from `tabctl browsers` when the forwarder stopped, and was back about 8 s
after it restarted.

### TLS instead of SSH

The other supported setup is a TLS-terminating reverse proxy (nginx, Caddy, …) in front of the
loopback daemon. It forwards WebSocket upgrades for `/client` and `/ext` to `127.0.0.1:47321`.
Clients use `--daemon-url wss://host/…` (or `TABCTL_URL`), extensions use `wss://host/…/ext` as
**Daemon URL**. Pairing still applies, so a proxy exposed to the internet admits only clients that
hold the token and extensions that prove they know it. See [security.md](security.md).

## Configuration and environment

| Variable | Meaning |
|---|---|
| `TABCTL_CONFIG_DIR` | config dir (default `$XDG_CONFIG_HOME/tabctl` or `~/.config/tabctl`) |
| `TABCTL_URL`, `TABCTL_HOST`, `TABCTL_PORT` | where clients find the daemon (`--daemon-url` wins) |
| `TABCTL_TOKEN` | client token (default: the token file) |
| `TABCTL_BROWSER` | default `--browser` selector |
| `TABCTL_CHROME`, `TABCTL_FIREFOX` | browser binaries for `tabctl launch` |
| `TABCTL_EXTENSION_DIR` | where the extension builds are |
| `TABCTL_LOG_LEVEL` | daemon log level |

`tabctl config get|set|unset <key>` edits `config.json` (`host`, `port`, `logLevel`,
`requireExtensionToken`, `insecureRemote`, `defaultInstance`).
