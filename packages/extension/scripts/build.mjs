#!/usr/bin/env node
/**
 * Builds the extension for every target into dist/<target>:
 *   node scripts/build.mjs [--target chrome|firefox] [--dev]
 * Shared code is bundled once per target by esbuild (IIFE, workspace packages from source); only the
 * manifest differs between targets.
 */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as esbuild from 'esbuild';
import { ICON_SIZES, iconPng } from './icons.mjs';
import { createManifest, TARGETS } from './manifest.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: { target: { type: 'string', multiple: true }, dev: { type: 'boolean', default: false } },
});
const targets = values.target?.length ? values.target : TARGETS;
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));

const ENTRIES = {
  background: 'src/background/index.ts',
  // Injected into pages on demand (isolated world); see src/page/index.ts.
  'page-agent': 'src/page/index.ts',
  'popup/popup': 'src/popup/popup.ts',
  'options/options': 'src/options/options.ts',
};
const STATIC = [
  'popup/popup.html',
  'popup/popup.css',
  'options/options.html',
  'options/options.css',
  'static/common.css',
];
const ESBUILD_TARGET = { chrome: ['chrome120'], firefox: ['firefox140'] };

const started = performance.now();
for (const target of targets) {
  if (!TARGETS.includes(target))
    throw new Error(`Unknown target "${target}" (expected ${TARGETS.join(', ')})`);
  const out = join(root, 'dist', target);
  await rm(out, { recursive: true, force: true });
  await mkdir(join(out, 'icons'), { recursive: true });
  await esbuild.build({
    absWorkingDir: root,
    entryPoints: ENTRIES,
    outdir: out,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ESBUILD_TARGET[target],
    conditions: ['@tabctl/source'],
    minifySyntax: !values.dev,
    minifyWhitespace: !values.dev,
    sourcemap: values.dev ? 'inline' : false,
    legalComments: 'none',
    define: { 'process.env.NODE_ENV': values.dev ? '"development"' : '"production"' },
    logLevel: 'warning',
  });
  await Promise.all([
    ...STATIC.map((file) => cp(join(root, 'src', file), join(out, file), { recursive: true })),
    ...ICON_SIZES.map((size) => writeFile(join(out, 'icons', `icon-${size}.png`), iconPng(size))),
    writeFile(join(out, 'manifest.json'), `${JSON.stringify(createManifest(target, pkg), null, 2)}\n`),
  ]);
  console.log(`built ${target} → ${out}`);
}
console.log(`done in ${Math.round(performance.now() - started)} ms`);
