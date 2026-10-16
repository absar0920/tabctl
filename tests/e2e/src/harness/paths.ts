import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** Absolute paths of the build outputs the suite drives (never the TypeScript sources). */
export const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
export const FIXTURES_DIR = join(REPO_ROOT, 'tests/e2e/fixtures');
export const CLI_BIN = join(REPO_ROOT, 'packages/cli/dist/tabctl.mjs');
export const DAEMON_BIN = join(REPO_ROOT, 'packages/daemon/dist/tabctld.js');
export const EXTENSION_DIR = join(REPO_ROOT, 'packages/extension/dist/chrome');

/** Chrome for Testing: `TABCTL_CHROME`, else the newest Playwright `chromium-*` download. */
export function findChrome(env: NodeJS.ProcessEnv = process.env): string {
  if (env.TABCTL_CHROME) return env.TABCTL_CHROME;
  const base = join(homedir(), '.cache', 'ms-playwright');
  const dirs = existsSync(base)
    ? readdirSync(base)
        .filter((d) => /^chromium-\d+$/.test(d))
        .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
    : [];
  for (const dir of dirs) {
    const bin = join(base, dir, 'chrome-linux64', 'chrome');
    if (existsSync(bin)) return bin;
  }
  throw new Error(
    'Chrome for Testing not found: set TABCTL_CHROME or run `npx playwright install chromium`.',
  );
}
