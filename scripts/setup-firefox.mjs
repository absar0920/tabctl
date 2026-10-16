#!/usr/bin/env node
// Installs the latest Firefox release for Linux without root, where `tabctl launch --browser firefox`
// and the Firefox E2E suite look for it first: $XDG_CACHE_HOME/tabctl/firefox (default ~/.cache/tabctl/firefox).
//
//   pnpm setup:firefox                 install, or update when Mozilla has a newer release
//   options: --channel release|esr     (default release)
//            --dir <path>              install into <path>/firefox instead of the cache directory
//            --force                   reinstall even when the installed version is current
//            --no-verify               skip the headless start-up check
//
// The archive (.tar.xz, older releases .tar.bz2) is unpacked next to the old install and swapped in
// only once it is complete. The check starts Firefox headless once (taking a screenshot of a data: URL)
// so missing shared libraries are reported now, with their names, instead of on the first launch.
import { spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, open, rename, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : argv[i + 1];
};
const flag = (name) => argv.includes(`--${name}`);
if (flag('help') || flag('h')) {
  console.log(
    'usage: pnpm setup:firefox [--channel release|esr] [--dir <path>] [--force] [--no-verify]\n' +
      'Installs Firefox into ~/.cache/tabctl/firefox (Linux x86_64/aarch64, no root needed).',
  );
  process.exit(0);
}

const PLATFORMS = { x64: 'linux64', arm64: 'linux64-aarch64' };
const PRODUCTS = { release: 'firefox-latest-ssl', esr: 'firefox-esr-latest-ssl' };
const channel = opt('channel', 'release');
const os = PLATFORMS[process.arch];
if (process.platform !== 'linux' || !os) {
  console.error(
    `setup:firefox installs Linux builds only (this is ${process.platform}/${process.arch}).\n` +
      'Install Firefox the usual way; `tabctl launch --browser firefox` finds it on PATH and in the standard\n' +
      'application folders, or point TABCTL_FIREFOX at the executable.',
  );
  process.exit(1);
}
if (!PRODUCTS[channel]) {
  console.error(`unknown --channel "${channel}" (release or esr)`);
  process.exit(2);
}

const cacheHome = process.env.XDG_CACHE_HOME || join(homedir(), '.cache');
const root = resolve(opt('dir', join(cacheHome, 'tabctl')));
const target = join(root, 'firefox');
const binary = join(target, 'firefox');
const source = `https://download.mozilla.org/?product=${PRODUCTS[channel]}&os=${os}&lang=en-US`;

/** `Version=` of an unpacked Firefox (application.ini), or undefined. */
function installedVersion(dir) {
  try {
    return /^Version=(.+)$/m.exec(readFileSync(join(dir, 'application.ini'), 'utf8'))?.[1]?.trim();
  } catch {
    return undefined;
  }
}

/** Follows download.mozilla.org's redirect to learn the release URL (and its version) without downloading. */
async function resolveRelease() {
  const res = await fetch(source, { method: 'HEAD', redirect: 'follow' });
  if (!res.ok) throw new Error(`${source} answered HTTP ${res.status}`);
  const version = /\/releases\/([^/]+)\//.exec(res.url)?.[1];
  return { url: res.url, version, bytes: Number(res.headers.get('content-length')) || undefined };
}

/** Compression of a downloaded archive from its magic bytes. */
async function archiveKind(file) {
  const handle = await open(file, 'r');
  try {
    const { buffer } = await handle.read(Buffer.alloc(6), 0, 6, 0);
    if (buffer.equals(Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])))
      return { flag: '-xJf', name: 'tar.xz' };
    if (buffer.subarray(0, 3).toString('latin1') === 'BZh') return { flag: '-xjf', name: 'tar.bz2' };
    throw new Error(`unknown archive format (starts with ${buffer.toString('hex')})`);
  } finally {
    await handle.close();
  }
}

