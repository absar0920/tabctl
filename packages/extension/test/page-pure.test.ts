import { parseLocator } from '@tabctl/protocol';
import { describe, expect, it } from 'vitest';
import { implicitRole } from '../src/page/aria.js';
import { formatElement, formatHeader, formatMap } from '../src/page/format.js';
import { type MdNode, tidy, toMarkdown } from '../src/page/markdown.js';
import type { MapElement } from '../src/page/protocol.js';
import { newRefTag, REF_TAG_RE, RefStore } from '../src/page/refs.js';
import {
  limitChars,
  nameMatcher,
  normalizeBlock,
  normalizeSpace,
  regexMatcher,
  textMatcher,
  truncate,
} from '../src/page/text.js';

// ---------------------------------------------------------------------------------------------
// A tiny DOM-free node builder for the Markdown converter.
// ---------------------------------------------------------------------------------------------
type Child = MdNode | string;
const text = (value: string): MdNode => ({
  nodeType: 3,
  nodeName: '#text',
  nodeValue: value,
  childNodes: [],
});
const h = (tag: string, attrs: Record<string, string> = {}, ...children: Child[]): MdNode => ({
  nodeType: 1,
  nodeName: tag.toUpperCase(),
  nodeValue: null,
  childNodes: children.map((c) => (typeof c === 'string' ? text(c) : c)),
  getAttribute: (name) => attrs[name] ?? null,
});

