import type { Point, Rect } from './protocol.js';

/**
 * DOM traversal and geometry for the page agent. The walk follows the *composed* (rendered) tree: open
 * and (where the browser lets extensions see them) closed shadow roots, slotted children in slot order,
 * and the documents of same-origin iframes. Cross-origin iframes are leaves.
 */

/** Subtrees that never render content. */
export const SKIP_TAGS: ReadonlySet<string> = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'HEAD',
  'META',
  'LINK',
  'TITLE',
  'BASE',
]);

type ShadowAccess = { dom?: { openOrClosedShadowRoot?(el: Element): ShadowRoot | null } };
const chromeDom = (globalThis as { chrome?: ShadowAccess }).chrome?.dom;

/**
 * Shadow root of a host, including closed roots when the extension API exposes them. Closed roots are
 * only looked up on custom elements (tag names with a dash): built-in hosts virtually never use closed
 * roots, and the extension API call is much slower than reading `shadowRoot` (hot path of the mapper).
 */
export function shadowOf(el: Element): ShadowRoot | null {
  const open = el.shadowRoot;
  if (open || !el.tagName.includes('-')) return open;
  try {
    const firefox = (el as Element & { openOrClosedShadowRoot?: ShadowRoot | null }).openOrClosedShadowRoot;
    if (firefox) return firefox;
    return chromeDom?.openOrClosedShadowRoot?.(el) ?? null;
  } catch {
    return null;
  }
}

/** Document of a same-origin (i)frame, or null. */
export function frameDocument(el: Element): Document | null {
  if (el.tagName !== 'IFRAME' && el.tagName !== 'FRAME') return null;
  try {
    return (el as HTMLIFrameElement).contentDocument ?? null;
  } catch {
    return null;
  }
}

/** Rendered children of an element in the composed tree. */
export function composedChildren(el: Element): ArrayLike<Element> {
  const shadow = shadowOf(el);
  if (shadow) return shadow.children;
  if (el.tagName === 'SLOT') {
    const assigned = (el as HTMLSlotElement).assignedElements();
    return assigned.length > 0 ? assigned : el.children;
  }
  const doc = frameDocument(el);
  if (doc) return doc.documentElement ? [doc.documentElement] : [];
  return el.children;
}

/**
 * Depth-first pre-order walk of the composed tree. `visit` returns false to skip an element's subtree,
 * or `'stop'` to end the walk.
 */
export function walk(
  root: Element,
  visit: (el: Element, depth: number) => boolean | 'stop' | undefined,
): void {
  const stack: [Element, number][] = [[root, 0]];
  while (stack.length > 0) {
    const [el, depth] = stack.pop() as [Element, number];
    if (SKIP_TAGS.has(el.tagName)) continue;
    const result = visit(el, depth);
    if (result === 'stop') return;
    if (result === false) continue;
    const children = composedChildren(el);
    for (let i = children.length - 1; i >= 0; i--) stack.push([children[i] as Element, depth + 1]);
  }
}

/** Every document/shadow root reachable from `root` (for CSS queries that pierce shadow DOM and frames). */
export function queryRoots(root: Element | Document): (Document | ShadowRoot | Element)[] {
  const roots: (Document | ShadowRoot | Element)[] = [root];
  const start = root.nodeType === Node.DOCUMENT_NODE ? (root as Document).documentElement : (root as Element);
  if (!start) return roots;
  walk(start, (el) => {
    const shadow = shadowOf(el);
    if (shadow) roots.push(shadow);
    const doc = frameDocument(el);
    if (doc) roots.push(doc);
    return undefined;
  });
  return roots;
}

/** Parent in the composed tree (crosses shadow boundaries and iframe documents). */
export function composedParent(node: Node): Element | null {
  if (node instanceof Element && node.assignedSlot) return node.assignedSlot;
  const parent = node.parentNode;
  if (!parent) return null;
  // nodeType checks instead of instanceof: nodes of iframe documents belong to another realm.
  if (parent.nodeType === Node.DOCUMENT_FRAGMENT_NODE) return (parent as ShadowRoot).host ?? null;
  if (parent.nodeType === Node.DOCUMENT_NODE)
    return ((parent as Document).defaultView?.frameElement as Element | null) ?? null;
  return parent as Element;
}

/** True when `inner` is `outer` or inside it in the composed tree. */
export function composedContains(outer: Element, inner: Node | null): boolean {
  for (let n: Node | null = inner; n; n = composedParent(n)) if (n === outer) return true;
  return false;
}

const styleOf = (el: Element): CSSStyleDeclaration | undefined =>
  el.ownerDocument.defaultView?.getComputedStyle(el);

