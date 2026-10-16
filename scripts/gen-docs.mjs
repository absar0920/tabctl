#!/usr/bin/env node
// Regenerates docs/cli-reference.md from the command registry. `--check` exits 1 when it is stale.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { renderCliReference } = await import('../packages/protocol/dist/index.js');
const target = fileURLToPath(new URL('../docs/cli-reference.md', import.meta.url));
const next = renderCliReference();

if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(target, 'utf8');
  } catch {}
  if (current !== next) {
    console.error('docs/cli-reference.md is stale: run `pnpm gen:docs`.');
    process.exit(1);
  }
  console.log('docs/cli-reference.md is up to date.');
} else {
  writeFileSync(target, next);
  console.log(`wrote ${target}`);
}
