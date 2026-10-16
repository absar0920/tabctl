import { TabctlClient } from '@tabctl/client';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { cliFor, fixtureUrl } from './harness/context.js';
import { type CreatedGroup, closeGroup, createGroup } from './harness/fixtures.js';

/**
 * Performance smoke test (SPEC §8/§9 budgets). Medians must stay within budget × slack: the suite
 * shares a loaded machine, so this catches regressions (e.g. the CLI loading the registry for
 * `--version`), while `pnpm bench` gives the precise numbers. TABCTL_E2E_PERF_SLACK overrides 1.5.
 */
const SLACK = Number(process.env.TABCTL_E2E_PERF_SLACK ?? 1.5);
const BUDGET = { version: 80, tabList: 150, map5000: 150 };

const ctx = inject('e2e');
const cli = cliFor(ctx);

const quantile = (sorted: number[], q: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] as number;
function stats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  return { p50: quantile(sorted, 0.5), p95: quantile(sorted, 0.95), max: sorted.at(-1) as number };
}
function report(name: string, samples: number[], budget: number) {
  const s = stats(samples);
  console.log(
    `[perf] ${name.padEnd(34)} p50 ${s.p50.toFixed(1).padStart(6)} ms  p95 ${s.p95.toFixed(1).padStart(6)} ms  max ${s.max.toFixed(1).padStart(6)} ms  (budget ${budget} ms, n=${samples.length})`,
  );
  return s;
}

let group: CreatedGroup;
let client: TabctlClient;
beforeAll(async () => {
  group = await createGroup(cli, 'E2E Perf', fixtureUrl(ctx, '/big.html'));
  client = await TabctlClient.connect({ configDir: ctx.configDir, env: {} });
});
afterAll(async () => {
  await client?.close();
  await closeGroup(cli, group?.groupId);
});

describe('performance smoke', () => {
  it('tabctl --version cold start', async () => {
    await cli.run(['--version']);
    const samples: number[] = [];
    for (let i = 0; i < 15; i++) samples.push((await cli.run(['--version'])).durationMs);
    expect(report('tabctl --version (cold process)', samples, BUDGET.version).p50).toBeLessThan(
      BUDGET.version * SLACK,
    );
  });

  it('tabctl tab list round trip with a warm daemon', async () => {
    await cli.ok(['tab', 'list']);
    const samples: number[] = [];
    for (let i = 0; i < 20; i++) {
      const run = await cli.run(['tab', 'list']);
      expect(run.exitCode).toBe(0);
      samples.push(run.durationMs);
    }
    expect(report('tabctl tab list (CLI wall clock)', samples, BUDGET.tabList).p50).toBeLessThan(
      BUDGET.tabList * SLACK,
    );
  });

  it('page.map on a 5 000-element page (warm SDK connection)', async () => {
    const elements = await client.call<{ value: number }>('js.eval', {
      expression: 'document.getElementsByTagName("*").length',
      tab: group.tabId,
    });
    expect(elements.value).toBeGreaterThanOrEqual(5000);
    const first = await client.call<{ count: number; truncated: boolean }>('page.map', {
      tab: group.tabId,
      max: 10_000,
    });
    expect(first.count).toBeGreaterThanOrEqual(2500); // buttons + inputs (+ headings)
    expect(first.truncated).toBe(false);
    const samples: number[] = [];
    for (let i = 0; i < 10; i++) {
      const started = performance.now();
      await client.call('page.map', { tab: group.tabId, max: 10_000 });
      samples.push(performance.now() - started);
    }
    const sdk = report('page.map 5000 elements (SDK)', samples, BUDGET.map5000);
    expect(sdk.p50).toBeLessThan(BUDGET.map5000 * SLACK);
    const tabList: number[] = [];
    for (let i = 0; i < 50; i++) {
      const started = performance.now();
      await client.call('tab.list', {});
      tabList.push(performance.now() - started);
    }
    report('tab.list (SDK round trip)', tabList, BUDGET.tabList);
  });
});
