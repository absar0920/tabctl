import { defineConfig } from 'vitest/config';

/**
 * End-to-end suite: real Chrome for Testing + built extension + bundled daemon + bundled CLI.
 * One shared browser/daemon (global setup); files run serially because they share it.
 */
export default defineConfig({
  resolve: { conditions: ['@tabctl/source'] },
  test: {
    name: 'e2e',
    root: import.meta.dirname,
    include: ['src/**/*.e2e.test.ts'],
    globalSetup: ['src/global-setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    // Show console output of passing tests too (the perf smoke test prints its measurements).
    silent: false,
    sequence: { concurrent: false },
  },
});