describe('toMarkdown', () => {
  it('converts headings, paragraphs, emphasis, code and rules', () => {
    const doc = h(
      'div',
      {},
      h('h1', {}, 'Title'),
      h(
        'p',
        {},
        'Some ',
        h('strong', {}, 'bold'),
        ' and ',
        h('em', {}, 'italic'),
        ' text with ',
        h('code', {}, 'x = 1'),
        '.',
      ),
      h('hr'),
      h('h3', {}, '  Spaced   heading '),
    );
    expect(toMarkdown(doc)).toBe(
      '# Title\n\nSome **bold** and *italic* text with `x = 1`.\n\n---\n\n### Spaced heading',
    );
  });

  it('converts links and images with resolved URLs and skips javascript: links', () => {
    const doc = h(
      'p',
      {},
      h('a', { href: '/docs' }, 'Docs'),
      ' ',
      h('img', { src: 'logo.png', alt: 'Logo' }),
      ' ',
      h('a', { href: 'javascript:void 0' }, 'Fake'),
      ' ',
      h('a', { href: 'https://x.test/a b' }),
    );
    const md = toMarkdown(doc, {
      resolveUrl: (u) => (u.startsWith('http') ? u : `https://site.test/${u.replace(/^\//, '')}`),
    });
    expect(md).toBe(
      '[Docs](https://site.test/docs) ![Logo](https://site.test/logo.png) Fake [https://x.test/a%20b](https://x.test/a%20b)',
    );
  });

  it('converts nested and ordered lists', () => {
    const doc = h(
      'div',
      {},
      h(
        'ul',
        {},
        h('li', {}, 'One'),
        h('li', {}, 'Two', h('ol', { start: '3' }, h('li', {}, 'Three'), h('li', {}, 'Four'))),
      ),
    );
    expect(toMarkdown(doc)).toBe('- One\n- Two\n  3. Three\n  4. Four');
  });

  it('converts tables to GFM and layout tables to blocks', () => {
    const table = h(
      'table',
      {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Qty'))),
      h('tbody', {}, h('tr', {}, h('td', {}, 'A|B'), h('td', {}, '3')), h('tr', {}, h('td', {}, 'C'))),
    );
    expect(toMarkdown(table)).toBe('| Name | Qty |\n| --- | --- |\n| A\\|B | 3 |\n| C | |');
    const layout = h('table', {}, h('tr', {}, h('td', {}, h('p', {}, 'Only cell'))));
    expect(toMarkdown(layout)).toBe('Only cell');
  });

  it('keeps preformatted code verbatim with its language', () => {
    const doc = h(
      'div',
      {},
      h('pre', {}, h('code', { class: 'language-ts' }, 'const a = 1;\n  if (a) {\n    go();\n  }\n')),
    );
    expect(toMarkdown(doc)).toBe('```ts\nconst a = 1;\n  if (a) {\n    go();\n  }\n```');
  });

  it('quotes blockquotes and renders definition lists', () => {
    const doc = h(
      'div',
      {},
      h('blockquote', {}, h('p', {}, 'Line one'), h('p', {}, 'Line two')),
      h('dl', {}, h('dt', {}, 'Term'), h('dd', {}, 'Meaning')),
    );
    expect(toMarkdown(doc)).toBe('> Line one\n>\n> Line two\n\n**Term**\n: Meaning');
  });

  it('skips navigation, scripts, form controls, aria-hidden and hidden nodes', () => {
    const hidden = h('p', {}, 'invisible');
    const doc = h(
      'body',
      {},
      h('nav', {}, h('a', { href: '/' }, 'Home')),
      h('script', {}, 'alert(1)'),
      h('div', { role: 'navigation' }, 'menu'),
      h('p', { 'aria-hidden': 'true' }, 'decorative'),
      h('button', {}, 'Click'),
      hidden,
      h('p', {}, 'Visible'),
    );
    expect(toMarkdown(doc, { isHidden: (n) => n === hidden })).toBe('Visible');
  });

  it('tidies whitespace but not code fences', () => {
    expect(tidy('  a   b  \n\n\n\n```\n  x  \n```\n c ')).toBe('a b\n\n```\n  x  \n```\nc');
  });
});

describe('map formatter', () => {
  const el = (over: Partial<MapElement>): MapElement => ({
    ref: 'e1',
    role: 'button',
    name: '',
    tag: 'button',
    rect: { x: 0, y: 0, width: 10, height: 10 },
    attrs: {},
    states: [],
    ...over,
  });

  it('formats one element per line like SPEC §6', () => {
    expect(formatElement(el({ role: 'heading', name: 'Example Domain', attrs: { level: 1 } }))).toBe(
      '[e1] heading "Example Domain" level=1',
    );
    expect(
      formatElement(el({ ref: 'e2', role: 'link', name: 'More', attrs: { href: 'https://x.test/' } })),
    ).toBe('[e2] link "More" -> https://x.test/');
    expect(
      formatElement(
        el({
          ref: 'e3',
          role: 'textbox',
          name: 'Email',
          value: '',
          attrs: { type: 'email' },
          states: ['required'],
        }),
      ),
    ).toBe('[e3] textbox "Email" type=email value="" required');
    expect(formatElement(el({ ref: 'e4', name: 'Say "hi"', states: ['disabled'] }))).toBe(
      '[e4] button "Say \\"hi\\"" disabled',
    );
    expect(formatElement(el({ ref: 'e5', role: 'combobox', value: 'Red' }))).toBe(
      '[e5] combobox value="Red"',
    );
  });

  it('formats the header and truncation note', () => {
    const header = {
      title: ' ',
      url: 'https://x.test/',
      viewport: { width: 1280, height: 720 },
      scroll: { y: 10.4, height: 1200 },
    };
    expect(formatHeader(header)).toBe('# (untitled) — https://x.test/  (viewport 1280x720, scroll 10/1200)');
    const out = formatMap(header, [el({ name: 'Go' })], true, 1).split('\n');
    expect(out).toEqual([
      formatHeader(header),
      '[e1] button "Go"',
      '… truncated at 1 elements (use --max, --within or --viewport-only)',
    ]);
    expect(formatMap(header, [], false, 5)).toContain('no visible interactive elements');
  });
});

describe('text helpers', () => {
  it('normalizes whitespace', () => {
    expect(normalizeSpace('  a \n\t b ')).toBe('a b');
    expect(normalizeBlock('  a   b \n\n\n\n c  d ')).toBe('a b\n\nc d');
    expect(truncate('abcdef', 4)).toBe('abc…');
    expect(limitChars('abcdef', 3)).toEqual({ text: 'abc', offset: 0, nextOffset: 3, truncated: true });
    expect(limitChars('ab', undefined)).toEqual({ text: 'ab', offset: 0, truncated: false });
    // Chunks by offset: the next chunk starts at nextOffset; the last one has none.
    expect(limitChars('abcdef', 3, 3)).toEqual({ text: 'def', offset: 3, truncated: false });
    expect(limitChars('abcdefg', 3, 2)).toEqual({ text: 'cde', offset: 2, nextOffset: 5, truncated: true });
    expect(limitChars('abcdef', undefined, 4)).toEqual({ text: 'ef', offset: 4, truncated: false });
    expect(limitChars('abc', 10, 99)).toEqual({ text: '', offset: 3, truncated: false });
  });

  it('matches text and names per SPEC §6', () => {
    expect(textMatcher('sign IN', false)('Please Sign in now')).toBe(true);
    expect(textMatcher('Sign in', true)('Sign in')).toBe(true);
    expect(textMatcher('Sign in', true)('sign in')).toBe(false);
    expect(nameMatcher('save', false)('Save draft')).toBe(true);
    expect(nameMatcher('Save', true)('Save draft')).toBe(false);
    expect(regexMatcher('\\$\\d+')('costs $12')).toBe(true);
    expect(regexMatcher('/^abc$/')('ABC')).toBe(false);
    expect(regexMatcher('/^abc$/i')('ABC')).toBe(true);
  });
});

describe('implicit ARIA roles', () => {
  const role = (tag: string, attrs: Record<string, string> = {}) =>
    implicitRole(tag, (n) => attrs[n] ?? null);
  it('maps HTML elements to roles', () => {
    expect(role('A', { href: '/' })).toBe('link');
    expect(role('A')).toBe('generic');
    expect(role('INPUT')).toBe('textbox');
    expect(role('INPUT', { type: 'checkbox' })).toBe('checkbox');
    expect(role('INPUT', { type: 'submit' })).toBe('button');
    expect(role('INPUT', { type: 'range' })).toBe('slider');
    expect(role('INPUT', { type: 'search' })).toBe('searchbox');
    expect(role('INPUT', { type: 'email', list: 'x' })).toBe('combobox');
    expect(role('INPUT', { type: 'hidden' })).toBe('none');
    expect(role('SELECT')).toBe('combobox');
    expect(role('SELECT', { multiple: '' })).toBe('listbox');
    expect(role('IMG', { alt: '' })).toBe('presentation');
    expect(role('IMG', { alt: 'x' })).toBe('img');
    expect(role('H3')).toBe('heading');
    expect(role('SECTION', { 'aria-label': 'x' })).toBe('region');
    expect(role('DIV')).toBe('generic');
  });
});

describe('RefStore', () => {
  const element = () => ({ isConnected: true }) as unknown as Element;

  it('issues refs tagged with the document, stable per element', () => {
    const refs = new RefStore('k3f');
    const a = element();
    const b = element();
    expect(refs.refOf(a)).toBe('e1k3f');
    expect(refs.refOf(b)).toBe('e2k3f');
    expect(refs.refOf(a)).toBe('e1k3f');
    expect(refs.require('e2k3f')).toBe(b);
    expect(parseLocator(refs.refOf(b))).toEqual({ kind: 'ref', ref: 'e2k3f' });
  });

  it("never resolves a ref of an earlier document to the new document's element", () => {
    const pageA = new RefStore('aaa');
    const stale = pageA.refOf(element()); // e1aaa, copied by the agent from page A's map
    const pageB = new RefStore('bbb');
    const fresh = element();
    expect(pageB.refOf(fresh)).toBe('e1bbb'); // page B numbers from 1 again
    expect(pageB.get(stale)).toBeUndefined();
    expect(() => pageB.require(stale)).toThrow(
      expect.objectContaining({ code: 'E_REF_NOT_FOUND', message: expect.stringMatching(/another page/) }),
    );
    expect(() => pageB.require('e1')).toThrow(
      expect.objectContaining({ code: 'E_REF_NOT_FOUND', message: expect.stringMatching(/no page tag/) }),
    );
    expect(() => pageB.require('e9bbb')).toThrow(
      expect.objectContaining({ code: 'E_REF_NOT_FOUND', hint: expect.stringMatching(/tabctl map/) }),
    );
  });

  it('draws tags that the locator grammar accepts', () => {
    for (const r of [0, 0.5, 0.999_999]) {
      const tag = newRefTag(() => r);
      expect(tag).toMatch(REF_TAG_RE);
      expect(parseLocator(`e3${tag}`)).toEqual({ kind: 'ref', ref: `e3${tag}` });
    }
    expect(() => new RefStore('1ab')).toThrow(/Invalid ref tag/);
  });
});
