import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { launchChrome } from './harness/browser.js';
import { ensureBuilt } from './harness/build.js';
import { cliFor, type E2eContext } from './harness/context.js';
import { startDaemon } from './harness/daemon.js';
import { startFixtureServer } from './harness/fixture-server.js';
import { ProcessManager } from './harness/processes.js';

/**
 * Shared environment of the whole suite: fixture server, real daemon on a random port with its own
 * config dir, and one headless Chrome for Testing with the built extension. Test files that need
 * more browsers launch them with the same helpers.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  ensureBuilt();
  const processes = new ProcessManager();
  const root = await mkdtemp(join(tmpdir(), 'tabctl-e2e-'));
  const configDir = join(root, 'config');
  const keep = process.env.TABCTL_E2E_KEEP === '1';
  const fixtures = await startFixtureServer();
  const teardown = async () => {
    await processes.killAll();
    await fixtures.close();
    if (!keep) await rm(root, { recursive: true, force: true, maxRetries: 3 });
    else console.log(`[e2e] kept ${root}`);
  };
  try {
    const daemon = await startDaemon(processes, configDir);
    const cli = cliFor({ configDir });
    const label = 'e2e-main';
    const token = (await readFile(join(configDir, 'token'), 'utf8')).trim();
    const browser = await launchChrome(processes, cli, {
      dir: join(root, 'browser-main'),
      daemonPort: daemon.port,
      token,
      label,
    });
    const context: E2eContext = {
      root,
      configDir,
      daemonPort: daemon.port,
      daemonPid: daemon.process.pid,
      token,
      daemonLog: join(configDir, 'daemon.log'),
      fixtureOrigin: fixtures.origin,
      label,
      instance: browser.instance,
      browserPid: browser.process.pid,
      downloadDir: browser.downloadDir,
    };
    project.provide('e2e', context);
  } catch (error) {
    await teardown();
    throw error;
  }
  return teardown;
}
