import type { Locator } from '@tabctl/protocol';
import { pageKeyboard } from '../background/drivers/page-input.js';
import { checkedState } from './aria.js';
import {
  composedContains,
  composedParent,
  deepActiveElement,
  describe,
  frameOffset,
  isEditable,
  isEnabled,
  isFullyInViewport,
  isTextInput,
  isVisible,
  viewportRect,
  visiblePart,
} from './dom.js';
import { AgentError, notInteractable } from './errors.js';
import { locateFirst, locateOne } from './locate.js';
import type {
  ClickArgs,
  FocusedInfo,
  KeyStep,
  PageFile,
  Point,
  ProbeArgs,
  ProbeResult,
  ScrollArgs,
  ScrollResult,
  WaitState,
} from './protocol.js';
import { visibleText } from './read.js';
import type { RefStore } from './refs.js';
import { normalizeSpace } from './text.js';

/**
 * Element actions of the page agent: actionability probes (used by the background's auto-wait loop)
 * and the synthetic-event fallbacks used when the debugger (trusted CDP input) is unavailable.
 */

const scrollOptions: ScrollIntoViewOptions = { block: 'center', inline: 'center', behavior: 'instant' };

const centerOf = (r: { x: number; y: number; width: number; height: number }): Point => ({
  x: Math.round((r.x + r.width / 2) * 100) / 100,
  y: Math.round((r.y + r.height / 2) * 100) / 100,
});

const isToggle = (el: Element): boolean =>
  el.tagName === 'INPUT' && ['checkbox', 'radio'].includes((el as HTMLInputElement).type);

function labelsOf(el: Element): Element[] {
  const labels = (el as HTMLInputElement).labels;
  return labels ? Array.from(labels) : [];
}

/** What receives a click at the element's center, when it is not the element itself (or its label). */
function coveringElement(el: Element, original: Element, viewportPoint: Point): string | undefined {
  const root = el.getRootNode() as Document | ShadowRoot;
  if (typeof root.elementFromPoint !== 'function') return undefined;
  const offset = frameOffset(el);
  const hit = root.elementFromPoint(viewportPoint.x - offset.x, viewportPoint.y - offset.y);
  if (!hit) return 'nothing (the point is outside the viewport)';
  if (composedContains(el, hit) || composedContains(original, hit)) return undefined;
  if (labelsOf(original).some((label) => composedContains(label, hit))) return undefined;
  return describe(hit);
}

export function probe(refs: RefStore, args: ProbeArgs): ProbeResult | null {
  const found = locateFirst(args.locator, refs);
  if (!found) return null;
  const original = found.el;
  let el = original;
  let visible = isVisible(el);
  let retargeted = false;
  if (!visible && args.retargetLabel && isToggle(el)) {
    const label = labelsOf(el).find(isVisible);
    if (label) {
      el = label;
      visible = true;
      retargeted = true;
    }
  }
  let rect = viewportRect(el);
  if (visible && args.scroll && !isFullyInViewport(rect)) {
    el.scrollIntoView(scrollOptions);
    rect = viewportRect(el);
  }
  const part = visiblePart(rect);
  const point = centerOf(part ?? rect);
  const result: ProbeResult = {
    ref: refs.refOf(el),
    targetRef: refs.refOf(original),
    count: found.count,
    tag: el.tagName.toLowerCase(),
    visible,
    enabled: isEnabled(original),
    editable: isEditable(original),
    draggable: el.getAttribute('draggable') === 'true',
    rect,
    point,
    scroll: { x: scrollX, y: scrollY },
  };
  if (retargeted) result.retargeted = true;
  if (visible && args.hitTest) {
    const covered = part
      ? coveringElement(el, original, point)
      : 'nothing (the element is outside the viewport)';
    if (covered) result.covered = covered;
  }
  return result;
}

