#!/usr/bin/env node
// Latency benchmark (SPEC §8/§9): p50/p95/max per scenario, compared with the budgets.
//
//   pnpm bench                 self-contained: temp daemon on a random port + headless Chrome for
//                              Testing (via `tabctl launch`) + a local fixture server; all torn down
//   pnpm bench --attach        use the daemon/browser your environment points at (TABCTL_* / config)
//   options: --runs <n> (default 30)  --list-runs <n> (default 200)  --strict (exit 1 over budget)
//
// Scenarios: CLI cold start (`--version`), CLI wall clock for `status` / 200 sequential `tab list`,
// warm SDK round trips for 200 `tab.list`, and `page.map` on a 5 000-element page (SDK and CLI).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'packages/cli/dist/tabctl.mjs');
const clientEntry = join(root, 'packages/client/dist/index.js');
const bigFixture = join(root, 'tests/e2e/fixtures/big.html');
for (const file of [cli, clientEntry]) {
  if (!existsSync(file)) {
    console.error(`missing build output ${file}; run \`pnpm build\` first.`);
    process.exit(1);
  }
}

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : argv[i + 1];
};
const flag = (name) => argv.includes(`--${name}`);
const runs = Number(opt('runs', '30'));
const listRuns = Number(opt('list-runs', '200'));
const attach = flag('attach');
const strict = flag('strict');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

/** Environment for every CLI call: isolated config dir unless attaching to the user's setup. */
let env = process.env;

function runCli(args) {
  const start = process.hrtime.bigint();
  const res = spawnSync(process.execPath, [cli, ...args, '--json'], { encoding: 'utf8', env });
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  if (res.status !== 0)
    throw new Error(`tabctl ${args.join(' ')} failed: ${(res.stdout || res.stderr).trim()}`);
  return { ms, result: JSON.parse(res.stdout).result };
}

async function measure(times, fn) {
  await fn(); // warm-up
  const samples = [];
  for (let i = 0; i < times; i++) {
    const start = performance.now();
    await fn();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  return { p50: quantile(samples, 0.5), p95: quantile(samples, 0.95), max: samples.at(-1), n: times };
}

/** Serves the 5 000-element fixture page on a random loopback port. */
async function serveFixture() {
  const html = await readFile(bigFixture, 'utf8');
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/big.html`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Self-contained environment: isolated config dir, daemon, headless Chrome with the extension. */
async function setUp() {
  const dir = await mkdtemp(join(tmpdir(), 'tabctl-bench-'));
  const cleanups = [() => rm(dir, { recursive: true, force: true, maxRetries: 3 })];
  const teardown = async () => {
    for (const fn of cleanups.reverse()) await fn().catch(() => undefined);
  };
  try {
    const configDir = join(dir, 'config');
    env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TABCTL_'))) };
    env.TABCTL_CONFIG_DIR = configDir;

    // Daemon on a free port (pinned in this config dir so the CLI and `launch` find it).
    const port = await new Promise((resolve) => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const { port: free } = probe.address();
        probe.close(() => resolve(free));
      });
    });
    runCli(['config', 'set', 'port', String(port)]);
    runCli(['daemon', 'start']);
    cleanups.push(async () => {
      spawnSync(process.execPath, [cli, 'daemon', 'stop', '--json'], { env, encoding: 'utf8' });
    });

    const launched = runCli([
      'launch',
      '--headless',
      '--label',
      'bench',
      '--profile',
      join(dir, 'profile'),
    ]).result;
    cleanups.push(async () => {
      try {
        process.kill(-launched.pid, 'SIGTERM');
      } catch {
        try {
          process.kill(launched.pid, 'SIGTERM');
        } catch {}
      }
      await sleep(300);
    });
    return { teardown, browser: `${launched.browser} ${launched.instance.browser.version}` };
  } catch (error) {
    await teardown();
    throw error;
  }
}

async function main() {
  const env0 = attach ? { teardown: async () => {}, browser: 'attached browser' } : await setUp();
  const fixture = await serveFixture();
  const { TabctlClient } = await import(clientEntry);
  const rows = [];
  let client;
  let tab;
  try {
    client = await TabctlClient.connect({ env });
    const status = await client.call('daemon.status');
    if (status.instances.length === 0)
      throw new Error('no browser connected (start one with `tabctl launch --headless`)');

    tab = (await client.call('tab.open', { url: fixture.url })).id;
    await client.call('wait.function', {
      tab,
      expression: 'document.querySelectorAll(".row").length >= 1250',
    });
    const elements = (
      await client.call('js.eval', { tab, expression: 'document.getElementsByTagName("*").length' })
    ).value;

    rows.push(['tabctl --version (cold start)', await measure(runs, () => runCli(['--version'])), 80]);
    rows.push(['tabctl status', await measure(runs, () => runCli(['status'])), 150]);
    rows.push([`tabctl tab list ×${listRuns}`, await measure(listRuns, () => runCli(['tab', 'list'])), 150]);
    rows.push([
      `tab.list ×${listRuns} (SDK, warm)`,
      await measure(listRuns, () => client.call('tab.list', {})),
      150,
    ]);
    rows.push([
      `page.map ${elements} elements (SDK)`,
      await measure(runs, () => client.call('page.map', { tab, max: 10_000 })),
      150,
    ]);
    rows.push([
      `tabctl map ${elements} elements`,
      await measure(Math.min(runs, 20), () => runCli(['map', '--tab', String(tab), '--max', '10000'])),
      undefined,
    ]);
    rows.push([
      'batch 3 steps (SDK)',
      await measure(runs, () =>
        client.batch([
          { method: 'tab.list', params: {} },
          { method: 'js.eval', params: { tab, expression: '1' } },
          { method: 'page.info', params: { tab } },
        ]),
      ),
      undefined,
    ]);
  } finally {
    if (client && tab !== undefined) await client.call('tab.close', { tab }).catch(() => undefined);
    await client?.close();
    await fixture.close();
    await env0.teardown();
  }

  const fmt = (n) => `${n.toFixed(1)} ms`;
  console.log(`tabctl bench — node ${process.version}, ${env0.browser}\n`);
  console.log(
    `${'scenario'.padEnd(36)}${'p50'.padStart(11)}${'p95'.padStart(11)}${'max'.padStart(11)}   n   budget(p50)`,
  );
  let over = false;
  for (const [name, s, budget] of rows) {
    const bad = budget !== undefined && s.p50 > budget;
    over ||= bad;
    console.log(
      `${name.padEnd(36)}${fmt(s.p50).padStart(11)}${fmt(s.p95).padStart(11)}${fmt(s.max).padStart(11)} ${String(s.n).padStart(4)}   ${
        budget === undefined ? '-' : `${budget} ms${bad ? '  OVER BUDGET' : ''}`
      }`,
    );
  }
  if (over && strict) process.exit(1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
