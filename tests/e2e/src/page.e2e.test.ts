import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { cliFor, fixtureUrl } from './harness/context.js';
import { type CreatedGroup, closeGroup, createGroup } from './harness/fixtures.js';

const ctx = inject('e2e');
const cli = cliFor(ctx);
const url = (path: string) => fixtureUrl(ctx, path);

interface MapResult {
  url: string;
  title: string;
  count: number;
  truncated: boolean;
  text?: string;
  elements?: { ref: string; role: string; name: string; tag: string; value?: string; states: unknown }[];
  generation?: unknown;
}

let group: CreatedGroup;
let tab: string;
beforeAll(async () => {
  group = await createGroup(cli, 'E2E Page', url('/index.html'));
  tab = String(group.tabId);
});
afterAll(() => closeGroup(cli, group?.groupId));

const goto = (path: string) => cli.ok(['goto', url(path), '--tab', tab]);
const map = (...args: string[]) => cli.ok<MapResult>(['map', '--tab', tab, ...args]);

describe('page.map', () => {
  it('maps the forms page with roles, names, values and states', async () => {
    await goto('/forms.html');
    const result = await map();
    expect(result).toMatchObject({ url: url('/forms.html'), title: 'Forms', truncated: false });
    const lines = (result.text ?? '').split('\n');
    expect(lines[0]).toMatch(
      /^# Forms — http:\/\/127\.0\.0\.1:\d+\/forms\.html {2}\(viewport \d+x\d+, scroll 0\/\d+\)$/,
    );
    const body = lines.slice(1).map((l) => l.replace(/^\[e\d+[a-z][a-z0-9]{2}\] /, ''));
    expect(body).toEqual([
      'heading "Sign up" level=1',
      'textbox "Full name" value="" required',
      'textbox "Email" type=email value="pre@example.com"',
      'textbox "Password" type=password value="••••"',
      'combobox "Plan" value="Pro"',
      'checkbox "I accept the terms" unchecked',
      'radio "Small" checked',
      'radio "Large" unchecked',
      'textbox "Bio" value="Hello"',
      'button "Create account"',
      'button "Disabled action" disabled',
      'heading "Controlled input" level=2',
      'textbox "Controlled" value="initial"',
    ]);
    expect(result.count).toBe(13);
  });

  it('never leaks passwords or checkbox values into names (--all)', async () => {
    const result = await map('--all');
    const text = result.text ?? '';
    expect(text).not.toContain('hunter2');
    const labels = text
      .split('\n')
      .filter((l) => / label "/.test(l))
      .map((l) => l.replace(/^\[e\d+[a-z][a-z0-9]{2}\] /, ''));
    expect(labels).toContain('label "I accept the terms"');
    expect(labels).toContain('label "Small"');
    expect(labels).toContain('label "Password"');
    expect(text).toContain('paragraph "State: initial"');
  });

  it('refs are stable across maps of the same document and usable as locators', async () => {
    const first = await map('--format', 'json');
    const second = await map('--format', 'json');
    const refOf = (r: MapResult, name: string) => r.elements?.find((e) => e.name === name)?.ref;
    expect(refOf(first, 'Create account')).toBeDefined();
    expect(refOf(second, 'Create account')).toBe(refOf(first, 'Create account'));
    const ref = refOf(first, 'Full name') as string;
    expect(await cli.ok(['html', ref, '--tab', tab])).toMatchObject({
      html: expect.stringContaining('id="name"'),
    });
  });

  it('json format carries role, tag, rect and state', async () => {
    const result = await map('--format', 'json', '--within', '#signup');
    expect(result.text).toBeUndefined();
    const select = result.elements?.find((e) => e.role === 'combobox');
    expect(select).toMatchObject({ name: 'Plan', tag: 'select', rect: expect.any(Object) });
    expect(result.elements?.some((e) => e.role === 'heading')).toBe(false); // outside #signup
  });

  it('--max truncates and --viewport-only drops off-screen elements', async () => {
    expect(await map('--max', '3')).toMatchObject({ count: 3, truncated: true });
    await goto('/long.html');
    const all = await map();
    const visible = await map('--viewport-only');
    expect(all.text).toContain('button "Bottom button"');
    expect(visible.text).not.toContain('Bottom button');
    expect(visible.count).toBeLessThan(all.count);
  });

  it('walks open and closed shadow roots', async () => {
    await goto('/shadow.html');
    const text = (await map()).text ?? '';
    expect(text).toContain('button "Open shadow button"');
    expect(text).toContain('textbox "Shadow input"');
    expect(text).toContain('button "Closed shadow button"');
  });

  it('walks same-origin iframes', async () => {
    await goto('/iframe.html');
    const text = (await map()).text ?? '';
    expect(text).toMatch(/iframe "Inner frame" -> http:\/\/127\.0\.0\.1:\d+\/frame-inner\.html/);
    expect(text).toContain('button "Frame button"');
    expect(text).toContain('link "Frame link"');
  });

  it('refs from a previous document fail with E_REF_NOT_FOUND', async () => {
    await goto('/index.html');
    const ref = (await map('--format', 'json')).elements?.find((e) => e.role === 'link')?.ref as string;
    await goto('/page-a.html');
    const error = await cli.fail(['text', ref, '--tab', tab]);
    expect(error).toMatchObject({ code: 'E_REF_NOT_FOUND', exitCode: 6 });
    expect(error.hint).toMatch(/map/);
  });

  it('a stale ref never acts on the new page, even once that page handed out the same number', async () => {
    await goto('/forms.html');
    const before = await map('--format', 'json');
    const stale = before.elements?.[0]?.ref as string; // e1<tag of forms.html>
    expect(stale).toMatch(/^e1[a-z][a-z0-9]{2}$/);
    await goto('/forms.html'); // a new document of the same page: same structure, same numbering
    // Ref-issuing commands on the new document (find, element actions, map) number from e1 again.
    const after = await map('--format', 'json');
    expect(after.elements?.[0]?.ref).toMatch(/^e1[a-z][a-z0-9]{2}$/);
    expect(after.elements?.[0]?.ref).not.toBe(stale);
    expect(after.generation).not.toBe(before.generation);
    const error = await cli.fail(['click', stale, '--tab', tab]);
    expect(error).toMatchObject({ code: 'E_REF_NOT_FOUND', message: expect.stringMatching(/another page/) });
  });
});

describe('page reading', () => {
  beforeAll(() => goto('/index.html'));

  it('page.text returns visible, whitespace-normalized text', async () => {
    const result = await cli.ok<{ text: string; length: number; truncated: boolean }>(['text', '--tab', tab]);
    expect(result.text).toContain('A small site used by the end-to-end suite. The answer is 42.');
    expect(result.text).toContain('Needle in a haystack: unicorn-7731.');
    expect(result.text).not.toContain('Invisible unicorn text');
    expect(result.length).toBe(result.text.length);
    expect(await cli.ok(['text', '#lead', '--tab', tab])).toEqual({
      text: 'A small site used by the end-to-end suite. The answer is 42.',
      length: 60,
      offset: 0,
      truncated: false,
    });
    const cut = await cli.ok<{ text: string; truncated: boolean }>([
      'text',
      '--max-chars',
      '10',
      '--tab',
      tab,
    ]);
    expect(cut.truncated).toBe(true);
    expect(cut.text.length).toBeLessThanOrEqual(10);
  });

  it('text, markdown and html can be read in chunks with --offset / nextOffset', async () => {
    type Chunk = { length: number; offset: number; nextOffset?: number; truncated: boolean };
    for (const [command, field] of [
      ['text', 'text'],
      ['md', 'markdown'],
      ['html', 'html'],
    ] as const) {
      const whole = await cli.ok<Chunk & Record<string, string>>([command, '--tab', tab]);
      let offset: number | undefined = 0;
      let joined = '';
      let chunks = 0;
      while (offset !== undefined) {
        const chunk: Chunk & Record<string, string> = await cli.ok([
          command,
          '--max-chars',
          String(Math.ceil(whole.length / 3)),
          '--offset',
          String(offset),
          '--tab',
          tab,
        ]);
        expect(chunk.offset).toBe(offset);
        expect(chunk.length).toBe(whole.length);
        expect(chunk.truncated).toBe(chunk.nextOffset !== undefined);
        joined += chunk[field];
        offset = chunk.nextOffset;
        chunks++;
      }
      expect(chunks, command).toBeGreaterThan(1);
      expect(joined, command).toBe(whole[field]);
    }
  });

  it('--raw prints the bare text', async () => {
    const run = await cli.run(['text', '#lead', '--tab', tab, '--raw'], { noJson: true });
    expect(run.exitCode).toBe(0);
    expect(run.stdout.trim()).toBe('A small site used by the end-to-end suite. The answer is 42.');
  });

  it('page.html returns outer or inner HTML', async () => {
    expect(await cli.ok(['html', '#lead', '--tab', tab])).toMatchObject({
      html: '<p id="lead">A small site used by the end-to-end suite. The answer is <b>42</b>.</p>',
    });
    expect(await cli.ok(['html', '#lead', '--outer', 'false', '--tab', tab])).toMatchObject({
      html: 'A small site used by the end-to-end suite. The answer is <b>42</b>.',
    });
    const whole = await cli.ok<{ html: string }>(['page', 'html', '--tab', tab]);
    expect(whole.html).toMatch(/^<!DOCTYPE html>\n<html lang="en">/);
    expect(whole.html).toContain('</body></html>');
    expect(await cli.fail(['html', '#does-not-exist', '--tab', tab])).toMatchObject({
      code: 'E_ELEMENT_NOT_FOUND',
    });
  });

  it('page.markdown converts headings, links, tables, quotes and code', async () => {
    const result = await cli.ok<{ markdown: string; title: string }>(['md', '--tab', tab]);
    expect(result.title).toBe('E2E Home');
    const md = result.markdown;
    expect(md).toContain('# tabctl e2e fixtures');
    expect(md).toContain('The answer is **42**.');
    expect(md).toContain(`- [Forms page](${url('/forms.html')})`);
    expect(md).toContain('| Name | Price |\n| --- | --- |\n| Apple | 1.50 |');
    expect(md).toContain('> Needle in a haystack: unicorn-7731.');
    expect(md).toContain('```\nconsole.log("hi")\n```');
  });

  it('page.links lists absolute links and filters them', async () => {
    const all = await cli.ok<{ links: { ref: string; text: string; href: string }[]; count: number }>([
      'links',
      '--tab',
      tab,
    ]);
    expect(all.count).toBe(9);
    expect(all.links[0]).toMatchObject({
      text: 'Forms page',
      href: url('/forms.html'),
      ref: expect.stringMatching(/^e\d+[a-z][a-z0-9]{2}$/),
    });
    const filtered = await cli.ok(['links', 'EXTERNAL', '--tab', tab]);
    expect(filtered).toMatchObject({
      count: 1,
      links: [{ text: 'External link', href: 'https://example.invalid/external', visible: true }],
    });
    expect(await cli.ok(['links', '--limit', '2', '--tab', tab])).toMatchObject({
      count: 9,
      truncated: true,
    });
  });

  it('page.find finds text and regexes with refs', async () => {
    const found = await cli.ok<{ matches: { ref: string; text: string; tag: string; visible: boolean }[] }>([
      'find',
      'haystack',
      '--tab',
      tab,
    ]);
    expect(found.matches).toEqual([
      expect.objectContaining({
        tag: 'blockquote',
        text: 'Needle in a haystack: unicorn-7731.',
        visible: true,
      }),
    ]);
    const regex = await cli.ok<{ matches: { ref: string }[]; count: number }>([
      'find',
      'unicorn-\\d{4}',
      '--regex',
      '--tab',
      tab,
    ]);
    expect(regex.count).toBe(1);
    expect(await cli.ok(['text', regex.matches[0]?.ref as string, '--tab', tab])).toMatchObject({
      text: 'Needle in a haystack: unicorn-7731.',
    });
    expect(await cli.ok(['find', 'zebra-does-not-exist', '--tab', tab])).toMatchObject({
      count: 0,
      matches: [],
    });
    expect(await cli.fail(['find', '([', '--regex', '--tab', tab])).toMatchObject({
      code: 'E_INVALID_PARAMS',
    });
  });

  it('page.find also returns hidden matches, flagged and after the visible ones', async () => {
    expect(await cli.ok(['find', 'Invisible unicorn', '--tab', tab])).toMatchObject({
      count: 1,
      truncated: false,
      matches: [{ visible: false }],
    });
    const cut = await cli.ok<{ matches: { visible: boolean; text: string }[] }>([
      'find',
      'unicorn',
      '--limit',
      '1',
      '--tab',
      tab,
    ]);
    expect(cut).toMatchObject({ count: 2, truncated: true });
    expect(cut.matches).toEqual([
      expect.objectContaining({ visible: true, text: expect.stringMatching(/7731/) }),
    ]);
  });

  it('page.query extracts text and attributes', async () => {
    const result = await cli.ok<{ items: { text: string; attrs: Record<string, string> }[]; count: number }>([
      'query',
      'tr.product',
      'data-sku',
      'ref',
      '--tab',
      tab,
    ]);
    expect(result.count).toBe(3);
    expect(result.items.map((i) => [i.text, i.attrs['data-sku']])).toEqual([
      ['Apple 1.50', 'A1'],
      ['Banana 0.25', 'B2'],
      ['Cherry 3.00', 'C3'],
    ]);
    expect(result.items[0]?.attrs.ref).toMatch(/^e\d+[a-z][a-z0-9]{2}$/);
    expect(await cli.ok(['query', 'tr.product', '--limit', '1', '--tab', tab])).toMatchObject({
      count: 3,
      truncated: true,
    });
  });

  it('page.forms lists fields with labels, values, options and refs; passwords are masked', async () => {
    await goto('/forms.html');
    const result = await cli.ok<{
      forms: { name?: string; method?: string; fields: Record<string, unknown>[] }[];
    }>(['forms', '--tab', tab]);
    const signup = result.forms.find((f) => f.name === 'signup');
    expect(signup).toMatchObject({ method: 'post', action: url('/submit') });
    const field = (name: string) => signup?.fields.find((f) => f.name === name);
    expect(field('name')).toMatchObject({ label: 'Full name', required: true, value: '', tag: 'input' });
    expect(field('password')).toMatchObject({ type: 'password', value: '••••' });
    expect(field('plan')).toMatchObject({
      tag: 'select',
      value: 'pro',
      options: [
        { value: 'free', label: 'Free', selected: false },
        { value: 'pro', label: 'Pro', selected: true },
        { value: 'team', label: 'Team', selected: false },
      ],
    });
    expect(field('terms')).toMatchObject({ type: 'checkbox', checked: false, label: 'I accept the terms' });
    expect(JSON.stringify(result)).not.toContain('hunter2');
    const loose = result.forms.find((f) => f.fields.some((x) => x.name === 'controlled'));
    expect(loose?.fields[0]).toMatchObject({
      label: 'Controlled',
      value: 'initial',
      ref: expect.stringMatching(/^e\d+[a-z][a-z0-9]{2}$/),
    });
  });

  it('page.info reports url, title, viewport, scroll, size and frames', async () => {
    await goto('/iframe.html');
    const info = await cli.ok(['page', 'info', '--tab', tab]);
    expect(info).toMatchObject({
      url: url('/iframe.html'),
      title: 'Iframe host',
      readyState: 'complete',
      viewport: { width: expect.any(Number), height: expect.any(Number), deviceScaleFactor: 1 },
      scroll: { x: 0, y: 0 },
      frames: [{ url: url('/frame-inner.html') }],
    });
    await goto('/long.html');
    await cli.ok(['input', 'scroll', '--to', 'bottom', '--tab', tab]);
    const scrolled = await cli.ok<{ scroll: { y: number }; document: { height: number } }>([
      'page',
      'info',
      '--tab',
      tab,
    ]);
    expect(scrolled.document.height).toBeGreaterThan(18_000);
    expect(scrolled.scroll.y).toBeGreaterThan(17_000);
  });
});