export function waitState(
  refs: RefStore,
  locator: Locator,
  state: WaitState,
): { met: boolean; refMissing: boolean } {
  let found: { el: Element } | undefined;
  try {
    found = locateFirst(locator, refs);
  } catch (error) {
    if (error instanceof AgentError && error.code === 'E_REF_NOT_FOUND')
      return { met: state === 'detached' || state === 'hidden', refMissing: true };
    throw error;
  }
  const visible = found !== undefined && isVisible(found.el);
  const met =
    state === 'attached'
      ? found !== undefined
      : state === 'detached'
        ? found === undefined
        : state === 'visible'
          ? visible
          : !visible;
  return { met, refMissing: false };
}

export function hasText(text: string): boolean {
  const wanted = normalizeSpace(text).toLowerCase();
  return normalizeSpace(visibleText(document.body ?? document.documentElement))
    .toLowerCase()
    .includes(wanted);
}

// ---------------------------------------------------------------------------------------------
// Synthetic mouse
// ---------------------------------------------------------------------------------------------

const BUTTON_INDEX = { left: 0, middle: 1, right: 2 } as const;
const BUTTONS_MASK = [1, 4, 2] as const;

function mouseInit(
  el: Element,
  button: number,
  detail: number,
  pressed: boolean,
  modifiers: number,
): PointerEventInit {
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  return {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: el.ownerDocument.defaultView,
    clientX: x,
    clientY: y,
    screenX: x,
    screenY: y,
    button,
    buttons: pressed ? (BUTTONS_MASK[button] ?? 1) : 0,
    detail,
    altKey: (modifiers & 1) !== 0,
    ctrlKey: (modifiers & 2) !== 0,
    metaKey: (modifiers & 4) !== 0,
    shiftKey: (modifiers & 8) !== 0,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
  };
}

function fire(el: Element, type: string, init: PointerEventInit): boolean {
  const Ctor = type.startsWith('pointer') ? PointerEvent : MouseEvent;
  const bubbles =
    type !== 'mouseenter' && type !== 'mouseleave' && type !== 'pointerenter' && type !== 'pointerleave';
  return el.dispatchEvent(new Ctor(type, { ...init, bubbles }));
}

const FOCUSABLE =
  'a[href],area[href],button,input,select,textarea,summary,[tabindex],[contenteditable=""],[contenteditable="true"]';

function hoverSequence(el: Element, modifiers: number): void {
  const init = mouseInit(el, 0, 0, false, modifiers);
  for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove'])
    fire(el, type, init);
}

export function syntheticClick(refs: RefStore, args: ClickArgs): { tag: string } {
  const el = refs.require(args.ref);
  const button = BUTTON_INDEX[args.button];
  hoverSequence(el, args.modifiers);
  for (let i = 1; i <= args.clickCount; i++) {
    fire(el, 'pointerdown', mouseInit(el, button, i, true, args.modifiers));
    if (fire(el, 'mousedown', mouseInit(el, button, i, true, args.modifiers))) {
      (el.closest(FOCUSABLE) as HTMLElement | null)?.focus({ preventScroll: true });
    }
    fire(el, 'pointerup', mouseInit(el, button, i, false, args.modifiers));
    fire(el, 'mouseup', mouseInit(el, button, i, false, args.modifiers));
    const init = mouseInit(el, button, i, false, args.modifiers);
    if (button === 2) fire(el, 'contextmenu', init);
    else if (button === 0) fire(el, 'click', init);
    else fire(el, 'auxclick', init);
    if (i === 2 && button === 0) fire(el, 'dblclick', mouseInit(el, button, 2, false, args.modifiers));
  }
  return { tag: el.tagName.toLowerCase() };
}

export function syntheticHover(refs: RefStore, ref: string): null {
  hoverSequence(refs.require(ref), 0);
  return null;
}

export function syntheticDragMouse(refs: RefStore, from: string, to: string): null {
  const source = refs.require(from);
  const target = refs.require(to);
  hoverSequence(source, 0);
  fire(source, 'pointerdown', mouseInit(source, 0, 1, true, 0));
  fire(source, 'mousedown', mouseInit(source, 0, 1, true, 0));
  for (const el of [source, target, target]) {
    fire(el, 'pointermove', mouseInit(el, 0, 0, true, 0));
    fire(el, 'mousemove', mouseInit(el, 0, 0, true, 0));
  }
  fire(target, 'pointerup', mouseInit(target, 0, 1, false, 0));
  fire(target, 'mouseup', mouseInit(target, 0, 1, false, 0));
  return null;
}

