# Wire protocol (v1)

You only need this page to write your own client or extension. Agents should use the CLI, MCP or
tool export ([agents.md](agents.md)), and Node programs `@tabctl/client`. The binding definition is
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
                  target?: string /* instance selector, client → daemon only */, timeoutMs?: number };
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
| `tab.navigated` / `tab.removed` | `{tabId, url}` / `{tabId}` |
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

## Keepalive

The daemon sends WebSocket pings every 20 s and drops connections that send no traffic or pong for
a whole interval. It also answers app-level `ping` frames with `pong`. The extension sends its own
app-level ping every 20 s and reconnects when nothing has arrived for 45 s.
