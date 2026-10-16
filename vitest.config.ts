import { defineConfig } from 'vitest/config';

/**
 * Unit tests for every package. Workspace packages resolve to their TypeScript sources through the
 * `@tabctl/source` export condition, so tests never depend on a prior build.
 */
const unit = (name: string, dir: string) => ({
  extends: true as const,
  test: { name, include: [`${dir}/test/**/*.test.ts`] },
});

export default defineConfig({
  // Tests run in Vite's SSR environment, whose resolver only honours `ssr.resolve` conditions.
  resolve: { conditions: ['@tabctl/source'] },
  ssr: { resolve: { conditions: ['@tabctl/source'] } },
  test: {
    projects: [
      unit('di', 'packages/di'),
      unit('protocol', 'packages/protocol'),
      unit('client', 'packages/client'),
      unit('daemon', 'packages/daemon'),
      unit('cli', 'packages/cli'),
      unit('extension', 'packages/extension'),
    ],
    passWithNoTests: true,
  },
});