/** HTML5 drag and drop with one shared DataTransfer (what native DnD would deliver). */
export function syntheticDragHtml5(refs: RefStore, from: string, to: string): null {
  const source = refs.require(from);
  const target = refs.require(to);
  const data = new DataTransfer();
  const dragEvent = (el: Element, type: string) => {
    const r = el.getBoundingClientRect();
    return el.dispatchEvent(
      new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        dataTransfer: data,
        clientX: r.left + r.width / 2,
        clientY: r.top + r.height / 2,
      }),
    );
  };
  if (!dragEvent(source, 'dragstart')) return null;
  dragEvent(source, 'drag');
  dragEvent(target, 'dragenter');
  const accepted = !dragEvent(target, 'dragover');
  if (accepted) dragEvent(target, 'drop');
  else dragEvent(target, 'dragleave');
  dragEvent(source, 'dragend');
  return null;
}

// ---------------------------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------------------------

/** Native value setter: bypasses framework instance overrides so React/Vue notice the change. */
function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  for (let proto = Object.getPrototypeOf(el); proto; proto = Object.getPrototypeOf(proto)) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor?.set) {
      descriptor.set.call(el, value);
      return;
    }
  }
  el.value = value;
}

const fireInput = (el: Element, data: string | null) =>
  el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data }));
const fireChange = (el: Element) => el.dispatchEvent(new Event('change', { bubbles: true }));

export function focus(refs: RefStore, ref: string): null {
  const el = refs.require(ref) as HTMLElement;
  el.focus({ preventScroll: true });
  return null;
}

/**
 * The deepest focused element (through open shadow roots and same-origin frames); null when nothing but
 * the document body has focus. With `ref`, `isTarget` tells whether focus is on (or inside) that element.
 */
export function focused(refs: RefStore, ref?: string): FocusedInfo | null {
  const el = deepActiveElement();
  if (!el || el === el.ownerDocument.body || el === el.ownerDocument.documentElement) return null;
  const info: FocusedInfo = {
    tag: el.tagName.toLowerCase(),
    editable: isEditable(el),
    element: describe(el),
  };
  if (ref !== undefined) {
    const target = refs.get(ref);
    info.isTarget = target !== undefined && (target === el || composedContains(target, el));
  }
  return info;
}

export function selectAll(refs: RefStore, ref: string): boolean {
  const el = refs.require(ref) as HTMLElement;
  el.focus({ preventScroll: true });
  if (el.tagName === 'TEXTAREA' || isTextInput(el)) {
    (el as HTMLInputElement).select();
    return true;
  }
  if (el.isContentEditable) {
    el.ownerDocument.getSelection()?.selectAllChildren(el);
    return true;
  }
  return false;
}

export function fieldValue(refs: RefStore, ref: string): string | null {
  const el = refs.require(ref);
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.tagName === 'SELECT')
    return (el as HTMLInputElement).value;
  return null;
}

function selectOptions(select: HTMLSelectElement, values: readonly string[]): string[] {
  const options = Array.from(select.options);
  const chosen = values.map((wanted) => {
    const option =
      options.find((o) => o.value === wanted) ??
      options.find((o) => normalizeSpace(o.label || o.text) === normalizeSpace(wanted)) ??
      options.find(
        (o) => normalizeSpace(o.label || o.text).toLowerCase() === normalizeSpace(wanted).toLowerCase(),
      );
    if (!option) {
      const available = options.map((o) => JSON.stringify(normalizeSpace(o.label || o.text))).join(', ');
      throw new AgentError(
        'E_INVALID_PARAMS',
        `Option ${JSON.stringify(wanted)} not found. Available: ${available}.`,
      );
    }
    if (option.disabled) throw notInteractable(`Option ${JSON.stringify(wanted)} is disabled.`);
    return option;
  });
  if (!select.multiple && chosen.length > 1)
    throw new AgentError('E_INVALID_PARAMS', 'This <select> accepts a single value.');
  if (select.multiple) for (const o of options) o.selected = chosen.includes(o);
  else setNativeValue(select, (chosen[0] as HTMLOptionElement).value);
  fireInput(select, null);
  fireChange(select);
  return chosen.map((o) => o.value);
}

