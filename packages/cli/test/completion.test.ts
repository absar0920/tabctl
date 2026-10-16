import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COMMANDS, kebab } from '@tabctl/protocol';
import { describe, expect, it } from 'vitest';
import { buildCompletionModel, renderCompletion } from '../src/completion.js';

const dir = mkdtempSync(join(tmpdir(), 'tabctl-completion-'));
const bashScript = join(dir, 'tabctl.bash');
writeFileSync(bashScript, renderCompletion('bash'));

/** Runs the generated bash completion for a command line (the cursor is at its end). */
function complete(line: string): string[] {
  const words = line.split(' ');
  const script = `source ${JSON.stringify(bashScript)}
COMP_WORDS=(${words.map((w) => `'${w}'`).join(' ')})
COMP_CWORD=${words.length - 1}
_tabctl
printf '%s\\n' "\${COMPREPLY[@]}"`;
  return execFileSync('bash', ['-c', script], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

const has = (shell: string) => spawnSync('which', [shell]).status === 0;

describe('completion model', () => {
  it('covers every command path and alias with its flags', () => {
    const model = buildCompletionModel();
    for (const c of COMMANDS) {
      for (const path of [c.cli.path, ...c.cli.aliases]) {
        const key = path.join(' ');
        expect(model.flags.get(key), key).toBeDefined();
        for (const p of Object.keys(c.params.properties)) {
          expect(model.flags.get(key), key).toContain(`--${kebab(p)}`);
        }
      }
    }
    expect(model.children.get('')?.has('tab')).toBe(true);
    expect(model.children.get('tab')?.has('open')).toBe(true);
    expect(model.values.get('tab open --wait')).toEqual(['none', 'domcontentloaded', 'load', 'networkidle']);
  });

  it('rejects unknown shells', () => {
    expect(() => renderCompletion('tcsh')).toThrow(/Unsupported shell/);
  });
});

describe('bash completion', () => {
  it('is valid bash', () => {
    expect(spawnSync('bash', ['-n', bashScript]).status).toBe(0);
  });

  it('completes top-level commands and sub-commands', () => {
    expect(complete('tabctl ta')).toEqual(expect.arrayContaining(['tab', 'tabs']));
    expect(complete('tabctl tab o')).toEqual(['open']);
    expect(complete('tabctl daemon ')).toEqual(expect.arrayContaining(['start', 'stop', 'logs', 'status']));
    expect(complete('tabctl completion ')).toEqual(['bash', 'zsh', 'fish']);
  });

  it('completes flags of the current command and enum values', () => {
    expect(complete('tabctl tab open --ac')).toEqual(['--active']);
    expect(complete('tabctl tab open --wait ')).toEqual(['none', 'domcontentloaded', 'load', 'networkidle']);
    expect(complete('tabctl screenshot --format ')).toEqual(['png', 'jpeg', 'webp']);
    expect(complete('tabctl launch --browser f')).toEqual(['firefox']);
    expect(complete('tabctl tools --format a')).toEqual(['anthropic']);
  });

  it('skips global flag values when finding the command', () => {
    expect(complete('tabctl -b work tab cl')).toEqual(['close']);
    expect(complete('tabctl --json click --but')).toEqual(['--button']);
  });
});

describe.runIf(has('zsh'))('zsh completion', () => {
  it('is valid zsh', () => {
    const file = join(dir, '_tabctl');
    writeFileSync(file, renderCompletion('zsh'));
    expect(spawnSync('zsh', ['-n', file]).status).toBe(0);
  });
});

describe.runIf(has('fish'))('fish completion', () => {
  it('is valid fish', () => {
    const file = join(dir, 'tabctl.fish');
    writeFileSync(file, renderCompletion('fish'));
    expect(spawnSync('fish', ['--no-execute', file]).status).toBe(0);
  });
});

describe('zsh and fish scripts', () => {
  it('contain the same command tree', () => {
    const zsh = renderCompletion('zsh');
    const fish = renderCompletion('fish');
    expect(zsh.startsWith('#compdef tabctl')).toBe(true);
    expect(zsh).toContain(`"tab") print -rl -- `);
    expect(zsh).toContain('compdef _tabctl tabctl');
    expect(fish).toContain("case 'tab open'");
    expect(fish).toContain('complete -c tabctl');
    // No unescaped single quotes inside fish/zsh descriptions.
    for (const line of fish.split('\n').filter((l) => l.includes("printf '%s\\n'"))) {
      expect((line.match(/'/g) ?? []).length % 2, line).toBe(0);
    }
  });
});
