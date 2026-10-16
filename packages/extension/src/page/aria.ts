import { SKIP_TAGS, shadowOf } from './dom.js';
import { normalizeSpace, truncate } from './text.js';

/**
 * Lightweight ARIA: implicit roles (HTML-AAM subset) and accessible names (accname 1.2 subset:
 * aria-labelledby, aria-label, <label>, alt, value of buttons, text content for name-from-content roles,
 * placeholder, title). Precise enough for agents to address elements; not a full screen-reader model.
 */

type AttrGetter = (name: string) => string | null;

const INPUT_ROLES: Readonly<Record<string, string>> = {
  button: 'button',
  submit: 'button',
  reset: 'button',
  image: 'button',
  file: 'button',
  color: 'button',
  checkbox: 'checkbox',
  radio: 'radio',
  range: 'slider',
  number: 'spinbutton',
  search: 'searchbox',
};

const TAG_ROLES: Readonly<Record<string, string>> = {
  BUTTON: 'button',
  SUMMARY: 'button',
  TEXTAREA: 'textbox',
  H1: 'heading',
  H2: 'heading',
  H3: 'heading',
  H4: 'heading',
  H5: 'heading',
  H6: 'heading',
  OPTION: 'option',
  DIALOG: 'dialog',
  NAV: 'navigation',
  MAIN: 'main',
  ASIDE: 'complementary',
  FORM: 'form',
  TABLE: 'table',
  TR: 'row',
  TD: 'cell',
  TH: 'columnheader',
  UL: 'list',
  OL: 'list',
  MENU: 'list',
  LI: 'listitem',
  P: 'paragraph',
  PROGRESS: 'progressbar',
  METER: 'meter',
  HR: 'separator',
  DETAILS: 'group',
  FIELDSET: 'group',
  OUTPUT: 'status',
  ARTICLE: 'article',
  BLOCKQUOTE: 'blockquote',
  FIGURE: 'figure',
  LABEL: 'label',
  IFRAME: 'iframe',
  FRAME: 'iframe',
  DL: 'list',
  DT: 'term',
  DD: 'definition',
  CODE: 'code',
  PRE: 'code',
};

/** Implicit ARIA role of an element from its tag and attributes (pure: no DOM access). */
export function implicitRole(tag: string, attr: AttrGetter): string {
  switch (tag) {
    case 'A':
    case 'AREA':
      return attr('href') !== null ? 'link' : 'generic';
    case 'INPUT': {
      const type = (attr('type') ?? 'text').toLowerCase();
      if (type === 'hidden') return 'none';
      if (
        (type === 'text' || type === 'search' || type === 'email' || type === 'tel' || type === 'url') &&
        attr('list') !== null
      )
        return 'combobox';
      return INPUT_ROLES[type] ?? 'textbox';
    }
    case 'SELECT': {
      const size = Number(attr('size') ?? '0');
      return attr('multiple') !== null || size > 1 ? 'listbox' : 'combobox';
    }
    case 'IMG': {
      const alt = attr('alt');
      return alt === '' ? 'presentation' : 'img';
    }
    case 'SECTION':
      return attr('aria-label') !== null || attr('aria-labelledby') !== null ? 'region' : 'generic';
    default:
      return TAG_ROLES[tag] ?? 'generic';
  }
}

/** Explicit (first token of `role`) or implicit role; contenteditable hosts are textboxes. */
export function roleOf(el: Element): string {
  const explicit = el.getAttribute('role')?.trim().split(/\s+/)[0];
  if (explicit) return explicit.toLowerCase();
  const role = implicitRole(el.tagName, (n) => el.getAttribute(n));
  if (role === 'generic' && (el as HTMLElement).isContentEditable && !el.parentElement?.isContentEditable)
    return 'textbox';
  return role;
}

/** Roles whose accessible name comes from their content (accname "name from content"). */
const NAME_FROM_CONTENT: ReadonlySet<string> = new Set([
  'button',
  'link',
  'heading',
  'cell',
  'columnheader',
  'rowheader',
  'gridcell',
  'option',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'treeitem',
  'checkbox',
  'radio',
  'switch',
  'tooltip',
  'label',
  'term',
  'row',
  'listitem',
  'paragraph',
  'clickable',
  'text',
  'status',
  'alert',
  'code',
  'blockquote',
]);

export const hasNameFromContent = (role: string): boolean => NAME_FROM_CONTENT.has(role);

const INLINE_TAGS: ReadonlySet<string> = new Set([
  'A',
  'ABBR',
  'B',
  'BDI',
  'BDO',
  'CITE',
  'CODE',
  'DATA',
  'DFN',
  'EM',
  'I',
  'KBD',
  'MARK',
  'Q',
  'S',
  'SAMP',
  'SMALL',
  'SPAN',
  'STRONG',
  'SUB',
  'SUP',
  'TIME',
  'U',
  'VAR',
  'LABEL',
  'FONT',
]);

/** Child nodes (text included) as rendered: shadow root content, slot assignments, else light DOM. */
export function renderedChildNodes(el: Element): ArrayLike<Node> {
  const shadow = shadowOf(el);
  if (shadow) return shadow.childNodes;
  if (el.tagName === 'SLOT') {
    const assigned = (el as HTMLSlotElement).assignedNodes({ flatten: true });
    if (assigned.length > 0) return assigned;
  }
  return el.childNodes;
}

/**
 * Text content for names: text nodes, image alts, nested aria-labels and control values, skipping
 * hidden and aria-hidden parts. Block children are separated by spaces.
 */
