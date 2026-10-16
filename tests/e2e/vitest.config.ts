import { defineConfig } from 'vitest/config';

/** End-to-end suite: real browser + extension + daemon + CLI. Runs serially; browsers are heavy. */
export default defineConfig({
  test: {
    name: 'e2e',
    root: import.meta.dirname,
    include: ['src/**/*.e2e.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    passWithNoTests: true,
  },
});
