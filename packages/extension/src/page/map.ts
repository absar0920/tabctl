import { accessibleName, checkedState, contentText, headingLevel, roleOf } from './aria.js';
import { composedChildren, isTextInput, isVisible, SKIP_TAGS, viewportRect, viewportSize } from './dom.js';
import { formatMap } from './format.js';
import { locateOne } from './locate.js';
import type { AttrValue, MapArgs, MapElement, MapResult, Rect } from './protocol.js';
import type { RefStore } from './refs.js';
import { normalizeSpace, truncate } from './text.js';

/**
 * The mapper (SPEC §6): one pass over the composed tree collecting visible interactive or meaningful
 * elements. Computed style is read once per element (prunes `display: none` subtrees and detects
 * `cursor: pointer` click targets); layout is only queried for collected elements.
 */

const INTERACTIVE_TAGS: ReadonlySet<string> = new Set(['BUTTON', 'SELECT', 'TEXTAREA', 'SUMMARY']);

const INTERACTIVE_ROLES: ReadonlySet<string> = new Set([
  'button',
  'link',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'textbox',
  'searchbox',
  'combobox',
  'listbox',
  'slider',
  'spinbutton',
  'treeitem',
  'gridcell',
  'scrollbar',
]);

const MEANINGFUL_ROLES: ReadonlySet<string> = new Set([
  'heading',
  'img',
  'dialog',
  'alertdialog',
  'alert',
  'iframe',
  'tabpanel',
  'progressbar',
  'meter',
]);

const VALUE_ROLES: ReadonlySet<string> = new Set([
  'textbox',
  'searchbox',
  'combobox',
  'listbox',
  'slider',
  'spinbutton',
  'progressbar',
  'meter',
]);
const CHECKABLE_ROLES: ReadonlySet<string> = new Set([
  'checkbox',
  'radio',
  'switch',
  'menuitemcheckbox',
  'menuitemradio',
]);

type Kind = 'interactive' | 'meaningful' | 'text';

interface Ctx {
  insideInteractive: boolean;
  parentCursor: string;
}

const hasOwnText = (el: Element): boolean => {
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === Node.TEXT_NODE && /\S/.test(n.nodeValue ?? '')) return true;
  }
  return false;
};

function classify(el: Element, role: string, cursor: string, ctx: Ctx, all: boolean): Kind | undefined {
  const tag = el.tagName;
  if (tag === 'HTML' || tag === 'BODY') return undefined;
  if (
    INTERACTIVE_TAGS.has(tag) ||
    (tag === 'INPUT' && role !== 'none') ||
    (tag === 'A' && el.hasAttribute('href'))
  )
    return 'interactive';
  if (INTERACTIVE_ROLES.has(role) || el.hasAttribute('onclick')) return 'interactive';
  if (role === 'textbox') return 'interactive'; // contenteditable host
  const tabindex = el.getAttribute('tabindex');
  if (tabindex !== null && Number(tabindex) >= 0) return 'interactive';
  if (ctx.insideInteractive) return undefined;
  if (cursor === 'pointer' && ctx.parentCursor !== 'pointer' && (hasOwnText(el) || el.children.length > 0))
    return 'interactive';
  if (MEANINGFUL_ROLES.has(role)) {
    if (role === 'img' && !accessibleName(el, role)) return undefined;
    return 'meaningful';
  }
  if (tag === 'LABEL') {
    const control = (el as HTMLLabelElement).control;
    if (control && !isVisible(control)) return 'meaningful';
  }
  if (all && hasOwnText(el)) return 'text';
  return undefined;
}

const MASK = '••••';

function displayValue(el: Element, role: string): string | undefined {
  if (el.tagName === 'SELECT') {
    const select = el as HTMLSelectElement;
    return Array.from(select.selectedOptions)
      .map((o) => normalizeSpace(o.label || o.text))
      .join(', ');
  }
  if (el.tagName === 'TEXTAREA' || isTextInput(el)) {
    const input = el as HTMLInputElement;
    if (input.type === 'password') return input.value ? MASK : '';
    return truncate(input.value, 120);
  }
  if (el.tagName === 'INPUT' && ['range', 'color'].includes((el as HTMLInputElement).type))
    return (el as HTMLInputElement).value;
  if (!VALUE_ROLES.has(role)) return undefined;
  if ((el as HTMLElement).isContentEditable) return truncate(normalizeSpace(el.textContent ?? ''), 120);
  const now = el.getAttribute('aria-valuenow') ?? el.getAttribute('value');
  return now ?? undefined;
}

