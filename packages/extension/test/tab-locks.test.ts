import { describe, expect, it } from 'vitest';
import { TabActionLocks } from '../src/background/tabs/locks.js';

const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

describe('TabActionLocks', () => {
  it('runs actions of one tab in order and those of other tabs concurrently', async () => {
    const locks = new TabActionLocks();
    const log: string[] = [];
    const first = deferred();
    const a = locks.run(
      1,
      async () => {
        log.push('a start');
        await first.promise;
        log.push('a end');
      },
      { timeoutMs: 1000 },
    );
    const b = locks.run(1, async () => void log.push('b'), { timeoutMs: 1000 });
    const other = locks.run(2, async () => void log.push('other tab'), { timeoutMs: 1000 });
    await other;
    expect(log).toEqual(['a start', 'other tab']);
    first.resolve();
    await Promise.all([a, b]);
    expect(log).toEqual(['a start', 'other tab', 'a end', 'b']);
    await new Promise((r) => setTimeout(r, 0));
    expect(locks.busy(1)).toBe(false);
  });

  it('a waiter that gives up never lets a later one overtake the running action', async () => {
    const locks = new TabActionLocks();
    const log: string[] = [];
    const first = deferred();
    const a = locks.run(
      1,
      async () => {
        await first.promise;
        log.push('a');
      },
      { timeoutMs: 1000 },
    );
    const late = locks.run(1, async () => void log.push('never'), { timeoutMs: 10 });
    await expect(late).rejects.toMatchObject({ code: 'E_TIMEOUT' });
    const c = locks.run(1, async () => void log.push('c'), { timeoutMs: 1000 });
    await new Promise((r) => setTimeout(r, 20));
    expect(log).toEqual([]);
    first.resolve();
    await Promise.all([a, c]);
    expect(log).toEqual(['a', 'c']);
  });

  it('stops waiting when the request is aborted, and a failed action releases the lock', async () => {
    const locks = new TabActionLocks();
    const first = deferred();
    const a = locks.run(1, () => first.promise.then(() => Promise.reject(new Error('boom'))), {
      timeoutMs: 1000,
    });
    const abort = new AbortController();
    const waiting = locks.run(1, async () => 'never', { timeoutMs: 1000, signal: abort.signal });
    abort.abort(new Error('paused'));
    await expect(waiting).rejects.toThrow('paused');
    first.resolve();
    await expect(a).rejects.toThrow('boom');
    await expect(locks.run(1, async () => 'next', { timeoutMs: 100 })).resolves.toBe('next');
  });
});
