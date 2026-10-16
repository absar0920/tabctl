# @tabctl/client

Node SDK for the tabctl daemon. The CLI and the MCP server use it, and so can any Node program or
agent framework.

```ts
import { connectOrStart } from '@tabctl/client';

const client = await connectOrStart(); // finds the daemon and starts it if needed
await client.call('tab.open', { url: 'https://example.com' });
const map = await client.call('page.map', {}, { target: 'work', timeoutMs: 10_000 });

const { results } = await client.batch([
  { method: 'tab.navigate', params: { url: 'https://example.com/login' } },
  { method: 'el.fill', params: { locator: 'role=textbox[name="Email"]', value: 'me@example.com' } },
  { method: 'input.press', params: { keys: ['Enter'] } },
]);

for await (const event of await client.subscribe(['tab.', 'download.changed'])) {
  console.log(event.event, event.instanceId, event.data);
}
await client.close();
```

Every failure is a `TabctlError` (from `@tabctl/protocol`) with a stable `code`, a `hint` and an
`exitCode`.

- **Discovery** (`discover()`): URL from the `url` option, `TABCTL_URL`, `TABCTL_HOST`/`TABCTL_PORT`,
  the pid file of a running daemon, `config.json`, then `127.0.0.1:47321`. Token from the `token`
  option, `TABCTL_TOKEN`, then `~/.config/tabctl/token`.
- **Autostart** (`connectOrStart()`, `ensureDaemon()`): for loopback addresses, spawns
  `node <@tabctl/daemon/bin>` detached and polls for up to 3 s. Pass `autostart: false` to turn it off,
  or `daemonEntry` to point at a specific `tabctld` script.
- **No autostart**: `TabctlClient.connect(options)`.
