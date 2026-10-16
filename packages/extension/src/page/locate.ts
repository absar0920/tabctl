import type { Locator } from '@tabctl/protocol';
import { accessibleName, checkedState, headingLevel, renderedChildNodes, roleOf } from './aria.js';
import { frameDocument, isEnabled, isVisible, queryRoots, SKIP_TAGS, walk } from './dom.js';
import { AgentError, notFound } from './errors.js';
import type { RefStore } from './refs.js';
import { nameMatcher, normalizeSpace, type TextMatcher, textMatcher } from './text.js';

/**
 * Resolves parsed locators (see `parseLocator` in @tabctl/protocol) to elements. All engines search
 * the composed tree (shadow roots, same-origin iframes) except XPath, which is document-scoped.
 */

export const describeLocator = (loc: Locator): string => {
  switch (loc.kind) {
    case 'ref':
      return loc.ref;
    case 'css':
      return `css=${loc.selector}`;
    case 'text':
      return `text=${loc.exact ? JSON.stringify(loc.text) : loc.text}`;
    case 'xpath':
      return `xpath=${loc.expression}`;
    case 'role':
      return `role=${loc.role}${loc.name !== undefined ? `[name=${JSON.stringify(loc.name)}]` : ''}`;
  }
};

function cssAll(selector: string, scope: Element | Document): Element[] {
  const found = new Set<Element>();
  try {
    for (const root of queryRoots(scope)) {
      for (const el of Array.from(root.querySelectorAll(selector))) found.add(el);
    }
  } catch (error) {
    throw new AgentError(
      'E_INVALID_PARAMS',
      `Invalid CSS selector ${JSON.stringify(selector)}: ${(error as Error).message}`,
    );
  }
  return [...found];
}

function xpathAll(expression: string, scope: Element | Document): Element[] {
  const doc = scope.nodeType === Node.DOCUMENT_NODE ? (scope as Document) : (scope.ownerDocument as Document);
  let snapshot: XPathResult;
  try {
    snapshot = doc.evaluate(expression, scope, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
  } catch (error) {
    throw new AgentError(
      'E_INVALID_PARAMS',
      `Invalid XPath ${JSON.stringify(expression)}: ${(error as Error).message}`,
    );
  }
  const out: Element[] = [];
  for (let i = 0; i < snapshot.snapshotLength; i++) {
    const node = snapshot.snapshotItem(i);
    const el = node?.nodeType === Node.ELEMENT_NODE ? (node as Element) : node?.parentElement;
    if (el && !out.includes(el)) out.push(el);
  }
  return out;
}

const BLOCKISH =
  /^(DIV|P|LI|TD|TH|TR|H[1-6]|SECTION|ARTICLE|HEADER|FOOTER|NAV|MAIN|ASIDE|UL|OL|DL|DT|DD|FORM|FIELDSET|TABLE|BR|BLOCKQUOTE|PRE|FIGURE|FIGCAPTION|LABEL|OPTION|BUTTON)$/;

/**
 * Elements whose text matches, keeping only the *smallest* ones: an element is reported when it matches
 * and none of its descendants does (Playwright semantics).
 */
export function textSearch(root: Element, match: TextMatcher, limit = Number.POSITIVE_INFINITY): Element[] {
  const out: Element[] = [];
  const visit = (el: Element, depth: number): [string, boolean] => {
    if (out.length >= limit || depth > 400) return ['', false];
    let text = '';
    let childMatched = false;
    if (el.tagName === 'INPUT') {
      const type = (el as HTMLInputElement).type;
      if (type === 'button' || type === 'submit' || type === 'reset') text = (el as HTMLInputElement).value;
    }
    const frameDoc = frameDocument(el);
    const nodes: ArrayLike<Node> = frameDoc?.documentElement
      ? [frameDoc.documentElement]
      : renderedChildNodes(el);
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i] as Node;
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.nodeValue ?? '';
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const child = node as Element;
        if (SKIP_TAGS.has(child.tagName)) continue;
        const [childText, matched] = visit(child, depth + 1);
        childMatched ||= matched;
        text += BLOCKISH.test(child.tagName) ? ` ${childText} ` : childText;
      }
    }
    if (!childMatched && text.length > 0 && match(normalizeSpace(text))) {
      out.push(el);
      return [text, true];
    }
    return [text, childMatched];
  };
  visit(root, 0);
  return out;
}

