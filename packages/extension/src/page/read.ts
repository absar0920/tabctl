import type { Locator } from '@tabctl/protocol';
import { accessibleName, checkedState, contentText, renderedChildNodes, roleOf } from './aria.js';
import { frameDocument, isEnabled, isVisible, queryRoots, SKIP_TAGS, viewportRect, walk } from './dom.js';
import { AgentError } from './errors.js';
import { locateOne, textSearch } from './locate.js';
import { type MdNode, toMarkdown } from './markdown.js';
import type {
  ElementInfo,
  FindMatch,
  FormField,
  FormInfo,
  HtmlResult,
  LinkInfo,
  MarkdownResult,
  PageInfo,
  QueryItem,
  TextResult,
} from './protocol.js';
import type { RefStore } from './refs.js';
import { limitChars, normalizeBlock, normalizeSpace, regexMatcher, textMatcher, truncate } from './text.js';

/** Read-only page operations: text, HTML, Markdown, links, forms, find, query, info. */

const INLINE_DISPLAY = /^(inline|inline-block|inline-flex|inline-grid|contents|ruby)/;

/** Rendered text of a subtree: hidden parts skipped, block boxes on their own lines. */
export function visibleText(root: Element): string {
  const parts: string[] = [];
  const visit = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push((node.nodeValue ?? '').replace(/\s+/g, ' '));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (SKIP_TAGS.has(el.tagName)) return;
    if (el.tagName === 'BR') {
      parts.push('\n');
      return;
    }
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden') return;
    const block = !INLINE_DISPLAY.test(style.display);
    if (block) parts.push('\n');
    if ((el.tagName === 'TD' || el.tagName === 'TH') && el.previousElementSibling) parts.push('\t');
    const doc = frameDocument(el);
    if (doc?.body) visit(doc.body);
    else {
      const kids = renderedChildNodes(el);
      for (let i = 0; i < kids.length; i++) visit(kids[i] as Node);
    }
    if (block) parts.push('\n');
  };
  visit(root);
  return normalizeBlock(parts.join(''));
}

const target = (refs: RefStore, locator: Locator | undefined, fallback: () => Element): Element =>
  locator ? locateOne(locator, refs).el : fallback();

const body = (): Element => document.body ?? document.documentElement;

export function readText(
  refs: RefStore,
  args: { locator?: Locator; maxChars?: number; offset?: number },
): TextResult {
  const full = visibleText(target(refs, args.locator, body));
  const { text, ...chunk } = limitChars(full, args.maxChars, args.offset);
  return { text, length: full.length, ...chunk };
}

export function readHtml(
  refs: RefStore,
  args: { locator?: Locator; outer: boolean; maxChars?: number; offset?: number },
): HtmlResult {
  let full: string;
  if (args.locator) {
    const el = locateOne(args.locator, refs).el;
    full = args.outer ? el.outerHTML : el.innerHTML;
  } else {
    const root = document.documentElement;
    const doctype = document.doctype ? `<!DOCTYPE ${document.doctype.name}>\n` : '';
    full = args.outer ? doctype + root.outerHTML : root.innerHTML;
  }
  const { text, ...chunk } = limitChars(full, args.maxChars, args.offset);
  return { html: text, length: full.length, ...chunk };
}

const MAIN_CANDIDATES =
  'main, [role="main"], article, #content, #main, .content, .post, .article, .entry-content';

/** Readability-lite: the candidate container with the most text, else the body. */
export function mainContent(): Element {
  const root = body();
  const total = (root.textContent ?? '').length;
  let best: Element | undefined;
  let bestLength = 0;
  for (const el of Array.from(document.querySelectorAll(MAIN_CANDIDATES))) {
    const length = (el.textContent ?? '').length;
    if (length > bestLength && isVisible(el)) {
      best = el;
      bestLength = length;
    }
  }
  // A tiny "main" (e.g. a hero banner) is worse than the whole body.
  return best && bestLength >= total * 0.2 ? best : root;
}

