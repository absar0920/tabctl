import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { cliFor, fixtureUrl } from './harness/context.js';
import { type CreatedGroup, closeGroup, createGroup } from './harness/fixtures.js';

const ctx = inject('e2e');
const cli = cliFor(ctx);
const url = (path: string) => fixtureUrl(ctx, path);

interface BatchResult {
  results: {
    method: string;
    ok: boolean;
    result?: Record<string, unknown>;
    error?: { code: string; message: string };
  }[];
  completed: number;
  failed: number;
}

let group: CreatedGroup;
beforeAll(async () => {
  group = await createGroup(cli, 'E2E Batch', url('/page-a.html'));
  // Make this group's tab current so steps without --tab target it.
  await cli.ok(['tab', 'select', String(group.tabId)]);
});
afterAll(() => closeGroup(cli, group?.groupId));

describe('batch', () => {
  it('runs -e command lines in one round trip, in order', async () => {
    const result = await cli.ok<BatchResult>([
      'batch',
      '-e',
      `goto ${url('/index.html')}`,
      '-e',
      'text #lead',
      '-e',
      'eval "document.querySelectorAll(\'tr.product\').length"',
      '-e',
      'find haystack',
    ]);
    expect(result).toMatchObject({ completed: 4, failed: 0 });
    expect(result.results.map((r) => r.method)).toEqual([
      'tab.navigate',
      'page.text',
      'js.eval',
      'page.find',
    ]);
    expect(result.results[1]?.result).toMatchObject({ text: expect.stringContaining('The answer is 42') });
    expect(result.results[2]?.result).toMatchObject({ value: 3 });
    expect(result.results[3]?.result).toMatchObject({ count: 1 });
  });

  it('accepts a JSON array on stdin, with tool names', async () => {
    const steps = [
      { method: 'tab.navigate', params: { url: url('/page-b.html') } },
      { method: 'page_info' },
      { method: 'js.eval', params: { expression: 'document.title' } },
    ];
    const result = await cli.ok<BatchResult>(['batch'], { stdin: JSON.stringify(steps) });
    expect(result).toMatchObject({ completed: 3, failed: 0 });
    expect(result.results[1]).toMatchObject({ method: 'page.info', ok: true, result: { title: 'Page B' } });
    expect(result.results[2]?.result).toMatchObject({ value: 'Page B' });
  });

  it('accepts one step per line (command lines, NDJSON, comments)', async () => {
    const stdin = [
      '# navigate then read',
      `goto ${url('/page-a.html')}`,
      '',
      '{"method":"page.text"}',
      'tab info',
    ].join('\n');
    const result = await cli.ok<BatchResult>(['batch'], { stdin });
    expect(result).toMatchObject({ completed: 3, failed: 0 });
    expect(result.results[1]?.result).toMatchObject({ text: 'Page A\nGo to B' });
    expect(result.results[2]?.result).toMatchObject({ id: group.tabId, title: 'Page A' });
  });

  it('stops at the first error and exits with its code', async () => {
    const run = await cli.run([
      'batch',
      '-e',
      'tab info',
      '-e',
      'eval "throw new Error(\'step 2\')"',
      '-e',
      'page info',
    ]);
    expect(run.exitCode).toBe(9);
    const result = (run.envelope as { result: BatchResult }).result;
    expect(result).toMatchObject({ completed: 2, failed: 1 });
    expect(result.results).toHaveLength(2);
    expect(result.results[1]).toMatchObject({ ok: false, error: { code: 'E_SCRIPT_ERROR' } });
  });

  it('stopOnError=false runs every step and reports each', async () => {
    const run = await cli.run(['batch'], {
      stdin: JSON.stringify({
        stopOnError: false,
        steps: [
          { method: 'js.eval', params: { expression: 'missingVariable' } },
          { method: 'tab.info', params: { tab: 1 } },
          { method: 'page.info' },
        ],
      }),
    });
    const result = (run.envelope as { result: BatchResult }).result;
    expect(result).toMatchObject({ completed: 3, failed: 2 });
    expect(result.results.map((r) => r.ok)).toEqual([false, false, true]);
    expect(result.results[1]?.error?.code).toMatch(/^E_TAB_NOT_(FOUND|CONTROLLED)$/);
    expect(run.exitCode).toBe(9); // first failed step
  });

  it('keeps the results of the steps that ran when the batch runs out of time', async () => {
    const run = await cli.run([
      '--timeout',
      '1500',
      'batch',
      '-e',
      'tab info',
      '-e',
      'wait time 5000',
      '-e',
      'page info',
    ]);
    expect(run.exitCode).toBe(7); // E_TIMEOUT of the step that ran out of time
    const result = (run.envelope as { result: BatchResult }).result;
    expect(result).toMatchObject({ completed: 2, failed: 1 });
    expect(result.results[0]).toMatchObject({ method: 'tab.info', ok: true });
    expect(result.results[1]).toMatchObject({ method: 'wait.time', ok: false, error: { code: 'E_TIMEOUT' } });
  });

  it('validates steps before running them', async () => {
    const run = await cli.run(['batch'], { stdin: JSON.stringify([{ method: 'tab.navigate', params: {} }]) });
    expect(run.exitCode).toBe(2);
    expect(
      await cli.fail(['batch'], { stdin: JSON.stringify([{ method: 'batch', params: { steps: [] } }]) }),
    ).toMatchObject({ code: expect.stringMatching(/^E_(BAD_REQUEST|INVALID_PARAMS)$/) });
  });

  it('is faster than the same commands one by one', async () => {
    const lines = Array.from({ length: 8 }, () => ['-e', 'eval 1']).flat();
    const batched = await cli.run(['batch', ...lines]);
    expect(batched.exitCode).toBe(0);
    let sequential = 0;
    for (let i = 0; i < 8; i++) sequential += (await cli.run(['eval', '1'])).durationMs;
    expect(batched.durationMs).toBeLessThan(sequential);
  });
});
