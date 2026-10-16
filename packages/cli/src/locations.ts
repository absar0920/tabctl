import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TabctlError } from '@tabctl/protocol';

export type ExtensionTarget = 'chrome' | 'firefox';
export const EXTENSION_TARGETS: readonly ExtensionTarget[] = ['chrome', 'firefox'];

/** Environment variable pointing at a directory holding `chrome/` and `firefox/` extension builds. */
export const EXTENSION_DIR_ENV = 'TABCTL_EXTENSION_DIR';

/** Where the CLI finds the files it ships with: the bundled daemon and the built extension. */
export interface Locations {
  /** The `tabctld` entry script to spawn, or undefined to let @tabctl/client resolve it. */
  daemonEntry(): string | undefined;
  /** Candidate directories of the extension build for a target, best first. */
  extensionCandidates(target: ExtensionTarget): string[];
  /** The built extension directory (contains manifest.json); throws when it is not built. */
  extensionDir(target: ExtensionTarget): string;
  /** `web-ext` binary shipped with the extension package, when present. */
  webExtBinary(): string | undefined;
}

/**
 * Resolves files relative to the running CLI. The bundle lives in `packages/cli/dist/` next to
 * `tabctld.mjs`; sources run from `packages/cli/src/` (tests). In both cases the monorepo's
 * extension build is `../../extension/dist/<target>`; a packaged CLI may ship it as `./extension/<target>`.
 */
export class FileLocations implements Locations {
  readonly #here: string;
  readonly #env: Readonly<Record<string, string | undefined>>;

  constructor(
    env: Readonly<Record<string, string | undefined>>,
    here = dirname(fileURLToPath(import.meta.url)),
  ) {
    this.#env = env;
    this.#here = here;
  }

  daemonEntry(): string | undefined {
    const bundled = join(this.#here, 'tabctld.mjs');
    return existsSync(bundled) ? bundled : undefined;
  }

  extensionCandidates(target: ExtensionTarget): string[] {
    const out: string[] = [];
    const fromEnv = this.#env[EXTENSION_DIR_ENV];
    if (fromEnv) out.push(resolve(fromEnv, target));
    out.push(join(this.#here, 'extension', target), resolve(this.#here, '../../extension/dist', target));
    return out;
  }

  extensionDir(target: ExtensionTarget): string {
    const candidates = this.extensionCandidates(target);
    const found = candidates.find((dir) => existsSync(join(dir, 'manifest.json')));
    if (found) return found;
    throw new TabctlError(
      'E_UNSUPPORTED',
      `The ${target} extension is not built (looked in ${candidates.join(', ')})`,
      {
        hint: `Build it with \`pnpm --filter @tabctl/extension build\`, or set ${EXTENSION_DIR_ENV} to a directory containing ${target}/manifest.json.`,
      },
    );
  }

  webExtBinary(): string | undefined {
    for (const dir of this.extensionCandidates('firefox')) {
      // <pkg>/dist/firefox -> <pkg>/node_modules/.bin/web-ext
      const bin = resolve(dir, '../../node_modules/.bin/web-ext');
      if (existsSync(bin)) return bin;
    }
    return undefined;
  }
}