export function readMarkdown(
  refs: RefStore,
  args: { locator?: Locator; maxChars?: number; offset?: number },
): MarkdownResult {
  const root = target(refs, args.locator, mainContent);
  const hiddenCache = new WeakMap<object, boolean>();
  const full = toMarkdown(root as unknown as MdNode, {
    isHidden: (node) => {
      const el = node as unknown as Element;
      let hidden = hiddenCache.get(el);
      if (hidden === undefined) {
        const style = el.ownerDocument.defaultView?.getComputedStyle(el);
        hidden = !style || style.display === 'none' || style.visibility === 'hidden';
        hiddenCache.set(el, hidden);
      }
      return hidden;
    },
    resolveUrl: (url) => {
      try {
        return new URL(url, document.baseURI).href;
      } catch {
        return url;
      }
    },
    children: (node) => renderedChildNodes(node as unknown as Element) as unknown as ArrayLike<MdNode>,
  });
  const { text, ...chunk } = limitChars(full, args.maxChars, args.offset);
  return { markdown: text, title: document.title, length: full.length, ...chunk };
}

export function readLinks(refs: RefStore, args: { filter?: string; limit: number }) {
  const filter = args.filter?.toLowerCase();
  const links: LinkInfo[] = [];
  let count = 0;
  walk(document.documentElement, (el) => {
    if ((el.tagName !== 'A' && el.tagName !== 'AREA') || !el.hasAttribute('href')) return undefined;
    const href = (el as HTMLAnchorElement).href;
    const text = accessibleName(el, 'link', 200);
    if (filter && !text.toLowerCase().includes(filter) && !href.toLowerCase().includes(filter))
      return undefined;
    count++;
    if (links.length < args.limit) links.push({ ref: refs.refOf(el), text, href, visible: isVisible(el) });
    return undefined;
  });
  return { links, count, truncated: count > links.length };
}

const MASK = '••••';
const NOT_FIELDS = new Set(['FIELDSET', 'OBJECT', 'OUTPUT']);

function field(refs: RefStore, el: Element): FormField | undefined {
  if (NOT_FIELDS.has(el.tagName)) return undefined;
  const input = el as HTMLInputElement;
  const type =
    el.tagName === 'INPUT'
      ? input.type
      : el.tagName === 'BUTTON'
        ? input.type || 'submit'
        : el.tagName.toLowerCase();
  if (type === 'hidden') return undefined;
  const result: FormField = {
    ref: refs.refOf(el),
    tag: el.tagName.toLowerCase(),
    type,
    name: input.name ?? '',
    label: accessibleName(el, roleOf(el), 200),
    value: type === 'password' && input.value ? MASK : String(input.value ?? ''),
    required: input.required === true,
    disabled: input.disabled === true,
  };
  if (type === 'checkbox' || type === 'radio') result.checked = input.checked;
  if (el.tagName === 'SELECT') {
    result.options = Array.from((el as HTMLSelectElement).options).map((o) => ({
      value: o.value,
      label: normalizeSpace(o.label || o.text),
      selected: o.selected,
    }));
  }
  return result;
}

const FIELD_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON']);

export function readForms(refs: RefStore): { forms: FormInfo[] } {
  const forms: FormInfo[] = [];
  const orphans: FormField[] = [];
  walk(document.documentElement, (el) => {
    if (el.tagName === 'FORM') {
      const form = el as HTMLFormElement;
      const info: FormInfo = { ref: refs.refOf(form), fields: [] };
      const name = form.getAttribute('name') ?? form.id;
      if (name) info.name = name;
      if (form.getAttribute('action') !== null) info.action = form.action;
      info.method = (form.getAttribute('method') ?? 'get').toLowerCase();
      for (const control of Array.from(form.elements)) {
        const f = field(refs, control);
        if (f) info.fields.push(f);
      }
      forms.push(info);
    } else if (FIELD_TAGS.has(el.tagName) && !(el as HTMLInputElement).form) {
      const f = field(refs, el);
      if (f) orphans.push(f);
    }
    return undefined;
  });
  if (orphans.length > 0) forms.push({ name: '(fields outside any form)', fields: orphans });
  return { forms };
}

