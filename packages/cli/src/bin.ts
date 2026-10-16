#!/usr/bin/env node
import module from 'node:module';
import { TABCTL_VERSION } from '@tabctl/protocol/version';

const argv = process.argv.slice(2);
const isVersion = (a: string) => a === '--version' || a === '-V';
if (argv.some(isVersion) && argv.every((a) => isVersion(a) || a === '--json')) {
  // Fast path (`tabctl --version [--json]`): no registry, no container.
  process.stdout.write(
    argv.includes('--json')
      ? `${JSON.stringify({ ok: true, result: { version: TABCTL_VERSION } })}\n`
      : `${TABCTL_VERSION}\n`,
  );
} else {
  // Cache V8 code for the bundle between runs (cuts cold start); a no-op where unsupported.
  module.enableCompileCache?.();
  const { main } = await import('./main.js');
  const code = await main(argv);
  // Everything is flushed by main(); exit even if a stray handle (socket, timer) is still open.
  process.exit(code);
}