export function selectValues(refs: RefStore, ref: string, values: readonly string[]): { selected: string[] } {
  const el = refs.require(ref);
  if (el.tagName !== 'SELECT')
    throw notInteractable(
      `${describe(el)} is not a <select>.`,
      'For custom dropdowns, click the option with `tabctl click`.',
    );
  if (!isEnabled(el)) throw notInteractable(`${describe(el)} is disabled.`);
  return { selected: selectOptions(el as HTMLSelectElement, values) };
}

export function fill(refs: RefStore, ref: string, value: string): null {
  const el = refs.require(ref) as HTMLElement;
  if (!isEnabled(el)) throw notInteractable(`${describe(el)} is disabled.`);
  if (el.tagName === 'SELECT') {
    selectOptions(el as HTMLSelectElement, [value]);
    return null;
  }
  if (isToggle(el))
    throw notInteractable(`${describe(el)} is a checkbox/radio.`, 'Use `tabctl check` / `tabctl uncheck`.');
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
    const input = el as HTMLInputElement;
    if (input.readOnly) throw notInteractable(`${describe(el)} is read-only.`);
    if (['button', 'submit', 'reset', 'image', 'file', 'hidden'].includes(input.type))
      throw notInteractable(
        `Cannot fill an <input type=${input.type}>.`,
        input.type === 'file' ? 'Use `tabctl upload`.' : undefined,
      );
    input.focus({ preventScroll: true });
    setNativeValue(input, value);
    fireInput(input, value);
    fireChange(input);
    return null;
  }
  if (el.isContentEditable) {
    el.focus({ preventScroll: true });
    const doc = el.ownerDocument;
    doc.getSelection()?.selectAllChildren(el);
    const done = value ? doc.execCommand('insertText', false, value) : doc.execCommand('delete');
    if (!done) {
      el.textContent = value;
      fireInput(el, value);
    }
    return null;
  }
  throw notInteractable(
    `${describe(el)} is not an <input>, <textarea>, <select> or contenteditable element.`,
  );
}

export function checkState(refs: RefStore, ref: string): { checked: boolean | null } {
  const state = checkedState(refs.require(ref));
  if (state === undefined)
    throw notInteractable(`${describe(refs.require(ref))} is not a checkbox, radio or switch.`);
  return { checked: state };
}

export function scrollIntoView(refs: RefStore, ref: string): null {
  refs.require(ref).scrollIntoView(scrollOptions);
  return null;
}

type Axis = 'x' | 'y';

/** Room left to scroll along an axis (content larger than the box). */
const scrollRoom = (el: Element, axis: Axis): number =>
  axis === 'y' ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;

/** An element the user can scroll: overflow auto/scroll/overlay with content larger than its box. */
function isScrollContainer(el: Element, axis: Axis): boolean {
  if (scrollRoom(el, axis) <= 1) return false;
  const style = getComputedStyle(el);
  return /^(auto|scroll|overlay)$/.test(axis === 'y' ? style.overflowY : style.overflowX);
}

/** The top document can scroll along the axis (its content is larger than the viewport). */
function pageScrolls(axis: Axis): boolean {
  const root = document.scrollingElement ?? document.documentElement;
  return axis === 'y' ? root.scrollHeight > innerHeight + 1 : root.scrollWidth > innerWidth + 1;
}

/**
 * App shells (`body {overflow: hidden}` around an `overflow: auto` pane) scroll an inner container: the
 * nearest scroll container around the viewport center (through open shadow roots), else the scroll
 * container with the largest visible area.
 */