export function findText(refs: RefStore, args: { text: string; regex: boolean; limit: number }) {
  let matcher: (t: string) => boolean;
  try {
    matcher = args.regex ? regexMatcher(args.text) : textMatcher(args.text, false);
  } catch (error) {
    throw new AgentError('E_INVALID_PARAMS', `Invalid regular expression: ${(error as Error).message}`);
  }
  const all = textSearch(document.documentElement, matcher);
  const visible = all.map((el) => ({ el, visible: isVisible(el) }));
  visible.sort((a, b) => Number(b.visible) - Number(a.visible));
  const matches: FindMatch[] = visible.slice(0, args.limit).map(({ el, visible: shown }) => {
    const role = roleOf(el);
    return {
      ref: refs.refOf(el),
      role,
      name: accessibleName(el, role, 100),
      text: truncate(contentText(el, 1000), 200),
      tag: el.tagName.toLowerCase(),
      visible: shown,
    };
  });
  return { matches, count: all.length, truncated: all.length > matches.length };
}

const URL_PROPS = new Set(['href', 'src', 'action', 'currentSrc', 'poster']);

export function querySelectorData(
  refs: RefStore,
  args: { selector: string; attrs?: string[]; limit: number },
) {
  const found = new Set<Element>();
  try {
    for (const root of queryRoots(document))
      for (const el of Array.from(root.querySelectorAll(args.selector))) found.add(el);
  } catch (error) {
    throw new AgentError(
      'E_INVALID_PARAMS',
      `Invalid CSS selector ${JSON.stringify(args.selector)}: ${(error as Error).message}`,
    );
  }
  const items: QueryItem[] = [];
  for (const el of found) {
    if (items.length >= args.limit) break;
    const attrs: Record<string, string | null> = {};
    for (const name of args.attrs ?? []) {
      if (name === 'ref') attrs.ref = refs.refOf(el);
      else if (name === 'html') attrs.html = el.outerHTML;
      else if (name === 'text') attrs.text = contentText(el, 20_000);
      else if (name === 'value') attrs.value = 'value' in el ? String((el as HTMLInputElement).value) : null;
      else if (URL_PROPS.has(name) && typeof (el as unknown as Record<string, unknown>)[name] === 'string')
        attrs[name] = (el as unknown as Record<string, string>)[name] || el.getAttribute(name);
      else attrs[name] = el.getAttribute(name);
    }
    items.push({ text: contentText(el, 20_000), attrs });
  }
  return { items, count: found.size, truncated: found.size > items.length };
}

export function pageInfo(): PageInfo {
  const frames: { url: string; name: string }[] = [];
  walk(document.documentElement, (el) => {
    if (el.tagName !== 'IFRAME' && el.tagName !== 'FRAME') return undefined;
    const frame = el as HTMLIFrameElement;
    let url = frame.src;
    try {
      url = frame.contentWindow?.location.href ?? url;
    } catch {
      // Cross-origin: keep the src attribute.
    }
    frames.push({ url, name: frame.name });
    return undefined;
  });
  const scrolling = document.scrollingElement ?? document.documentElement;
  return {
    url: location.href,
    title: document.title,
    readyState: document.readyState,
    viewport: { width: innerWidth, height: innerHeight, deviceScaleFactor: devicePixelRatio },
    scroll: { x: Math.round(scrollX), y: Math.round(scrollY) },
    document: { width: scrolling.scrollWidth, height: scrolling.scrollHeight },
    frames,
  };
}

export function elementInfo(refs: RefStore, locator: Locator): ElementInfo {
  const { el, count } = locateOne(locator, refs);
  const role = roleOf(el);
  const attrs: Record<string, string> = {};
  for (const a of Array.from(el.attributes)) attrs[a.name] = a.value;
  const info: ElementInfo = {
    ref: refs.refOf(el),
    tag: el.tagName.toLowerCase(),
    role,
    name: accessibleName(el, role, 200),
    text: truncate(contentText(el, 2000), 500),
    rect: viewportRect(el),
    visible: isVisible(el),
    enabled: isEnabled(el),
    attrs,
    count,
  };
  if (
    'value' in el &&
    typeof (el as HTMLInputElement).value === 'string' &&
    el.tagName !== 'BUTTON' &&
    el.tagName !== 'LI'
  )
    info.value = (el as HTMLInputElement).type === 'password' ? MASK : (el as HTMLInputElement).value;
  const checked = checkedState(el);
  if (typeof checked === 'boolean') info.checked = checked;
  return info;
}