/** Rendered with a non-empty box and not `visibility: hidden` (opacity 0 still counts as visible). */
export function isVisible(el: Element): boolean {
  if (typeof el.checkVisibility === 'function') {
    if (!el.checkVisibility({ visibilityProperty: true })) return false;
  } else {
    const style = styleOf(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/** Hidden through `display: none` on itself or an ancestor (its whole subtree is hidden). */
export function isDisplayNone(el: Element): boolean {
  if (typeof el.checkVisibility === 'function') {
    if (el.checkVisibility()) return false;
    return styleOf(el)?.display !== 'contents';
  }
  return styleOf(el)?.display === 'none';
}

export function isEnabled(el: Element): boolean {
  if ((el as HTMLButtonElement).disabled === true) return false;
  try {
    if (el.matches(':disabled')) return false;
  } catch {
    // Non-form elements in old engines.
  }
  for (let n: Element | null = el; n; n = n.parentElement) {
    if (n.getAttribute('aria-disabled') === 'true') return false;
  }
  return true;
}

const TEXT_INPUT_TYPES = new Set([
  '',
  'text',
  'search',
  'url',
  'tel',
  'email',
  'password',
  'number',
  'date',
  'datetime-local',
  'month',
  'time',
  'week',
]);

/** Text-like `<input>` types (accept typed text). */
export const isTextInput = (el: Element): el is HTMLInputElement =>
  el.tagName === 'INPUT' && TEXT_INPUT_TYPES.has((el as HTMLInputElement).type.toLowerCase());

/** Accepts a value: text inputs, textareas, selects and contenteditable hosts, not read-only. */
export function isEditable(el: Element): boolean {
  if (el.tagName === 'TEXTAREA' || isTextInput(el)) return !(el as HTMLInputElement).readOnly;
  if (el.tagName === 'SELECT') return true;
  if (el.tagName === 'INPUT')
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'hidden'].includes(
      (el as HTMLInputElement).type,
    );
  return (el as HTMLElement).isContentEditable === true;
}

/** The window of the top frame the agent runs in. */
const topWindow = (): Window => window;

/** Offset of an element's own document relative to the top-level viewport (iframe chain). */
export function frameOffset(el: Element): Point {
  let x = 0;
  let y = 0;
  let win = el.ownerDocument.defaultView;
  while (win && win !== topWindow()) {
    const frame = win.frameElement;
    if (!frame) break;
    const r = frame.getBoundingClientRect();
    x += r.left + frame.clientLeft;
    y += r.top + frame.clientTop;
    win = frame.ownerDocument.defaultView;
  }
  return { x, y };
}

const round = (n: number): number => Math.round(n * 100) / 100;

/** Bounding rect in top-level viewport CSS pixels. */
export function viewportRect(el: Element): Rect {
  const r = el.getBoundingClientRect();
  const o = frameOffset(el);
  return { x: round(r.left + o.x), y: round(r.top + o.y), width: round(r.width), height: round(r.height) };
}

/** Viewport size of the top frame. */
export const viewportSize = (): { width: number; height: number } => ({
  width: window.innerWidth,
  height: window.innerHeight,
});

/** Intersection of a rect with the viewport, or null when it is fully outside. */
export function visiblePart(rect: Rect): Rect | null {
  const vp = viewportSize();
  const x1 = Math.max(rect.x, 0);
  const y1 = Math.max(rect.y, 0);
  const x2 = Math.min(rect.x + rect.width, vp.width);
  const y2 = Math.min(rect.y + rect.height, vp.height);
  if (x2 <= x1 || y2 <= y1) return null;
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

export function isFullyInViewport(rect: Rect): boolean {
  const vp = viewportSize();
  return rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= vp.width && rect.y + rect.height <= vp.height;
}

/** Short CSS-like description for error messages: `button#save.primary`. */
export function describe(el: Element): string {
  let out = el.tagName.toLowerCase();
  if (el.id) out += `#${el.id}`;
  const classes = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean) : [];
  if (classes.length > 0) out += `.${classes.slice(0, 3).join('.')}`;
  return out;
}

/** Deepest focused element, through shadow roots and same-origin iframes. */
export function deepActiveElement(): Element | null {
  let el: Element | null = document.activeElement;
  for (;;) {
    if (!el) return null;
    const shadow = shadowOf(el);
    if (shadow?.activeElement) {
      el = shadow.activeElement;
      continue;
    }
    const doc = frameDocument(el);
    if (doc?.activeElement && doc.activeElement !== doc.body) {
      el = doc.activeElement;
      continue;
    }
    return el;
  }
}