function innerScroller(axis: Axis): Element | null {
  const x = innerWidth / 2;
  const y = innerHeight / 2;
  let hit = document.elementFromPoint(x, y);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  for (let n: Element | null = hit; n; n = composedParent(n)) {
    if (n === document.documentElement || n === document.body) break;
    if (isScrollContainer(n, axis)) return n;
  }
  let best: Element | null = null;
  let bestArea = 0;
  for (const el of document.querySelectorAll('body *')) {
    if (!isScrollContainer(el, axis)) continue;
    const r = el.getBoundingClientRect();
    const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
    const h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
    const area = w > 0 && h > 0 ? w * h : 0;
    if (area > bestArea) {
      best = el;
      bestArea = area;
    }
  }
  return best;
}

/**
 * `input.scroll`: scrolls the located element, else the page, else (when the page cannot scroll along
 * the axis) the app's inner scroll container. Reports what was scrolled and whether anything moved;
 * `atBottom` is only true for a target that can scroll.
 */
export function scroll(refs: RefStore, args: ScrollArgs): ScrollResult {
  const axis: Axis = args.to !== undefined || args.y !== 0 || args.x === 0 ? 'y' : 'x';
  const page = document.scrollingElement ?? document.documentElement;
  let el = args.locator ? locateOne(args.locator, refs).el : undefined;
  if (!el && !pageScrolls(axis)) el = innerScroller(axis) ?? undefined;
  const scroller = el ?? page;
  const before = { x: scroller.scrollLeft, y: scroller.scrollTop };
  if (args.to === 'top') scroller.scrollTo({ top: 0, behavior: 'instant' });
  else if (args.to === 'bottom') scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'instant' });
  else scroller.scrollBy({ left: args.x, top: args.y, behavior: 'instant' });
  const scrollable = el ? scrollRoom(el, axis) > 1 : pageScrolls(axis);
  const height = el ? el.clientHeight : innerHeight;
  return {
    scroll: { x: Math.round(scroller.scrollLeft), y: Math.round(scroller.scrollTop) },
    atBottom: scrollable && Math.ceil(scroller.scrollTop + height) >= scroller.scrollHeight - 1,
    moved: scroller.scrollLeft !== before.x || scroller.scrollTop !== before.y,
    scrollable,
    target: el ? describe(el) : 'page',
  };
}

export function type(steps: readonly KeyStep[]): null {
  for (const step of steps) {
    const outcome = pageKeyboard(step);
    if (!outcome.ok) throw new AgentError('E_SCRIPT_ERROR', outcome.error);
  }
  return null;
}

export function mark(refs: RefStore, ref: string, attr: string, nonce: string): null {
  refs.require(ref).setAttribute(attr, nonce);
  return null;
}

export function unmark(refs: RefStore, ref: string, attr: string): null {
  refs.get(ref)?.removeAttribute(attr);
  return null;
}

const fileBytes = (base64: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

/**
 * Puts files on an `<input type=file>` the way the file picker does: `input.files` replaced through a
 * DataTransfer, then `input` and `change` events (frameworks listen to either). Used when the debugger
 * (`DOM.setFileInputFiles`) is unavailable.
 */
export function setFiles(refs: RefStore, ref: string, files: readonly PageFile[]): { files: number } {
  const el = refs.require(ref);
  if (el.tagName !== 'INPUT' || (el as HTMLInputElement).type !== 'file')
    throw notInteractable(`${describe(el)} is not an <input type=file>.`);
  const input = el as HTMLInputElement;
  if (input.disabled) throw notInteractable(`${describe(el)} is disabled.`);
  if (files.length > 1 && !input.multiple)
    throw notInteractable(`${describe(el)} takes one file (no \`multiple\` attribute), not ${files.length}.`);
  const transfer = new DataTransfer();
  for (const file of files) {
    transfer.items.add(
      new File([fileBytes(file.data)], file.name, { type: file.type, lastModified: file.lastModified }),
    );
  }
  input.files = transfer.files;
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return { files: input.files?.length ?? 0 };
}
