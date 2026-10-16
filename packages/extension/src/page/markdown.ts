/**
 * DOM → Markdown converter (readability-lite, SPEC page.markdown). Works on a minimal node interface so
 * it is unit-testable without a DOM: headings, paragraphs, emphasis, links, images, lists (nested,
 * ordered with `start`), code (inline and fenced, with language), blockquotes, tables (GFM), definition
 * lists and rules. Navigation, scripts, styles, forms controls and hidden nodes are skipped.
 */

export interface MdNode {
  nodeType: number;
  nodeName: string;
  nodeValue: string | null;
  childNodes: ArrayLike<MdNode>;
  getAttribute?(name: string): string | null;
}

export interface MarkdownOptions {
  /** True for elements that are not rendered (skipped with their subtree). */
  isHidden?(el: MdNode): boolean;
  /** Resolves relative href/src values (default: unchanged). */
  resolveUrl?(url: string): string;
  /** Rendered children (e.g. shadow-root content); default `childNodes`. */
  children?(el: MdNode): ArrayLike<MdNode>;
}

const TEXT = 3;
const ELEMENT = 1;
/** Placeholder for list indentation, protected from whitespace tidying until the end. */
const INDENT = '\u0001';

const SKIP: ReadonlySet<string> = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'HEAD',
  'META',
  'LINK',
  'TITLE',
  'NAV',
  'ASIDE',
  'SVG',
  'CANVAS',
  'IFRAME',
  'FRAME',
  'OBJECT',
  'EMBED',
  'INPUT',
  'SELECT',
  'TEXTAREA',
  'BUTTON',
  'DIALOG',
  'MENU',
]);

const BLOCK: ReadonlySet<string> = new Set([
  'P',
  'DIV',
  'SECTION',
  'ARTICLE',
  'MAIN',
  'HEADER',
  'FOOTER',
  'FIGURE',
  'FORM',
  'FIELDSET',
  'ADDRESS',
  'DETAILS',
  'SUMMARY',
  'CENTER',
  'HGROUP',
  'BODY',
  'HTML',
]);

const SKIP_ROLES: ReadonlySet<string> = new Set([
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'search',
  'dialog',
  'menu',
  'menubar',
]);

const attr = (node: MdNode, name: string): string | null => node.getAttribute?.(name) ?? null;

