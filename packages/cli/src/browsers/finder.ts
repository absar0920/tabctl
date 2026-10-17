import {
  accessSync,
  closeSync,
  constants,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { basename, delimiter, join } from 'node:path';
import { ENV } from '@tabctl/protocol';

/** Environment variable naming the Firefox executable `tabctl launch --browser firefox` uses. */
export const FIREFOX_ENV = 'TABCTL_FIREFOX';

/**
 * Directory `pnpm setup:firefox` (scripts/setup-firefox.mjs) unpacks the Firefox release into:
 * `$XDG_CACHE_HOME/tabctl/firefox`, else `~/.cache/tabctl/firefox`.
 */
export function firefoxCacheDir(env: Readonly<Record<string, string | undefined>>, home: string): string {
  return join(env.XDG_CACHE_HOME || join(home, '.cache'), 'tabctl', 'firefox');
}

/**
 * How to install a Chrome for Testing that {@link SystemBrowserFinder} finds. `@puppeteer/browsers`
 * installs into the current directory unless given `--path`.
 */
export const INSTALL_CHROME =
  'npx @puppeteer/browsers install chrome@stable --path ~/.cache/puppeteer (or npx playwright install chromium)';

/** Browser families `tabctl launch --browser` understands. */
export const BROWSER_KINDS = ['chrome', 'chromium', 'edge', 'brave', 'vivaldi', 'opera', 'firefox'] as const;
export type BrowserKind = (typeof BROWSER_KINDS)[number];

export interface BrowserBinary {
  kind: BrowserKind;
  /** Human name, e.g. "Chrome for Testing". */
  name: string;
  path: string;
  engine: 'chromium' | 'gecko';
  /**
   * Whether `--load-extension` works. Branded Google Chrome 137+ ignores it; Chrome for Testing,
   * Chromium and the other Chromium browsers honour it.
   */
  loadsUnpacked: boolean;
  /**
   * Name of the snap package when the browser is a strictly confined snap (Ubuntu's `chromium`,
   * `firefox`). A snap cannot read hidden directories in `$HOME` (`~/.config/tabctl`) nor the host's
   * `/tmp`, so `tabctl launch` keeps its profile under `~/snap/<name>/common/`.
   */
  snap?: string;
}

const SNAP_LAUNCHER = '/usr/bin/snap';

/**
 * The snap package behind an executable: `/snap/bin/<name>[.<app>]`, a symlink into `/snap` (or to
 * `/usr/bin/snap`, which is how `/snap/bin` entries are implemented), or a small shell wrapper that
 * execs `/snap/bin/<name>` (Ubuntu's `/usr/bin/chromium-browser`). Undefined for anything else.
 */
export function snapName(path: string): string | undefined {
  const fromSnapBin = (p: string) => /^\/snap\/bin\/([a-z0-9][a-z0-9-]*)/.exec(p)?.[1];
  const direct = fromSnapBin(path);
  if (direct) return direct;
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    return undefined;
  }
  if (real === SNAP_LAUNCHER) return basename(path).split('.')[0];
  const inSnap = /^\/snap\/([a-z0-9][a-z0-9-]*)\//.exec(real)?.[1];
  if (inSnap && inSnap !== 'bin' && inSnap !== 'core' && !/^core\d+$/.test(inSnap)) return inSnap;
  // A shell wrapper: read its head only (browser binaries are hundreds of MiB).
  let head = '';
  try {
    const fd = openSync(real, 'r');
    try {
      const buffer = Buffer.alloc(4096);
      head = buffer.toString('utf8', 0, readSync(fd, buffer, 0, buffer.length, 0));
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
  if (!head.startsWith('#!')) return undefined;
  return /\/snap\/bin\/([a-z0-9][a-z0-9-]*)/.exec(head)?.[1];
}

/** Locates browser executables. Tests inject a fake. */
export interface BrowserFinder {
  /** All browsers found on this machine, best first per kind. */
  findAll(): BrowserBinary[];
  /** The best browser of a kind (`chrome` prefers Chrome for Testing, then Chromium, then Chrome). */
  find(kind: BrowserKind): BrowserBinary | undefined;
  /** Whether Chromium's sandbox can work here (false as root or with unprivileged user namespaces off). */
  chromiumSandbox(): boolean;
}

interface Candidate {
  kind: BrowserKind;
  name: string;
  engine: 'chromium' | 'gecko';
  loadsUnpacked: boolean;
  /** Command names searched on PATH. */
  commands: readonly string[];
  /** Absolute paths (macOS/Windows/Linux packages). */
  paths: readonly string[];
}

const pf = (env: Readonly<Record<string, string | undefined>>, rel: string): string[] =>
  [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]
    .filter(Boolean)
    .map((base) => join(base as string, rel));

/** Search table: order matters (first match wins within a kind; `chrome` falls back to Chromium). */
const candidates = (env: Readonly<Record<string, string | undefined>>): Candidate[] => [
  {
    kind: 'chrome',
    name: 'Chrome for Testing',
    engine: 'chromium',
    loadsUnpacked: true,
    commands: [],
    paths: ['/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'],
  },
  {
    kind: 'chromium',
    name: 'Chromium',
    engine: 'chromium',
    loadsUnpacked: true,
    commands: ['chromium', 'chromium-browser'],
    paths: [
      '/snap/bin/chromium',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      ...pf(env, 'Chromium/Application/chrome.exe'),
    ],
  },
  {
    kind: 'chrome',
    name: 'Google Chrome',
    engine: 'chromium',
    loadsUnpacked: false,
    commands: ['google-chrome-stable', 'google-chrome', 'google-chrome-beta', 'google-chrome-unstable'],
    paths: [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      ...pf(env, 'Google/Chrome/Application/chrome.exe'),
    ],
  },
  {
    kind: 'edge',
    name: 'Microsoft Edge',
    engine: 'chromium',
    loadsUnpacked: true,
    commands: ['microsoft-edge-stable', 'microsoft-edge', 'microsoft-edge-beta', 'microsoft-edge-dev'],
    paths: [
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      ...pf(env, 'Microsoft/Edge/Application/msedge.exe'),
    ],
  },
  {
    kind: 'brave',
    name: 'Brave',
    engine: 'chromium',
    loadsUnpacked: true,
    commands: ['brave-browser', 'brave', 'brave-browser-stable'],
    paths: [
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      ...pf(env, 'BraveSoftware/Brave-Browser/Application/brave.exe'),
    ],
  },
  {
    kind: 'vivaldi',
    name: 'Vivaldi',
    engine: 'chromium',
    loadsUnpacked: true,
    commands: ['vivaldi-stable', 'vivaldi'],
    paths: [
      '/Applications/Vivaldi.app/Contents/MacOS/Vivaldi',
      ...pf(env, 'Vivaldi/Application/vivaldi.exe'),
    ],
  },
  {
    kind: 'opera',
    name: 'Opera',
    engine: 'chromium',
    loadsUnpacked: true,
    commands: ['opera', 'opera-stable'],
    paths: ['/Applications/Opera.app/Contents/MacOS/Opera', ...pf(env, 'Programs/Opera/opera.exe')],
  },
  {
    kind: 'firefox',
    name: 'Firefox',
    engine: 'gecko',
    loadsUnpacked: true,
    commands: ['firefox', 'firefox-esr', 'firefox-developer-edition', 'firefox-nightly'],
    paths: [
      '/snap/bin/firefox',
      '/Applications/Firefox.app/Contents/MacOS/firefox',
      ...pf(env, 'Mozilla Firefox/firefox.exe'),
    ],
  },
];

const executable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** First executable named `command` on PATH. */
export function which(
  command: string,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (dir === '') continue;
    const path = join(dir, command);
    if (executable(path)) return path;
  }
  return undefined;
}

/** Playwright/Puppeteer cache layouts that hold Chrome for Testing / Chromium builds. */
const CFT_LAYOUTS: readonly { root: string; prefix: string; tail: readonly string[] }[] = [
  {
    root: '.cache/ms-playwright',
    prefix: 'chromium-',
    tail: [
      'chrome-linux64/chrome',
      'chrome-linux/chrome',
      'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
      'chrome-win/chrome.exe',
    ],
  },
  {
    root: '.cache/puppeteer/chrome',
    prefix: '',
    tail: [
      'chrome-linux64/chrome',
      'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-win64/chrome.exe',
    ],
  },
];

/** Version-ish sort key: the trailing number of a directory name (chromium-1248, linux-131.0.6778.85). */
const versionKey = (name: string): number[] => (name.match(/\d+/g) ?? []).map(Number);
const byVersionDesc = (a: string, b: string): number => {
  const ka = versionKey(a);
  const kb = versionKey(b);
  for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
    const d = (kb[i] ?? 0) - (ka[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

export class SystemBrowserFinder implements BrowserFinder {
  readonly #env: Readonly<Record<string, string | undefined>>;
  readonly #home: string;
  #cache: BrowserBinary[] | undefined;

  constructor(env: Readonly<Record<string, string | undefined>>, home: string) {
    this.#env = env;
    this.#home = home;
  }

  find(kind: BrowserKind): BrowserBinary | undefined {
    const all = this.findAll();
    return (
      all.find((b) => b.kind === kind) ??
      (kind === 'chrome' ? all.find((b) => b.kind === 'chromium') : undefined)
    );
  }

  chromiumSandbox(): boolean {
    if (process.platform !== 'linux') return true;
    if (process.getuid?.() === 0) return false;
    const read = (path: string) => {
      try {
        return readFileSync(path, 'utf8').trim();
      } catch {
        return undefined;
      }
    };
    return (
      read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns') !== '1' &&
      read('/proc/sys/kernel/unprivileged_userns_clone') !== '0'
    );
  }

  findAll(): BrowserBinary[] {
    if (this.#cache) return this.#cache;
    const found: BrowserBinary[] = [];
    const seen = new Set<string>();
    const add = (c: Omit<BrowserBinary, 'path'>, path: string) => {
      if (!executable(path)) return;
      // /bin -> /usr/bin and similar symlinks would list one browser twice, and so would a snap
      // reached through /snap/bin and a wrapper script (every /snap/bin entry is a symlink to
      // /usr/bin/snap, which tells snaps apart by argv[0]): one entry per real file or snap.
      const snap = snapName(path);
      const key = snap ? `snap:${snap}` : realpathSync(path);
      if (seen.has(key)) return;
      seen.add(key);
      found.push(snap ? { ...c, path, snap } : { ...c, path });
    };
    const override = this.#env[ENV.chrome];
    if (override) {
      add({ kind: 'chrome', name: `${ENV.chrome}`, engine: 'chromium', loadsUnpacked: true }, override);
    }
    for (const path of this.#cftBuilds()) {
      add({ kind: 'chrome', name: 'Chrome for Testing', engine: 'chromium', loadsUnpacked: true }, path);
    }
    const firefox = { kind: 'firefox', name: 'Firefox', engine: 'gecko', loadsUnpacked: true } as const;
    const firefoxOverride = this.#env[FIREFOX_ENV];
    if (firefoxOverride) add(firefox, firefoxOverride);
    const cached = firefoxCacheDir(this.#env, this.#home);
    add(firefox, join(cached, process.platform === 'win32' ? 'firefox.exe' : 'firefox'));
    const dirs = (this.#env.PATH ?? '').split(delimiter).filter(Boolean);
    for (const c of candidates(this.#env)) {
      const meta = { kind: c.kind, name: c.name, engine: c.engine, loadsUnpacked: c.loadsUnpacked };
      for (const cmd of c.commands) for (const dir of dirs) add(meta, join(dir, cmd));
      for (const path of c.paths) add(meta, path);
    }
    this.#cache = found;
    return found;
  }

  #cftBuilds(): string[] {
    const out: string[] = [];
    for (const layout of CFT_LAYOUTS) {
      const root = join(this.#home, layout.root);
      let entries: string[];
      try {
        entries = readdirSync(root).filter((e) => e.startsWith(layout.prefix) && /\d/.test(e));
      } catch {
        continue;
      }
      // Skip e.g. chromium_headless_shell-*: it cannot load extensions.
      entries = entries.filter((e) => layout.prefix === '' || /^chromium-\d+$/.test(e));
      for (const entry of entries.sort(byVersionDesc)) {
        for (const tail of layout.tail) out.push(join(root, entry, tail));
      }
    }
    return out;
  }
}