type RoleLocator = Extract<Locator, { kind: 'role' }>;

function attrMatches(el: Element, key: string, wanted: string | number | boolean): boolean {
  switch (key) {
    case 'level':
      return headingLevel(el) === Number(wanted);
    case 'checked': {
      const state = checkedState(el);
      return wanted === 'mixed' ? state === null : state === (wanted === true || wanted === 'true');
    }
    case 'disabled':
      return !isEnabled(el) === (wanted === true || wanted === 'true');
    case 'expanded':
      return (
        (el.getAttribute('aria-expanded') === 'true' ||
          (el.tagName === 'DETAILS' && (el as HTMLDetailsElement).open)) ===
        (wanted === true || wanted === 'true')
      );
    case 'selected':
      return (
        (el.getAttribute('aria-selected') === 'true' || (el as HTMLOptionElement).selected === true) ===
        (wanted === true || wanted === 'true')
      );
    case 'pressed':
      return (el.getAttribute('aria-pressed') === 'true') === (wanted === true || wanted === 'true');
    case 'includeHidden':
    case 'include-hidden':
      return true;
    default: {
      const value = el.getAttribute(`aria-${key}`) ?? el.getAttribute(key);
      return wanted === true ? value !== null : value === String(wanted);
    }
  }
}

function roleSearch(loc: RoleLocator, scope: Element): Element[] {
  const includeHidden = loc.attrs.includeHidden === true || loc.attrs['include-hidden'] === true;
  const name = loc.name === undefined ? undefined : nameMatcher(loc.name, loc.exact);
  const out: Element[] = [];
  walk(scope, (el) => {
    if (el.getAttribute('aria-hidden') === 'true' && !includeHidden) return false;
    const role = roleOf(el);
    if (role !== loc.role) return undefined;
    if (!includeHidden && !isVisible(el)) return undefined;
    for (const [key, value] of Object.entries(loc.attrs)) if (!attrMatches(el, key, value)) return undefined;
    if (name && !name(accessibleName(el, role, 1000))) return undefined;
    out.push(el);
    return undefined;
  });
  return out;
}

/** All elements matching a locator, in document order (refs resolve to exactly one element). */
export function locateAll(loc: Locator, refs: RefStore, scope?: Element): Element[] {
  const root = scope ?? document.documentElement;
  switch (loc.kind) {
    case 'ref':
      return [refs.require(loc.ref)];
    case 'css':
      return cssAll(loc.selector, scope ?? document);
    case 'xpath':
      return xpathAll(loc.expression, scope ?? document);
    case 'text':
      return textSearch(root, textMatcher(loc.text, loc.exact));
    case 'role':
      return roleSearch(loc, root);
  }
}

/**
 * First match, preferring a visible element over hidden ones (agents act on what is shown).
 * Returns undefined when nothing matches.
 */
export function locateFirst(
  loc: Locator,
  refs: RefStore,
  scope?: Element,
): { el: Element; count: number } | undefined {
  const all = locateAll(loc, refs, scope);
  if (all.length === 0) return undefined;
  const el = all.length === 1 ? (all[0] as Element) : (all.find(isVisible) ?? (all[0] as Element));
  return { el, count: all.length };
}

/** Like {@link locateFirst} but throws E_ELEMENT_NOT_FOUND. */
export function locateOne(loc: Locator, refs: RefStore, scope?: Element): { el: Element; count: number } {
  const hit = locateFirst(loc, refs, scope);
  if (!hit) throw notFound(describeLocator(loc));
  return hit;
}
