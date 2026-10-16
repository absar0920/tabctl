// Bundles the tabctl binary (dist/tabctl.mjs + lazily loaded chunks) and the daemon it spawns
// (dist/tabctld.mjs), so the CLI starts fast and runs without workspace resolution.
import { chmod, mkdir, readdir, rm } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';

// `--outdir <dir>` lets tests bundle into a temporary directory.
const { values } = parseArgs({ options: { outdir: { type: 'string' }, analyze: { type: 'boolean' } } });
const dist = values.outdir
  ? `${values.outdir.replace(/\/$/, '')}/`
  : new URL('./dist/', import.meta.url).pathname;
const src = (path) => new URL(path, import.meta.url).pathname;

await mkdir(dist, { recursive: true });
// Remove stale chunks from earlier builds (their names carry content hashes).
for (const file of await readdir(dist).catch(() => [])) {
  if (/-[A-Z0-9]{8}\.mjs(\.map)?$/.test(file)) await rm(dist + file);
}

/**
 * Loads Node built-ins through the CommonJS `require` (from the banner) instead of ESM imports: an
 * ESM import materialises the whole module namespace, which for `node:fs` eagerly loads the streams
 * stack. Measured: ~8 ms less start-up per command.
 */
const builtinsViaRequire = {
  name: 'builtins-via-require',
  setup(b) {
    b.onResolve({ filter: /^node:/ }, (args) =>
      // The require() inside the shim itself stays a real (external) require.
      args.namespace === 'builtin'
        ? { path: args.path, external: true }
        : { path: args.path, namespace: 'builtin' },
    );
    b.onLoad({ filter: /.*/, namespace: 'builtin' }, (args) => ({
      contents: `module.exports = require(${JSON.stringify(args.path)});`,
      loader: 'js',
    }));
  },
};

const shared = {
  plugins: [builtinsViaRequire],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  conditions: ['@tabctl/source'],
  // ws' optional native add-ons stay external (ws falls back to JS).
  external: ['bufferutil', 'utf-8-validate'],
  banner: {
    js: "import { createRequire as __tabctlRequire } from 'node:module';\nconst require = __tabctlRequire(import.meta.url);",
  },
  outExtension: { '.js': '.mjs' },
  sourcemap: 'linked',
  legalComments: 'none',
  logLevel: 'warning',
  metafile: true,
};

const cli = await build({
  ...shared,
  entryPoints: { tabctl: src('./src/bin.ts') },
  outdir: dist,
  splitting: true,
  chunkNames: '[name]-[hash]',
  minify: true,
});
await build({ ...shared, entryPoints: { tabctld: src('../daemon/src/bin.ts') }, outdir: dist });
await chmod(`${dist}tabctl.mjs`, 0o755);
await chmod(`${dist}tabctld.mjs`, 0o755);

if (values.analyze) {
  for (const [file, out] of Object.entries(cli.metafile.outputs)) {
    if (file.endsWith('.mjs')) console.log(`${(out.bytes / 1024).toFixed(0).padStart(6)} KB  ${file}`);
  }
}