/** Shared libraries libxul.so cannot resolve (searching the Firefox directory first, as Firefox does). */
function missingLibraries(dir) {
  const ldd = spawnSync('ldd', [join(dir, 'libxul.so')], {
    encoding: 'utf8',
    env: { ...process.env, LD_LIBRARY_PATH: [dir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') },
  });
  if (ldd.error) return [];
  return (ldd.stdout ?? '')
    .split('\n')
    .filter((line) => /not found/.test(line))
    .map((line) => line.trim());
}

/** Starts Firefox headless once with a throwaway profile; returns an error message or undefined. */
async function verify(dir) {
  const version = spawnSync(join(dir, 'firefox'), ['--headless', '--version'], { encoding: 'utf8' });
  if (version.status !== 0) return `\`firefox --version\` failed: ${version.stderr || version.error}`;
  const scratch = await mkdtemp(join(tmpdir(), 'tabctl-firefox-check-'));
  try {
    const shot = join(scratch, 'check.png');
    await mkdir(join(scratch, 'profile'));
    const run = spawnSync(
      join(dir, 'firefox'),
      [
        '--headless',
        '--no-remote',
        '--profile',
        join(scratch, 'profile'),
        '--screenshot',
        shot,
        'data:text/html,<h1>tabctl</h1>',
      ],
      { encoding: 'utf8', timeout: 90_000, env: { ...process.env, MOZ_HEADLESS: '1' } },
    );
    if (existsSync(shot)) return undefined;
    const missing = missingLibraries(dir);
    const tail = `${run.stderr ?? ''}${run.stdout ?? ''}`.trim().split('\n').slice(-8).join('\n');
    return [
      `headless start-up failed (exit ${run.status ?? run.signal ?? run.error?.message}).`,
      missing.length > 0 ? `missing shared libraries:\n  ${missing.join('\n  ')}` : '',
      tail ? `output:\n${tail}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

const current = installedVersion(target);
const release = await resolveRelease();
console.log(`Firefox ${channel}: ${release.version ?? '?'} (${release.url})`);
// application.ini says 153.5.0 where the ESR release path says 153.5.0esr.
if (current && current === release.version?.replace(/esr$/, '') && !flag('force')) {
  console.log(`already installed: ${binary} (${current}); use --force to reinstall.`);
} else {
  await mkdir(root, { recursive: true });
  const work = await mkdtemp(join(root, '.firefox-download-'));
  try {
    const archive = join(work, 'firefox.archive');
    const mb = release.bytes ? ` (${(release.bytes / 1e6).toFixed(0)} MB)` : '';
    console.log(`downloading${mb}…`);
    const res = await fetch(release.url);
    if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(archive));
    const kind = await archiveKind(archive);
    const unpacked = join(work, 'unpacked');
    await mkdir(unpacked);
    console.log(`unpacking ${kind.name}…`);
    const tar = spawnSync('tar', [kind.flag, archive, '-C', unpacked], { encoding: 'utf8' });
    if (tar.status !== 0) {
      throw new Error(
        `tar ${kind.flag} failed: ${tar.stderr || tar.error}${kind.name === 'tar.xz' ? ' (is xz installed?)' : ''}`,
      );
    }
    if (!existsSync(join(unpacked, 'firefox', 'firefox')))
      throw new Error('the archive has no firefox/firefox');
    await rm(archive);
    // Swap: the old install is removed only once the new one is in place.
    const previous = join(work, 'previous');
    if (existsSync(target)) await rename(target, previous);
    await rename(join(unpacked, 'firefox'), target);
    console.log(
      `installed ${binary} (${installedVersion(target) ?? '?'})${current ? `, replacing ${current}` : ''}`,
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (!flag('no-verify')) {
  const problem = await verify(target);
  if (problem) {
    console.error(`\nFirefox is installed but does not start here: ${problem}`);
    console.error(
      'Install the missing libraries with your package manager (e.g. libgtk-3-0 libdbus-glib-1-2 libasound2 libx11-xcb1),\n' +
        'or try the ESR build: pnpm setup:firefox --channel esr',
    );
    process.exit(1);
  }
  console.log('verified: headless Firefox starts.');
}
const custom = resolve(join(cacheHome, 'tabctl')) !== root;
console.log(
  custom
    ? `\nReady. Point tabctl at it: export TABCTL_FIREFOX=${binary}`
    : '\nReady. `tabctl launch --browser firefox [--headless]` and the Firefox E2E suite find it automatically\n' +
        '(TABCTL_FIREFOX=<path> overrides).',
);
