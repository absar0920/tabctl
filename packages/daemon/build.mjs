// Bundles the tabctld binary into one file for fast start-up (workspace packages from source).
import { chmod } from 'node:fs/promises';
import { build } from 'esbuild';

const outfile = new URL('./dist/tabctld.js', import.meta.url).pathname;
await build({
  entryPoints: [new URL('./src/bin.ts', import.meta.url).pathname],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  conditions: ['@tabctl/source'],
  // ws is bundled too (skips CJS lexing at start-up); its optional native add-ons stay external.
  external: ['bufferutil', 'utf-8-validate'],
  banner: {
    js: "import { createRequire as __tabctlRequire } from 'node:module';\nconst require = __tabctlRequire(import.meta.url);",
  },
  sourcemap: 'linked',
  legalComments: 'none',
  logLevel: 'warning',
});
await chmod(outfile, 0o755);
