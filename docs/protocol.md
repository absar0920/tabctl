# Wire protocol (v1)

You only need this page to write your own client (in any language) or extension. Agents should use
the CLI, MCP or tool export ([agents.md](agents.md)), and Node programs `@tabctl/client`. The binding definition is
[SPEC.md §2](../SPEC.md#2-wire-protocol-v1). The types live in `packages/protocol/src/frames.ts`.

## Transport

- WebSocket, UTF-8 JSON text frames, at most 64 MiB each.
- The daemon listens on `127.0.0.1:47321` by default. Clients use path `/client` and extensions
  `/ext`. `GET /` answers `{name: 'tabctld', version}`.
- A refused upgrade (unknown path → 404, web `Origin` → 403) has a JSON body `{ok: false, error}`.

## Frames

```ts
// client → daemon (and daemon → extension)
type Request  = { t: 'req', id: string, method: string, params?: object,
                  target?: string /* instance selector, client → daemon only */,
                  group?: string /* named agent group, 1–40 chars */, timeoutMs?: number,
                  files?: UploadFile[] /* el.upload contents, daemon → extension only */ };
type UploadFile = { name: string, type: string /* MIME */, lastModified: number, data: string /* base64 */ };
type Response = { t: 'res', id: string, ok: true, result: unknown }
              | { t: 'res', id: string, ok: false, error: WireError };
// extension → daemon → subscribed clients
type Event    = { t: 'evt', event: string, instanceId?: string, data: unknown };
type Hello    = { t: 'hello', v: 1, role: 'client' | 'extension', token?: string /* clients */,
                  nonce?: string, proof?: string /* extensions */, instance?: InstanceInfo,
                  client?: { name: string, version: string } };
type Welcome  = { t: 'welcome', v: 1, daemonVersion: string, instanceId?: string, proof?: string };
type Challenge = { t: 'challenge', v: 1, nonce: string };   // daemon → extension, first frame on /ext
type Ping = { t: 'ping', ts: number };  type Pong = { t: 'pong', ts: number };
type WireError = { code: ErrorCode, message: string, hint?: string, data?: unknown };
```

## Handshake

**Client:** the first frame is `hello {role: 'client', token, client: {name, version}}` and the
answer is `welcome`. A missing or wrong token gets `{t:'res', id:'hello', ok:false, error}` and close
code `4401`.

**Extension:** the daemon speaks first with `challenge {nonce: sn}`. The extension answers
`hello {role: 'extension', instance, nonce: cn, proof: HMAC-SHA256(token, "tabctl-extension|sn|cn")}`.
The daemon checks the proof and replies
`welcome {instanceId, proof: HMAC-SHA256(token, "tabctl-daemon|cn|sn")}`, which the extension
verifies before serving any request. Nonces are 32 bytes in hex. The token itself never crosses the
wire.

Other close codes: `4400` bad request or protocol version, `4408` no `hello` within 5 s, `4409` the
same `instanceId` connected again (the old connection is replaced), `1001` daemon shutdown.

## Requests

- The daemon validates `params` against the registry (no type coercion) and forwards them *with
  defaults applied*.
- `target` picks the instance: an exact instance id, then label, then browser name, then profile,
  then an id prefix (at least 4 characters). Matching is case-insensitive, and the first tier with
  matches wins. Several matches give `E_AMBIGUOUS_BROWSER` with `data.candidates`. Without a target,
  the pinned default is used (`browser.use`), else the only connected instance.
- `group` (optional, 1–40 characters) keeps the request in one named agent group, titled
  `<default group title> · <name>`: its current tab, its tab list. `tab.open` creates the group, other
  commands fail with `E_NO_GROUP` until it exists. The daemon passes it on to the extension, also for
  the steps of `batch` and `script.exec`.
- `files` is set by the daemon on `el.upload` requests it forwards: it reads the paths in `params.files`
  (absolute, up to 32 MiB together) so the extension can set them without the debugger (Firefox). A
  client's own `files` field is ignored.
- Unknown methods fail with `E_UNKNOWN_METHOD` and a "did you mean" hint. Tool names (`tab_open`) are
  accepted as methods.
- Commands whose registry entry `requires` a capability the instance lacks fail with
  `E_UNSUPPORTED` before they are forwarded.
- **Timeouts:** an explicit `timeoutMs` wins. Otherwise the budget is
  `max(30 s, params.timeoutMs | params.ms + 1 s)`. `batch` sums that over its steps. Every request
  gets exactly one response: `E_TIMEOUT` at the deadline, `E_BROWSER_DISCONNECTED` when the instance
  goes away.

`tabctl schema [method]` prints the registry as JSON: every method's params schema, result shape,
executor and capabilities.

## Batch

`batch {steps: [{method, params?}], stopOnError?: true}` runs steps one after another, through the
same validation and routing, against the batch's `target`, within the batch's time budget. The result
is `{results: [{method, ok, result? | error?}], completed, failed}`. `batch`, `events.subscribe` and
`daemon.stop` cannot be steps.

## Events

`events.subscribe {events?: string[]}` (exact names, or prefixes ending in a dot such as `tab.`; `*` or none means all) keeps the
connection subscribed for its lifetime. A request `target` limits it to one instance. The answer is
`{subscribed, instanceId?}`, followed by `evt` frames. A subscriber with more than 8 MiB of unsent
data misses events.

| Event | Data |
|---|---|
| `instance.connected` / `instance.disconnected` | `InstanceInfo` / `{instanceId}` |
| `group.created` / `group.released` | `{groupId, title, color, windowId}` / `{groupId}` |
| `tab.created`, `tab.updated` | `{tabId, …tab info}` |
| `tab.navigated` / `tab.removed` | `{tabId, url}` / `{tabId, groupId}` |
| `console.message` | `{tabId, level, text, ts}` (while console capture is on) |
| `network.request` | a request log entry (while network capture is on) |
| `dialog.opened` | `{tabId, type, message, handled}` |
| `download.created` / `download.changed` | `{id, url, filename}` / `{id, state, filename, error?}` |
| `control.paused` | `{paused}` |

The list is `EVENTS` in `packages/protocol/src/events.ts`.

## Error codes

| Code | CLI exit | Meaning |
|---|---|---|
| `E_INTERNAL` | 1 | bug or unexpected browser error |
| `E_BAD_REQUEST`, `E_UNKNOWN_METHOD`, `E_INVALID_PARAMS` | 2 | malformed request |
| `E_UNAUTHORIZED` | 3 | missing or wrong token |
| `E_NO_BROWSER`, `E_AMBIGUOUS_BROWSER`, `E_BROWSER_DISCONNECTED` | 4 | instance selection or connection |
| `E_NO_GROUP`, `E_TAB_NOT_CONTROLLED`, `E_TAB_NOT_FOUND` | 5 | tab or group scope |
| `E_REF_NOT_FOUND`, `E_ELEMENT_NOT_FOUND`, `E_ELEMENT_NOT_INTERACTABLE` | 6 | element addressing |
| `E_TIMEOUT` | 7 | deadline reached |
| `E_NAVIGATION` | 8 | navigation failed |
| `E_SCRIPT_ERROR` | 9 | page script threw (`data.stack`) |
| `E_UNSUPPORTED` | 10 | browser or option lacks the capability |
| `E_PERMISSION` | 11 | paused, privileged URL, or foreign debugger |
| `E_DAEMON_UNAVAILABLE` | 12 | client cannot reach the daemon |
| `E_DIALOG_OPEN` | 13 | a JavaScript dialog blocks the page |

## Writing a client in any language

Any language with a WebSocket library (or a TCP socket and the few lines of framing below) can talk
to the daemon. The steps:

1. **Find the daemon.** `ws://127.0.0.1:47321/client` by default. A client should honour `TABCTL_URL`,
   or `TABCTL_HOST`/`TABCTL_PORT`, the way the CLI does.
2. **Read the token** from `TABCTL_TOKEN`, else the token file `token` in the config dir
   (`$TABCTL_CONFIG_DIR`, else `$XDG_CONFIG_HOME/tabctl`, else `~/.config/tabctl`). The daemon creates
   it on its first start. Do not send an HTTP `Origin` header of a web page: those are refused.
3. **Send `hello`** as the first frame and wait for `welcome`. A failed handshake answers
   `{t:'res', id:'hello', ok:false, error}` and closes the connection (`4401` for a bad token).
4. **Send `req` frames** with ids of your choice and match the `res` frames by id. Several requests may
   be in flight on one connection. Pass `target` to pick a browser instance and `timeoutMs` to change
   the budget.
5. **Answer WebSocket pings** (most libraries do this for you). The daemon drops a connection that
   stays silent for 20 s, so a long-lived client should have traffic or answer pings.

`tabctl schema --raw` prints every method with its params schema, which is what you need to generate
typed bindings.

This is a real exchange (the token is shortened), with a request routed to one instance and one that
fails:

```
→ {"t": "hello", "v": 1, "role": "client", "token": "<64 hex chars>", "client": {"name": "python-example", "version": "0.1"}}
← {"t": "welcome", "v": 1, "daemonVersion": "0.1.0"}
→ {"t": "req", "id": "1", "method": "tab.info", "params": {}, "target": "chromium-56b9"}
← {"t": "res", "id": "1", "ok": true, "result": {"id": 889641874, "title": "Example Domain", "url": "https://example.com/", "active": false, "status": "complete", "groupId": 56667224, "windowId": 889641867, "pinned": false, "muted": false, "current": true}}
→ {"t": "req", "id": "2", "method": "tab.nope", "params": {}}
← {"t": "res", "id": "2", "ok": false, "error": {"code": "E_UNKNOWN_METHOD", "message": "Unknown method \"tab.nope\"", "hint": "Did you mean \"tab.open\"? See `tabctl schema`."}}
```

### A minimal Python client (standard library only)

This client implements just enough of RFC 6455 to talk to a local daemon, with no third-party
package. With the `websockets` package, the transport shrinks to a few lines, but the frames stay the
same.

```python
"""Minimal tabctl client: Python standard library only (RFC 6455 WebSocket over a socket)."""
import base64, json, os, socket, struct, sys

def config_dir():
    return os.environ.get("TABCTL_CONFIG_DIR") or os.path.join(
        os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"), "tabctl")

class Tabctl:
    def __init__(self, host="127.0.0.1", port=int(os.environ.get("TABCTL_PORT", 47321)), token=None):
        token = token or os.environ.get("TABCTL_TOKEN") or open(os.path.join(config_dir(), "token")).read().strip()
        self.sock = socket.create_connection((host, port))
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((f"GET /client HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\n"
                           f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        head = b""
        while b"\r\n\r\n" not in head:
            head += self.sock.recv(1)
        if b" 101 " not in head.split(b"\r\n")[0]:
            raise RuntimeError(head.decode())
        self.next_id = 0
        self.send({"t": "hello", "v": 1, "role": "client", "token": token,
                   "client": {"name": "python-example", "version": "0.1"}})
        welcome = self.recv()
        if welcome.get("t") != "welcome":
            raise RuntimeError(welcome["error"])  # {t:'res', id:'hello', ok:false, error}
        self.daemon_version = welcome["daemonVersion"]

    def send(self, frame):
        data = json.dumps(frame).encode()
        n = len(data)
        header = bytes([0x81]) + (bytes([0x80 | n]) if n < 126 else
                                  bytes([0x80 | 126]) + struct.pack(">H", n) if n < 65536 else
                                  bytes([0x80 | 127]) + struct.pack(">Q", n))
        mask = os.urandom(4)  # clients must mask every frame
        self.sock.sendall(header + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def _read(self, n):
        buf = b""
        while len(buf) < n:
            chunk = self.sock.recv(n - len(buf))
            if not chunk:
                raise ConnectionError("daemon closed the connection")
            buf += chunk
        return buf

    def recv(self):
        message = b""
        while True:
            b0, b1 = self._read(2)
            n = b1 & 0x7F
            if n == 126: n = struct.unpack(">H", self._read(2))[0]
            if n == 127: n = struct.unpack(">Q", self._read(8))[0]
            payload = self._read(n)  # server frames are never masked
            opcode = b0 & 0x0F
            if opcode == 0x8: raise ConnectionError(f"closed: {payload[:2].hex()} {payload[2:].decode()}")
            if opcode == 0x9:  # WebSocket ping: answer with a masked pong
                mask = os.urandom(4)
                self.sock.sendall(bytes([0x8A, 0x80 | n]) + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))
                continue
            message += payload
            if b0 & 0x80:  # FIN: the message is complete
                return json.loads(message)

    def call(self, method, params=None, target=None):
        self.next_id += 1
        req = {"t": "req", "id": str(self.next_id), "method": method, "params": params or {}}
        if target: req["target"] = target
        self.send(req)
        while True:
            frame = self.recv()
            if frame.get("t") == "res" and frame["id"] == req["id"]:
                if frame["ok"]: return frame["result"]
                raise RuntimeError(f"{frame['error']['code']}: {frame['error']['message']}")

if __name__ == "__main__":
    tc = Tabctl()
    print("daemon", tc.daemon_version)
    tab = tc.call("tab.open", {"url": sys.argv[1] if len(sys.argv) > 1 else "https://example.com"})
    print("opened tab", tab["id"], tab["title"])
    print(tc.call("page.map")["text"])
    try:
        tc.call("el.click", {"locator": "e999zzz", "timeoutMs": 500})
    except RuntimeError as e:
        print("error:", e)
    tc.call("tab.close", {"tab": tab["id"]})
```

Running it against a headless browser started with `tabctl launch --headless` and a local page:

```console
$ python3 tabctl_client.py http://localhost:8765/forms.html
daemon 0.1.0
opened tab 889641870 Forms
# Forms — http://localhost:8765/forms.html  (viewport 1280x726, scroll 0/726)
[e1sn5] heading "Sign up" level=1
[e2sn5] textbox "Full name" value="" required
[e3sn5] textbox "Email" type=email value="pre@example.com"
[e4sn5] textbox "Password" type=password value="••••"
[e5sn5] combobox "Plan" value="Pro"
[e6sn5] checkbox "I accept the terms" unchecked
[e7sn5] radio "Small" checked
[e8sn5] radio "Large" unchecked
[e9sn5] textbox "Bio" value="Hello"
[e10sn5] button "Create account"
[e11sn5] button "Disabled action" disabled
[e12sn5] heading "Controlled input" level=2
[e13sn5] textbox "Controlled" value="initial"
error: E_REF_NOT_FOUND: Ref e999zzz is from another page: the tab navigated or reloaded since it was issued (refs on this page end in "sn5").
```

Note that params arrive at the daemon **without coercion**: send numbers as JSON numbers and arrays
as arrays (`{"keys": ["Enter"]}`), not as strings. The CLI coerces; the wire does not.

## Writing an extension

The other side of the daemon, `/ext`, is documented in [SPEC.md §2 and §3](../SPEC.md#3-security):
answer the daemon's `challenge` with a `hello` carrying `instance` (`InstanceInfo`) and the HMAC
proof, verify the proof in `welcome`, then serve `req` frames and answer each with exactly one `res`.
The reference implementation is `packages/extension/src/background/connection/`.

## Keepalive

The daemon sends WebSocket pings every 20 s and drops connections that send no traffic or pong for
a whole interval. It also answers app-level `ping` frames with `pong`. The extension sends its own
app-level ping every 20 s and reconnects when nothing has arrived for 45 s.
