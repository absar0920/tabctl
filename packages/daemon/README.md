# @tabctl/daemon

`tabctld`, the broker between tabctl clients (CLI, MCP server, SDK users) and browser extension
instances. Extensions cannot listen on sockets, so each one dials out to the daemon over WebSocket.
The daemon authenticates both sides, routes each request to exactly one browser instance, and runs
some commands itself (`daemon.*`, `browser.*`, `events.subscribe`, `script.*`, `batch`, `schema`,
`tools`, `wait.time`).

```sh
tabctld                       # 127.0.0.1:47321, logs to ~/.config/tabctl/daemon.log
tabctld --foreground --log-level debug
tabctld --port 0 --config-dir /tmp/tabctl-test
```

You rarely start it by hand: `tabctl` starts it in the background when it is not running.

```ts
import { createDaemon } from '@tabctl/daemon';

const daemon = await createDaemon({ port: 0, configDir: '/tmp/x', logLevel: 'silent' });
console.log(daemon.url, daemon.token); // ws://127.0.0.1:<port>, clients connect to <url>/client
await daemon.stop();
```

## Layout

| file | role |
|---|---|
| `container.ts` | composition root: every service is wired here (`@tabctl/di`) |
| `ws-server.ts` | HTTP + WebSocket transport, origin checks, keepalive and reaping of dead connections |
| `hub.ts` | connection lifecycle: hello/welcome handshake, frame dispatch, cleanup |
| `router.ts` | validation, instance selection, request id remapping, timeouts, exactly-once responses |
| `instances.ts` | connected browser instances and selectors (`--browser`, `browser use`) |
| `events.ts` | event fan-out to subscribed clients |
| `handlers/` | daemon-executed commands |
| `auth.ts`, `token-store.ts` | token file and origin/token checks |
| `scripts.ts`, `config-store.ts`, `pid-lock.ts`, `logger.ts` | files in the config directory |

The protocol details (close codes, timeouts, selection rules, files) are in SPEC.md §2
("Connection lifecycle and routing").