function statesOf(el: Element, role: string): string[] {
  const states: string[] = [];
  const html = el as HTMLInputElement;
  if (html.disabled === true || el.getAttribute('aria-disabled') === 'true') states.push('disabled');
  if (CHECKABLE_ROLES.has(role)) {
    const checked = checkedState(el);
    states.push(checked === null ? 'mixed' : checked ? 'checked' : 'unchecked');
  } else if (el.getAttribute('aria-pressed') === 'true') states.push('pressed');
  const expanded = el.getAttribute('aria-expanded');
  if (expanded === 'true' || (el.tagName === 'DETAILS' && (el as HTMLDetailsElement).open))
    states.push('expanded');
  else if (expanded === 'false') states.push('collapsed');
  if (
    el.getAttribute('aria-selected') === 'true' ||
    (el.tagName === 'OPTION' && (el as HTMLOptionElement).selected)
  )
    states.push('selected');
  if (html.required === true || el.getAttribute('aria-required') === 'true') states.push('required');
  if (html.readOnly === true || el.getAttribute('aria-readonly') === 'true') states.push('readonly');
  if (el.getAttribute('aria-invalid') === 'true') states.push('invalid');
  if (el.tagName === 'SELECT' && (el as HTMLSelectElement).multiple) states.push('multiple');
  if (el === el.ownerDocument.activeElement) states.push('focused');
  return states;
}

const PLAIN_INPUT_TYPES = new Set([
  'text',
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'search',
  'range',
  'number',
]);

function attrsOf(el: Element, role: string, json: boolean): Record<string, AttrValue> {
  const attrs: Record<string, AttrValue> = {};
  if (role === 'heading') {
    const level = headingLevel(el);
    if (level !== undefined) attrs.level = level;
  }
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    if (!PLAIN_INPUT_TYPES.has(type)) attrs.type = type;
  }
  if (role === 'link') {
    const href = (el as HTMLAnchorElement).href;
    if (typeof href === 'string' && href) attrs.href = href;
  }
  if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
    const src = (el as HTMLIFrameElement).src;
    if (src) attrs.src = src;
  }
  if (json) {
    for (const name of ['id', 'name', 'placeholder', 'aria-label', 'title']) {
      const value = el.getAttribute(name);
      if (value) attrs[name] = value;
    }
  }
  return attrs;
}

const intersectsViewport = (r: Rect, vp: { width: number; height: number }): boolean =>
  r.x < vp.width && r.y < vp.height && r.x + r.width > 0 && r.y + r.height > 0;

/** Collects the map of a document (or of the `within` element). */
export function mapPage(args: MapArgs, refs: RefStore): MapResult {
  const root = args.within ? locateOne(args.within, refs).el : document.documentElement;
  const json = args.format === 'json';
  const viewport = viewportSize();
  const elements: MapElement[] = [];
  let truncated = false;

  const visit = (el: Element, ctx: Ctx): void => {
    if (truncated || SKIP_TAGS.has(el.tagName) || el.getAttribute('aria-hidden') === 'true') return;
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);
    if (!style || style.display === 'none') return;
    const role = roleOf(el);
    const kind = classify(el, role, style.cursor, ctx, args.all);
    if (kind && style.visibility === 'visible' && role !== 'none' && role !== 'presentation') {
      const rect = viewportRect(el);
      if (rect.width > 0 && rect.height > 0 && (!args.viewportOnly || intersectsViewport(rect, viewport))) {
        if (elements.length >= args.max) {
          truncated = true;
          return;
        }
        const effectiveRole =
          kind === 'text' && role === 'generic' ? 'text' : role === 'generic' ? 'clickable' : role;
        const name =
          kind === 'text' ? truncate(contentText(el, 400), 200) : accessibleName(el, effectiveRole, 100);
        const record: MapElement = {
          ref: refs.refOf(el),
          role: effectiveRole,
          name,
          tag: el.tagName.toLowerCase(),
          rect,
          attrs: attrsOf(el, role, json),
          states: statesOf(el, role),
        };
        const value = displayValue(el, role);
        if (value !== undefined) record.value = value;
        elements.push(record);
      }
    }
    const next: Ctx = {
      insideInteractive: ctx.insideInteractive || kind === 'interactive',
      parentCursor: style.cursor,
    };
    const children = composedChildren(el);
    for (let i = 0; i < children.length && !truncated; i++) visit(children[i] as Element, next);
  };
  visit(root, { insideInteractive: false, parentCursor: 'auto' });

  const scrolling = document.scrollingElement ?? document.documentElement;
  const result: MapResult = {
    url: location.href,
    title: document.title,
    viewport,
    scroll: { x: Math.round(scrollX), y: Math.round(scrollY), height: scrolling.scrollHeight },
    count: elements.length,
    truncated,
    generation: refs.generation,
  };
  if (json) result.elements = elements;
  else
    result.text = formatMap(
      { title: result.title, url: result.url, viewport, scroll: result.scroll },
      elements,
      truncated,
      args.max,
    );
  return result;
}