/** Collapses whitespace per line, keeps fenced code verbatim, reduces blank-line runs. */
export function tidy(markdown: string): string {
  const out: string[] = [];
  let fenced = false;
  for (const line of markdown.split('\n')) {
    if (line.trimStart().startsWith('```')) {
      fenced = !fenced;
      out.push(line.trim());
      continue;
    }
    out.push(fenced ? line : line.replace(/[ \t ]+/g, ' ').trim());
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function rawText(node: MdNode, children: (n: MdNode) => ArrayLike<MdNode>): string {
  if (node.nodeType === TEXT) return node.nodeValue ?? '';
  if (node.nodeType !== ELEMENT) return '';
  if (node.nodeName.toUpperCase() === 'BR') return '\n';
  let out = '';
  const kids = children(node);
  for (let i = 0; i < kids.length; i++) out += rawText(kids[i] as MdNode, children);
  return out;
}

class Converter {
  readonly #children: (n: MdNode) => ArrayLike<MdNode>;

  constructor(private readonly options: MarkdownOptions) {
    this.#children = options.children ?? ((n) => n.childNodes);
  }

  convert(node: MdNode): string {
    if (node.nodeType === TEXT) {
      return (node.nodeValue ?? '').replace(/\s+/g, ' ');
    }
    if (node.nodeType !== ELEMENT) return '';
    const tag = node.nodeName.toUpperCase();
    if (SKIP.has(tag) || attr(node, 'aria-hidden') === 'true' || attr(node, 'hidden') !== null) return '';
    const role = attr(node, 'role');
    if (role && SKIP_ROLES.has(role)) return '';
    if (this.options.isHidden?.(node)) return '';

    const heading = /^H([1-6])$/.exec(tag);
    if (heading) {
      const text = this.inline(node);
      return text ? `\n\n${'#'.repeat(Number(heading[1]))} ${text}\n\n` : '';
    }
    switch (tag) {
      case 'BR':
        return '\n';
      case 'HR':
        return '\n\n---\n\n';
      case 'A':
        return this.#link(node);
      case 'IMG': {
        const src = attr(node, 'src');
        if (!src) return '';
        return `![${(attr(node, 'alt') ?? '').replace(/\s+/g, ' ').trim()}](${this.#url(src)})`;
      }
      case 'STRONG':
      case 'B':
        return this.#wrap('**', node);
      case 'EM':
      case 'I':
      case 'CITE':
        return this.#wrap('*', node);
      case 'DEL':
      case 'S':
      case 'STRIKE':
        return this.#wrap('~~', node);
      case 'CODE':
      case 'KBD':
      case 'SAMP': {
        const code = rawText(node, this.#children).replace(/\s+/g, ' ');
        if (!code.trim()) return '';
        const fence = code.includes('`') ? '``' : '`';
        return `${fence}${code}${fence}`;
      }
      case 'PRE':
        return this.#pre(node);
      case 'BLOCKQUOTE': {
        const body = tidy(this.#kids(node));
        if (!body) return '';
        return `\n\n${body
          .split('\n')
          .map((l) => (l ? `> ${l}` : '>'))
          .join('\n')}\n\n`;
      }
      case 'UL':
      case 'OL':
        return this.#list(node, tag === 'OL');
      case 'TABLE':
        return this.#table(node);
      case 'DT': {
        const text = this.inline(node);
        return text ? `\n\n**${text}**\n` : '';
      }
      case 'DD': {
        const text = this.inline(node);
        return text ? `: ${text}\n` : '';
      }
      case 'FIGCAPTION': {
        const text = this.inline(node);
        return text ? `\n\n*${text}*\n\n` : '';
      }
      case 'LI':
        return `\n\n${this.#kids(node)}\n\n`;
      default:
        if (BLOCK.has(tag) || tag === 'DL') return `\n\n${this.#kids(node)}\n\n`;
        return this.#kids(node);
    }
  }

  /** Inline text of a node: markdown on one line. */
  inline(node: MdNode): string {
    return tidy(this.#kids(node)).replace(/\n+/g, ' ').trim();
  }

  #kids(node: MdNode): string {
    let out = '';
    const kids = this.#children(node);
    for (let i = 0; i < kids.length; i++) out += this.convert(kids[i] as MdNode);
    return out;
  }

  #url(url: string): string {
    const resolved = this.options.resolveUrl ? this.options.resolveUrl(url) : url;
    return resolved.replace(/ /g, '%20').replace(/\)/g, '%29');
  }

  #wrap(mark: string, node: MdNode): string {
    const text = this.#kids(node);
    const trimmed = text.trim();
    if (!trimmed) return text;
    const lead = text.startsWith(' ') ? ' ' : '';
    const tail = text.endsWith(' ') ? ' ' : '';
    return `${lead}${mark}${trimmed}${mark}${tail}`;
  }

  #link(node: MdNode): string {
    const href = attr(node, 'href');
    const text = this.inline(node);
    if (!href || /^javascript:/i.test(href)) return text;
    if (href.startsWith('#') && !text) return '';
    const url = this.#url(href);
    return `[${text || url}](${url})`;
  }

  #pre(node: MdNode): string {
    const code = rawText(node, this.#children).replace(/\n$/, '');
    if (!code.trim()) return '';
    let lang = '';
    const kids = this.#children(node);
    const classes = [attr(node, 'class') ?? ''];
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i] as MdNode;
      if (k.nodeType === ELEMENT && k.nodeName.toUpperCase() === 'CODE') classes.push(attr(k, 'class') ?? '');
    }
    for (const c of classes) {
      const m = /(?:^|\s)(?:language|lang)-([\w+#-]+)/.exec(c);
      if (m) {
        lang = m[1] as string;
        break;
      }
    }
    return `\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n`;
  }

  #list(node: MdNode, ordered: boolean): string {
    const start = Number(attr(node, 'start') ?? '1');
    let n = Number.isFinite(start) ? start : 1;
    const lines: string[] = [];
    const kids = this.#children(node);
    for (let i = 0; i < kids.length; i++) {
      const item = kids[i] as MdNode;
      if (item.nodeType !== ELEMENT) continue;
      const tag = item.nodeName.toUpperCase();
      if (tag === 'UL' || tag === 'OL') {
        // Invalid but common: a nested list directly inside a list.
        const nested = tidy(this.convert(item));
        if (nested) lines.push(...nested.split('\n').map((l) => (l ? `${INDENT.repeat(2)}${l}` : l)));
        continue;
      }
      if (tag !== 'LI' || this.options.isHidden?.(item)) continue;
      const marker = ordered ? `${n++}. ` : '- ';
      const body = tidy(this.#kids(item)).replace(/\n{2,}/g, '\n');
      const [first = '', ...rest] = body.split('\n');
      lines.push(`${marker}${first}`);
      for (const line of rest) lines.push(line ? `${INDENT.repeat(marker.length)}${line}` : line);
    }
    return lines.length > 0 ? `\n\n${lines.join('\n')}\n\n` : '';
  }

  #rows(node: MdNode, rows: MdNode[]): void {
    const kids = this.#children(node);
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i] as MdNode;
      if (k.nodeType !== ELEMENT) continue;
      const tag = k.nodeName.toUpperCase();
      if (tag === 'TR') rows.push(k);
      else if (tag === 'THEAD' || tag === 'TBODY' || tag === 'TFOOT') this.#rows(k, rows);
    }
  }

  #table(node: MdNode): string {
    const rows: MdNode[] = [];
    this.#rows(node, rows);
    const cells = rows.map((row) => {
      const out: string[] = [];
      const kids = this.#children(row);
      for (let i = 0; i < kids.length; i++) {
        const cell = kids[i] as MdNode;
        const tag = cell.nodeName.toUpperCase();
        if (cell.nodeType === ELEMENT && (tag === 'TD' || tag === 'TH'))
          out.push(this.inline(cell).replace(/\|/g, '\\|'));
      }
      return out;
    });
    const width = Math.max(0, ...cells.map((c) => c.length));
    // Layout tables (one row or one column) read better as plain blocks.
    if (rows.length < 2 || width < 2) return `\n\n${this.#kids(node)}\n\n`;
    const line = (c: string[]) => `| ${Array.from({ length: width }, (_, i) => c[i] ?? '').join(' | ')} |`;
    const [head = [], ...body] = cells;
    return `\n\n${[line(head), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...body.map(line)].join('\n')}\n\n`;
  }
}

/** Converts a DOM subtree to Markdown. */
export function toMarkdown(root: MdNode, options: MarkdownOptions = {}): string {
  const converter = new Converter(options);
  return tidy(converter.convert(root)).replaceAll(INDENT, ' ');
}
