import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

/** Absolute paths of the build outputs the suite drives (never the TypeScript sources). */
export const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
export const FIXTURES_DIR = join(REPO_ROOT, 'tests/e2e/fixtures');
export const CLI_BIN = join(REPO_ROOT, 'packages/cli/dist/tabctl.mjs');
export const DAEMON_BIN = join(REPO_ROOT, 'packages/daemon/dist/tabctld.js');
export const EXTENSION_DIR = join(REPO_ROOT, 'packages/extension/dist/chrome');
export const FIREFOX_EXTENSION_DIR = join(REPO_ROOT, 'packages/extension/dist/firefox');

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

/**
 * Firefox for the Firefox suite: `TABCTL_FIREFOX` (must exist), else the `pnpm setup:firefox` install
 * (`$XDG_CACHE_HOME|~/.cache/tabctl/firefox/firefox`), else `firefox` on PATH. Undefined when none.
 */
export function findFirefox(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.TABCTL_FIREFOX) {
    if (!existsSync(env.TABCTL_FIREFOX))
      throw new Error(`TABCTL_FIREFOX=${env.TABCTL_FIREFOX} does not exist.`);
    return env.TABCTL_FIREFOX;
  }
  const cache = env.XDG_CACHE_HOME || join(homedir(), '.cache');
  const candidates = [
    join(cache, 'tabctl', 'firefox', 'firefox'),
    ...(env.PATH ?? '')
      .split(delimiter)
      .filter(Boolean)
      .map((dir) => join(dir, 'firefox')),
  ];
  return candidates.find((path) => existsSync(path));
}
