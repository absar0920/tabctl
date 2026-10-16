import type { InstanceInfo } from '@tabctl/protocol';
import { Cli } from './cli.js';

/** Serializable description of the shared environment, handed from global setup to test files. */
export interface E2eContext {
  /** Root temp dir of this run (removed at teardown). */
  root: string;
  configDir: string;
  daemonPort: number;
  daemonPid: number;
  /** The daemon's token (also the extensions' pairing token). */
  token: string;
  daemonLog: string;
  fixtureOrigin: string;
  /** Label and instance of the primary browser. */
  label: string;
  instance: InstanceInfo;
  browserPid: number;
  /** Download directory of the primary browser. */
  downloadDir: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    e2e: E2eContext;
  }
}

/** A CLI bound to the shared environment (discovery through `TABCTL_CONFIG_DIR`'s pid file). */
export function cliFor(ctx: Pick<E2eContext, 'configDir'>): Cli {
  return new Cli({ TABCTL_CONFIG_DIR: ctx.configDir });
}

/** `url('/forms.html')` → absolute fixture URL. */
export function fixtureUrl(ctx: Pick<E2eContext, 'fixtureOrigin'>, path: string): string {
  return new URL(path, ctx.fixtureOrigin).href;
}
