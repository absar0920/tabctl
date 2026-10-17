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
  a viewport of about 1280x720; override with `--arg=--window-size=W,H`), `--load-extension`, and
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

Start Xvfb yourself rather than wrapping `tabctl launch` in `xvfb-run`: `launch` returns as soon
as the browser is connected, and `xvfb-run` would then tear the display down. Use
`xvfb-run -a tabctl launch --detach false` if you want both to end together.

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
non-loopback `--host` is refused unless you pass `--insecure-remote`. To drive the server's browser
from your laptop, tunnel instead:

```sh
ssh -N -L 47321:127.0.0.1:47321 me@server &
export TABCTL_TOKEN="$(ssh me@server cat ~/.config/tabctl/token)"
tabctl --no-autostart status
```

The other supported setup is a TLS-terminating reverse proxy (`wss://`) in front of the loopback
daemon, with `--daemon-url wss://host/…` on clients. See [security.md](security.md).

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
