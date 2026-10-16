#!/usr/bin/env node
// Latency benchmark for the real CLI binary (SPEC §8/§9): reports p50/p95/max wall-clock per scenario.
// Usage: pnpm bench [--runs 30] [--browser <selector>]
// Browser scenarios run only when a browser instance is connected to the daemon.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../packages/cli/dist/tabctl.mjs', import.meta.url));
if (!existsSync(cli)) {
  console.error(`CLI not built (${cli}); run \`pnpm build\` first.`);
  process.exit(1);
}

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : argv[i + 1];
};
const runs = Number(opt('runs', '30'));
const browser = opt('browser', undefined);
const globalArgs = browser ? ['--browser', browser] : [];

const run = (args) => {
  const start = process.hrtime.bigint();
  const res = spawnSync(process.execPath, [cli, ...args, '--json'], { encoding: 'utf8' });
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  return { ms, status: res.status, stdout: res.stdout, stderr: res.stderr };
};

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

function bench(name, args, budgetMs) {
  run(args); // warm-up (also auto-starts the daemon on the first call)
  const times = [];
  for (let i = 0; i < runs; i++) {
    const r = run(args);
    if (r.status !== 0) return { name, error: (r.stdout || r.stderr).trim().slice(0, 200) };
    times.push(r.ms);
  }
  times.sort((a, b) => a - b);
  return { name, p50: quantile(times, 0.5), p95: quantile(times, 0.95), max: times.at(-1), budgetMs };
}

const status = run(['status', ...globalArgs]);
let instances = 0;
try {
  instances = JSON.parse(status.stdout).result.instances.length;
} catch {}

const scenarios = [
  ['tabctl --version', ['--version'], 80],
  ['tabctl status', ['status', ...globalArgs], 150],
];
if (instances > 0) {
  scenarios.push(
    ['tabctl tab list', ['tab', 'list', ...globalArgs], 150],
    ['tabctl eval 1+1', ['eval', '1+1', ...globalArgs], undefined],
    ['tabctl map', ['map', ...globalArgs], undefined],
    [
      'tabctl batch (3 steps)',
      ['batch', '-e', 'tab list', '-e', 'eval 1', '-e', 'page info', ...globalArgs],
      undefined,
    ],
  );
} else {
  console.log(
    'No browser connected: skipping browser scenarios (start one with `tabctl launch --headless`).\n',
  );
}

const fmt = (n) => (n === undefined ? '-' : `${n.toFixed(1)} ms`);
const rows = scenarios.map(([name, args, budget]) => bench(name, args, budget));
console.log(`runs per scenario: ${runs}\n`);
console.log(
  `${'scenario'.padEnd(28)}${'p50'.padStart(12)}${'p95'.padStart(12)}${'max'.padStart(12)}  budget`,
);
let failed = false;
for (const r of rows) {
  if (r.error) {
    failed = true;
    console.log(`${r.name.padEnd(28)}  ERROR ${r.error}`);
    continue;
  }
  const over = r.budgetMs !== undefined && r.p50 > r.budgetMs;
  console.log(
    `${r.name.padEnd(28)}${fmt(r.p50).padStart(12)}${fmt(r.p95).padStart(12)}${fmt(r.max).padStart(12)}  ${
      r.budgetMs === undefined ? '' : `${r.budgetMs} ms${over ? '  OVER BUDGET' : ''}`
    }`,
  );
}
process.exit(failed ? 1 : 0);
