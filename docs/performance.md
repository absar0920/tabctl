# Performance

An agent runs many short commands, so tabctl is built for low per-command latency: a CLI that starts
fast, a warm daemon that routes in O(1), and an extension that keeps its page helpers injected.

## Numbers

`pnpm bench` on a 4-vCPU VPS (AMD EPYC, 8 GB RAM, no display), Node 22.23, headless Chrome for Testing
156, with tabctl 0.1.0:

```
tabctl bench — node v22.23.3, Chrome for Testing 156.0.8078.4

scenario                                    p50        p95        max   n   budget(p50)
tabctl --version (cold start)           43.9 ms    49.5 ms    50.3 ms   30   80 ms
tabctl status                           81.8 ms    93.4 ms    94.4 ms   30   150 ms
tabctl tab list ×200                    86.8 ms   109.4 ms   144.2 ms  200   150 ms
tab.list ×200 (SDK, warm)                1.5 ms     2.8 ms    11.1 ms  200   150 ms
page.map 5009 elements (SDK)            46.9 ms    61.8 ms    64.0 ms   30   150 ms
tabctl map 5009 elements               128.6 ms   141.3 ms   141.3 ms   20   -
batch 3 steps (SDK)                     11.8 ms    15.8 ms    16.1 ms   30   -
```

What the rows mean:

- **`tabctl --version`**: a full process start of the CLI, which is what every command pays first.
- **`tabctl status`** and **`tabctl tab list`**: the wall clock of one CLI command against a warm
  daemon (process start, connect, handshake, one round trip to the daemon or the browser, print).
- **SDK, warm**: one request over an open connection (`@tabctl/client`), so the cost of routing
  through the daemon and the extension without process start-up. An agent that keeps a connection
  (MCP, the SDK, your own client) pays this instead of the CLI's start-up.
- **`page.map` 5009 elements**: mapping `tests/e2e/fixtures/big.html`, a page with 5 000 interactive
  elements. Real pages are usually far smaller.
- **batch 3 steps**: `tab.list`, `js.eval` and `page.info` in one round trip.

Your numbers will differ with the machine and the browser. Run the benchmark yourself:

```sh
pnpm build
pnpm bench                     # self-contained: temp config dir, daemon on a free port,
                               # `tabctl launch --headless`, a local server for big.html; all torn down
pnpm bench --strict            # exit 1 when a p50 exceeds its budget
pnpm bench --attach            # measure the daemon and browser your environment points at
pnpm bench --runs 50 --list-runs 500
```

The end-to-end suite has a performance test too (`tests/e2e/src/perf.e2e.test.ts`): it fails when a
median exceeds its budget × `TABCTL_E2E_PERF_SLACK` (default 1.5).

## Budgets

The design budgets (SPEC §8, §9) are: `tabctl --version` under 80 ms, `tabctl tab list` with a warm
daemon under 150 ms of wall clock, and `page.map` on a 5 000-node page under 150 ms.

## Where the time goes, and what keeps it low

- **CLI start-up.** The CLI is one esbuild bundle. `--version` answers before the command registry
  loads; heavy dependencies are separate chunks loaded on demand (the MCP SDK only for `tabctl mcp`,
  the `ws` package only for `wss://`). `ws://` connections use a minimal RFC 6455 client on
  `node:net`. Node's own start-up is most of the remaining ~45 ms.
- **The daemon.** Requests are matched by id in a map and routed to an instance in O(1). Responses of
  16 KiB or more (screenshots, big maps) are forwarded without being parsed: only the id is
  rewritten.
- **The extension.** The page agent is injected once per document and then called by name. The
  mapper reads computed style once per element and layout only for the elements it keeps. The
  debugger attaches lazily per tab and stays attached while it is in use (detaching after 30 s idle).
- **Round trips.** `batch` runs many steps in one request. Each step still runs in the browser one
  after another, but the agent pays one process start and one network round trip.

## Tips for agents

- Prefer `tabctl mcp`, the SDK or your own long-lived client when an agent issues many commands:
  they skip the CLI start-up (compare `tabctl tab list` with the SDK row above).
- Batch known sequences (`goto`, `wait`, `map`) into one `tabctl batch`.
- Keep maps small (`--within`, `--viewport-only`, `--max`): the cost of `map` grows with the number
  of elements, and so does the token count.
- Element actions auto-wait. Do not add `sleep` before them; wait for a condition (`wait text`,
  `wait-for`) when you need one.
- `--wait networkidle` and `wait idle` cost at least 500 ms of quiet network. The default `load` is
  usually enough.
