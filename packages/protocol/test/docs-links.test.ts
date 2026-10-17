import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Every relative link in the Markdown documentation resolves: the file (or directory) exists and, for
 * `#fragment` links into Markdown, the target has that heading (GitHub slug) or an explicit `<a id>`.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function markdownFiles(): string[] {
  const files = ['README.md', 'CHANGELOG.md', 'SPEC.md'].map((f) => join(root, f));
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith('.md')) files.push(path);
    }
  };
  walk(join(root, 'docs'));
  for (const pkg of readdirSync(join(root, 'packages'))) {
    const readme = join(root, 'packages', pkg, 'README.md');
    if (existsSync(readme)) files.push(readme);
  }
  return files;
}

/** Markdown without fenced code blocks and inline code spans (links there are examples, not links). */
function prose(markdown: string): string {
  return markdown.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '').replace(/`[^`\n]*`/g, '');
}

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens, duplicates numbered. */
export function slugsOf(markdown: string): Set<string> {
  const slugs = new Set<string>();
  const seen = new Map<string, number>();
  const text = markdown.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '');
  for (const m of text.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = (m[1] ?? '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    slugs.add(n === 0 ? base : `${base}-${n}`);
  }
  for (const m of text.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) slugs.add(m[1] ?? '');
  return slugs;
}

function linksOf(markdown: string): string[] {
  const text = prose(markdown);
  const links: string[] = [];
  for (const m of text.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) links.push(m[1] ?? '');
  for (const m of text.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/gm)) links.push(m[1] ?? '');
  return links;
}

const files = markdownFiles();

describe('documentation links', () => {
  it('finds the documentation', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  for (const file of files) {
    it(`${relative(root, file)}: relative links resolve`, () => {
      const broken: string[] = [];
      for (const link of linksOf(readFileSync(file, 'utf8'))) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue; // https:, mailto:, ...
        const [path = '', fragment] = link.split('#', 2);
        const target = path === '' ? file : resolve(dirname(file), decodeURIComponent(path));
        if (!existsSync(target)) {
          broken.push(`${link} (no such file)`);
          continue;
        }
        if (fragment && target.endsWith('.md') && !slugsOf(readFileSync(target, 'utf8')).has(fragment))
          broken.push(`${link} (no heading or anchor "#${fragment}")`);
      }
      expect(broken, `broken links in ${relative(root, file)}`).toEqual([]);
    });
  }

  it('every page in docs/ is linked from README.md', () => {
    const readme = linksOf(readFileSync(join(root, 'README.md'), 'utf8')).map((l) => l.split('#')[0]);
    const pages = readdirSync(join(root, 'docs')).filter((f) => f.endsWith('.md'));
    expect(pages.filter((p) => !readme.includes(`docs/${p}`))).toEqual([]);
  });

  it('computes GitHub heading slugs', () => {
    expect(slugsOf('## 2. Wire protocol (v1)\n# A\n# A\n### `tabctl el click`\n<a id="cmd-x"></a>')).toEqual(
      new Set(['2-wire-protocol-v1', 'a', 'a-1', 'tabctl-el-click', 'cmd-x']),
    );
  });
});
