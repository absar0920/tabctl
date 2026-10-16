import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CLI_BIN, DAEMON_BIN, EXTENSION_DIR, FIREFOX_EXTENSION_DIR, REPO_ROOT } from './paths.js';

const ARTIFACTS = [
  CLI_BIN,
  DAEMON_BIN,
  join(EXTENSION_DIR, 'background.js'),
  join(EXTENSION_DIR, 'page-agent.js'),
  join(FIREFOX_EXTENSION_DIR, 'background.js'),
  join(FIREFOX_EXTENSION_DIR, 'manifest.json'),
];
const SOURCES = ['di', 'protocol', 'client', 'daemon', 'cli', 'extension'].flatMap((p) => [
  join(REPO_ROOT, 'packages', p, 'src'),
  join(REPO_ROOT, 'packages', p, 'scripts'),
  join(REPO_ROOT, 'packages', p, 'build.mjs'),
]);

function newestMtime(path: string): number {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = 0;
  for (const entry of readdirSync(path)) newest = Math.max(newest, newestMtime(join(path, entry)));
  return newest;
}

/** True when an artifact is missing or older than any package source. */
export function buildIsStale(): boolean {
  const oldestArtifact = Math.min(...ARTIFACTS.map((a) => (existsSync(a) ? statSync(a).mtimeMs : 0)));
  return oldestArtifact === 0 || SOURCES.some((s) => newestMtime(s) > oldestArtifact);
}

/**
 * Builds every package before the suite (the tests drive the bundled binaries, never sources).
 * `TABCTL_E2E_BUILD=always|never|auto` (default auto: only when stale).
 */
export function ensureBuilt(mode = process.env.TABCTL_E2E_BUILD ?? 'auto'): void {
  if (mode === 'never' || (mode === 'auto' && !buildIsStale())) return;
  const pnpm = existsSync(join(homedir(), '.local/bin/pnpm')) ? join(homedir(), '.local/bin/pnpm') : 'pnpm';
  const result = spawnSync(pnpm, ['--filter', './packages/**', 'build'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) throw new Error(`build failed (exit ${result.status ?? result.error?.message})`);
}
