# Security

tabctl gives a program control over a real, signed-in browser. This page covers what that program
can reach, what protects the rest, and how to run tabctl safely. The binding rules are in
[SPEC.md §3](../SPEC.md#3-security).

## Threat model in one paragraph

Anyone who can talk to the daemon with the token can drive the agent's tabs: read them, type into
them, run JavaScript in them and read their cookies. tabctl's job is to make sure that (1) only
local processes holding the token can talk to the daemon, (2) only the real daemon gets a browser,
and (3) the agent's reach ends at the agent tab groups. It does not sandbox the agent *within*
those tabs. If you put a signed-in banking tab in an agent group, the agent can use it.

## The daemon and its token

- The daemon binds `127.0.0.1:47321` by default. A non-loopback bind (including `0.0.0.0`) is refused
  unless you pass `--insecure-remote`, because the protocol is unencrypted `ws://`.
- On first start it writes a random 32-byte token to `~/.config/tabctl/token` (mode 0600, in a 0700
  directory). Every client must present it. `TABCTL_TOKEN` or `--token` override the file.
- Connections whose HTTP `Origin` is a web page (http/https) are rejected, so a website you visit
  cannot reach the daemon from your browser.
- For remote use, keep the daemon on loopback and use an SSH tunnel
  (`ssh -N -L 47321:127.0.0.1:47321 <server>`) or a TLS-terminating reverse proxy (`wss://`). See
  [headless-servers.md](headless-servers.md#remote-access).

## Pairing the extension

The extension proves it knows the token without sending it, and so does the daemon:

1. The daemon sends a random challenge.
2. The extension answers with its own nonce and an HMAC-SHA256 proof over both nonces, keyed with
   the token.
3. The daemon checks the proof (a wrong one closes with `4401`) and answers with its own proof.
4. The extension serves no request until the daemon's proof checks out.

So a process that squats the daemon's port while tabctld is down gets neither the token nor the
browser. Pairing is required by default (`requireExtensionToken`). A loopback daemon may turn it off
(`tabctl config set requireExtensionToken false`), and then extensions without a token connect
unverified: the popup and the options page add *unverified daemon: no pairing token* to the
connection state. A wrong proof is refused either way, and an extension `hello` that carries the raw
token is refused too. A non-loopback daemon always requires pairing.

`tabctl launch` writes the token into a per-profile copy of the extension (`bootstrap.json`).
Treat browser profiles created by `launch` like the token file.

## What the agent can reach

- **Only tabs in controlled groups.** Every command is checked against group membership before it
  runs and again at every page-level step (each debugger command, each injected script). A tab that
  leaves the group mid-command stops the command with `E_TAB_NOT_CONTROLLED`. `tab.open` always
  opens inside a controlled group.
- **No privileged pages.** `tab.open`, `tab.navigate`, `group.create` and `download.url` only accept
  `http(s):`, `data:`, `blob:` of a web origin and `about:blank`. Extension pages, `chrome:`,
  `about:config`, `file:` and `javascript:` fail with `E_PERMISSION`. A controlled tab that ends up on
  an extension page is refused, and the debugger never attaches to one.
- **Cookies** are limited to hosts of controlled tabs (their parent domains and subdomains) unless the
  caller passes `--any-url`. That flag lets the agent read and write cookies of any site in the
  profile, so treat it as a privileged operation.
- **Downloads** belong to the agent when it started them (`download.url`), or when their referrer page
  or URL comes from a controlled tab and from no tab outside the agent groups. Your own downloads
  never show up in `download.list` or download events.
- **Uploads** (`el.upload`) read the files you name from the daemon's machine, with the daemon's file
  permissions, and give them to the page, as the file picker would. Only name files you mean the site
  to receive.
- **Network blocking** rules apply only to the controlled tab (DNR session rules with `tabIds`).
- **Geolocation emulation** grants the `location` permission for the tab's origin only while an
  agent tab needs it, and revokes it afterwards.

## The kill switch

The popup's **Pause agent control** stops everything at once. Every command fails with
`E_PERMISSION`, commands in flight are aborted, and everything the agent left behind is torn down:
injected scripts, dialog policies, console and network capture, request blocking, emulation and
geolocation grants, debugger sessions. Resuming restores none of it.

**Allow JavaScript evaluation** in the options (on by default) controls the commands that run your
own JavaScript in agent tabs (`eval`, `js run`, `js inject`, `script exec`, `wait function`). The
code only ever comes from your tabctl CLI over the paired daemon connection; the extension loads no
code from anywhere else. Turn the option off and those commands fail with `E_PERMISSION`.

**Release group** in the popup (or `tabctl group release`) ends control of a group. The tabs stay
open and become yours again.

## Recommendations

- Use a **dedicated browser profile** for the agent (what `tabctl launch` does) rather than your
  everyday profile, and sign it in only to what the agent needs.
- Do not put tabs with sensitive sessions into an agent group.
- Leave the daemon on loopback. Use SSH or TLS for remote access, never `--insecure-remote` on a
  network you do not control.
- On shared machines, check that `~/.config/tabctl` is not readable by other users. tabctl creates it
  0700, but a pre-existing directory keeps its mode.
- While the debugger is in use, Chromium shows a "started debugging this browser" bar: a visible
  sign that the browser is being driven. Pausing detaches it.
