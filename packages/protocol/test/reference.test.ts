import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COMMANDS, getCommand, renderCliReference, usageOf } from '../src/index.js';

describe('CLI reference', () => {
  it('docs/cli-reference.md is up to date (run `pnpm gen:docs` when this fails)', () => {
    const file = readFileSync(new URL('../../../docs/cli-reference.md', import.meta.url), 'utf8');
    expect(file === renderCliReference(), 'docs/cli-reference.md is stale: run `pnpm gen:docs`').toBe(true);
  });

  it('documents every command', () => {
    const md = renderCliReference();
    for (const c of COMMANDS) expect(md).toContain(`### \`tabctl ${c.cli.path.join(' ')}\``);
  });

  it('renders usage lines with required, optional and variadic positionals', () => {
    expect(usageOf(getCommand('tab.open') as never)).toBe('tabctl tab open [url] [flags]');
    expect(usageOf(getCommand('el.fill') as never)).toBe('tabctl el fill <locator> <value> [flags]');
    expect(usageOf(getCommand('el.select') as never)).toBe('tabctl el select <locator> <values...> [flags]');
  });
});