export function contentText(el: Element, budget = 2000): string {
  const parts: string[] = [];
  let size = 0;
  const visit = (node: Node, depth: number): void => {
    if (size > budget || depth > 30) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const data = node.nodeValue ?? '';
      parts.push(data);
      size += data.length;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const child = node as Element;
    if (SKIP_TAGS.has(child.tagName) || child.getAttribute('aria-hidden') === 'true') return;
    if (depth > 0) {
      const label = child.getAttribute('aria-label');
      if (label) {
        parts.push(` ${label} `);
        return;
      }
      if ((child as HTMLElement).hidden === true) return;
    }
    if (
      child.tagName === 'IMG' ||
      (child.tagName === 'INPUT' && (child as HTMLInputElement).type === 'image')
    ) {
      parts.push(` ${child.getAttribute('alt') ?? ''} `);
      return;
    }
    if (child.tagName === 'INPUT' && depth > 0) {
      const value = embeddedInputText(child as HTMLInputElement);
      if (value) parts.push(` ${value} `);
      return;
    }
    if (child.tagName === 'SVG' || child.tagName === 'svg') {
      const title = child.querySelector('title')?.textContent;
      if (title) parts.push(` ${title} `);
      return;
    }
    const block = depth > 0 && !INLINE_TAGS.has(child.tagName);
    if (block) parts.push(' ');
    const nodes = renderedChildNodes(child);
    for (let i = 0; i < nodes.length; i++) visit(nodes[i] as Node, depth + 1);
    if (block) parts.push(' ');
  };
  visit(el, 0);
  return normalizeSpace(parts.join(''));
}

/** Input types whose value is not text a user reads (or must never be exposed, like passwords). */
const VALUELESS_INPUTS = new Set([
  'checkbox',
  'radio',
  'file',
  'hidden',
  'password',
  'range',
  'color',
  'image',
]);

/**
 * What an `<input>` nested in a name source contributes (accname "embedded control"): the visible
 * text of text fields and buttons; nothing for checkables, files, hidden fields and passwords.
 */
function embeddedInputText(input: HTMLInputElement): string {
  return VALUELESS_INPUTS.has(input.type.toLowerCase()) ? '' : input.value;
}

function byIds(el: Element, ids: string): string {
  const root = el.getRootNode() as Document | ShadowRoot;
  return normalizeSpace(
    ids
      .split(/\s+/)
      .map((id) => {
        const ref = root.getElementById?.(id) ?? el.ownerDocument.getElementById(id);
        return ref ? (ref.getAttribute('aria-label') ?? contentText(ref)) : '';
      })
      .join(' '),
  );
}

function labelText(el: Element): string {
  const labels = (el as HTMLInputElement).labels;
  if (!labels || labels.length === 0) return '';
  const texts: string[] = [];
  for (const label of Array.from(labels)) {
    // The control's own value must not leak into its name: drop it from the label text.
    const clone = label.cloneNode(true) as Element;
    for (const c of Array.from(clone.querySelectorAll('input,select,textarea'))) c.remove();
    texts.push(contentText(clone));
  }
  return normalizeSpace(texts.join(' '));
}

/** Accessible name, whitespace-normalized and truncated to `max` characters. */
export function accessibleName(el: Element, role = roleOf(el), max = 200): string {
  return truncate(computeName(el, role), max);
}

function computeName(el: Element, role: string): string {
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const name = byIds(el, labelledBy);
    if (name) return name;
  }
  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel?.trim()) return normalizeSpace(ariaLabel);
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'METER' || tag === 'PROGRESS') {
    const input = el as HTMLInputElement;
    const type = tag === 'INPUT' ? input.type.toLowerCase() : '';
    if (type === 'button' || type === 'submit' || type === 'reset') {
      return normalizeSpace(input.value || (type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : ''));
    }
    if (type === 'image')
      return normalizeSpace(el.getAttribute('alt') ?? el.getAttribute('value') ?? 'Submit');
    const fromLabel = labelText(el);
    if (fromLabel) return fromLabel;
    const placeholder = el.getAttribute('placeholder') ?? el.getAttribute('aria-placeholder');
    if (placeholder?.trim()) return normalizeSpace(placeholder);
  }
  if (tag === 'IMG' || tag === 'AREA') {
    const alt = el.getAttribute('alt');
    if (alt?.trim()) return normalizeSpace(alt);
  }
  if (tag === 'FIELDSET') {
    const legend = el.querySelector(':scope > legend');
    if (legend) return contentText(legend);
  }
  if (tag === 'TABLE') {
    const caption = el.querySelector(':scope > caption');
    if (caption) return contentText(caption);
  }
  if (tag === 'IFRAME' || tag === 'FRAME') {
    return normalizeSpace(el.getAttribute('title') ?? el.getAttribute('name') ?? '');
  }
  if (hasNameFromContent(role) || (role === 'textbox' && (el as HTMLElement).isContentEditable === false)) {
    const text = contentText(el);
    if (text) return text;
  }
  const title = el.getAttribute('title');
  if (title?.trim()) return normalizeSpace(title);
  return '';
}

/** Heading level (h1-h6 or aria-level). */
export function headingLevel(el: Element): number | undefined {
  const aria = Number(el.getAttribute('aria-level'));
  if (Number.isInteger(aria) && aria > 0) return aria;
  const m = /^H([1-6])$/.exec(el.tagName);
  return m ? Number(m[1]) : undefined;
}

/** Checked state: native checkbox/radio, else aria-checked ('mixed' → null). */
export function checkedState(el: Element): boolean | null | undefined {
  if (el.tagName === 'INPUT') {
    const input = el as HTMLInputElement;
    if (input.type === 'checkbox' || input.type === 'radio')
      return input.indeterminate ? null : input.checked;
  }
  const aria = el.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed');
  if (aria === 'true') return true;
  if (aria === 'false') return false;
  if (aria === 'mixed') return null;
  return undefined;
}
