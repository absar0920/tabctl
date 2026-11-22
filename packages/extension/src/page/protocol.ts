import type { Locator } from '@tabctl/protocol';
import type { SyntheticKey } from '../background/drivers/page-input.js';

/**
 * Contract between the background service worker and the *page agent*: a bundle (`page-agent.js`)
 * injected once per document into the extension's isolated world. The agent keeps element refs
 * (WeakRef map) and implements every DOM-level operation; the background calls it with
 * `scripting.executeScript` (see `background/page/agent.ts`). Only type imports are allowed here so the
 * agent bundle stays small.
 */

/** Global property (isolated world) holding the installed agent. */
export const AGENT_KEY = '__tabctlPageAgent';
/** Bumped whenever the agent API changes; a stale agent in a long-lived document is replaced. */
/** A file to put on a file input: what the daemon read (`UploadFile`), contents in base64. */
export interface PageFile {
  name: string;
  type: string;
  lastModified: number;
  data: string;
}

export const AGENT_VERSION = '4'; // 2: document-tagged refs (e12k3f); 3: focused op, scroll targets; 4: setFiles
/** Path of the agent bundle inside the extension. */
export const AGENT_FILE = 'page-agent.js';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface AgentErrorShape {
  code: string;
  message: string;
  hint?: string;
  data?: unknown;
}

export type AgentResponse<T = unknown> = { ok: true; value: T } | { ok: false; error: AgentErrorShape };

/** Returned by the call shim when no (or an outdated) agent is installed in the document. */
export const AGENT_MISSING = '__tabctl_agent_missing__';

// ---------------------------------------------------------------------------------------------
// page.map
// ---------------------------------------------------------------------------------------------

export interface MapArgs {
  all: boolean;
  within?: Locator;
  viewportOnly: boolean;
  max: number;
  format: 'text' | 'json';
}

export type AttrValue = string | number | boolean;

export interface MapElement {
  ref: string;
  role: string;
  name: string;
  tag: string;
  rect: Rect;
  value?: string;
  attrs: Record<string, AttrValue>;
  states: string[];
}

export interface MapResult {
  url: string;
  title: string;
  viewport: { width: number; height: number };
  scroll: { x: number; y: number; height: number };
  count: number;
  truncated: boolean;
  /** Changes with every new document: refs from another generation are gone. */
  generation: string;
  text?: string;
  elements?: MapElement[];
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

/** Chunked reads: `offset` where the chunk starts, `nextOffset` where the next one does (if any). */
interface Chunk {
  length: number;
  offset: number;
  nextOffset?: number;
  truncated: boolean;
}

export interface TextResult extends Chunk {
  text: string;
}

export interface HtmlResult extends Chunk {
  html: string;
}

export interface MarkdownResult extends Chunk {
  markdown: string;
  title: string;
}

export interface LinkInfo {
  ref: string;
  text: string;
  href: string;
  visible: boolean;
}

export interface FormField {
  ref: string;
  tag: string;
  type: string;
  name: string;
  label: string;
  value: string;
  required: boolean;
  disabled: boolean;
  checked?: boolean;
  options?: { value: string; label: string; selected: boolean }[];
}

export interface FormInfo {
  ref?: string;
  name?: string;
  action?: string;
  method?: string;
  fields: FormField[];
}

export interface FindMatch {
  ref: string;
  role: string;
  name: string;
  text: string;
  tag: string;
  visible: boolean;
}

export interface QueryItem {
  text: string;
  attrs: Record<string, string | null>;
}

export interface PageInfo {
  url: string;
  title: string;
  readyState: string;
  viewport: { width: number; height: number; deviceScaleFactor: number };
  scroll: { x: number; y: number };
  document: { width: number; height: number };
  frames: { url: string; name: string }[];
}

export interface ElementInfo {
  ref: string;
  tag: string;
  role: string;
  name: string;
  text: string;
  value?: string;
  rect: Rect;
  visible: boolean;
  enabled: boolean;
  checked?: boolean;
  attrs: Record<string, string>;
  count: number;
}

// ---------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------

export interface ProbeArgs {
  locator: Locator;
  /** Scroll the element into view when it is not fully inside the viewport. */
  scroll: boolean;
  /** Hit-test the click point (reports the covering element). */
  hitTest: boolean;
  /** For hidden checkboxes/radios, probe their visible <label> instead. */
  retargetLabel?: boolean;
}

export interface ProbeResult {
  /** Ref of the element to act on (the label when retargeted). */
  ref: string;
  /** Ref of the element the locator matched. */
  targetRef: string;
  count: number;
  tag: string;
  visible: boolean;
  enabled: boolean;
  editable: boolean;
  /** Has an explicit `draggable="true"` (HTML5 drag and drop source). */
  draggable: boolean;
  /** Viewport rect (top-level CSS px, iframe offsets included). */
  rect: Rect;
  /** Click point: center of the visible part of the element. */
  point: Point;
  /** Description of the element that receives the click instead, if any. */
  covered?: string;
  /** Top-level scroll offsets (to convert viewport → document coordinates). */
  scroll: Point;
  /** Set when the probe was retargeted to a label (ref is then the label's). */
  retargeted?: boolean;
}

/** The focused element as reported by the `focused` op. */
export interface FocusedInfo {
  tag: string;
  /** Accepts typed text (text input, textarea, select, contenteditable; not read-only). */
  editable: boolean;
  /** Short description, e.g. `input#q.search`. */
  element: string;
  /** Set when a ref was given: focus is on that element or inside it. */
  isTarget?: boolean;
}

export type Modifiers = number;

export interface ClickArgs {
  ref: string;
  button: 'left' | 'right' | 'middle';
  clickCount: number;
  modifiers: Modifiers;
}

export type WaitState = 'attached' | 'visible' | 'hidden' | 'detached';

export interface ScrollArgs {
  x: number;
  y: number;
  to?: 'top' | 'bottom';
  locator?: Locator;
}

export interface ScrollResult {
  /** Scroll offsets of the target after scrolling. */
  scroll: Point;
  /** The target can scroll and has reached its bottom. */
  atBottom: boolean;
  /** The scroll position changed. */
  moved: boolean;
  /** The target has content to scroll along the requested axis. */
  scrollable: boolean;
  /** `page`, or the scrolled element (located, or the app's inner scroll container), e.g. `div#list`. */
  target: string;
}

export type KeyStep = { key: SyntheticKey } | { text: string };

export type StorageAreaName = 'local' | 'session';

/**
 * Every operation of the agent: `op(args) → result`. The background calls them by name; the agent's
 * op table (`page/ops.ts`) must implement exactly this interface.
 */
export interface AgentOps {
  map(args: MapArgs): MapResult;
  text(args: { locator?: Locator; maxChars?: number; offset?: number }): TextResult;
  html(args: { locator?: Locator; outer: boolean; maxChars?: number; offset?: number }): HtmlResult;
  markdown(args: { locator?: Locator; maxChars?: number; offset?: number }): MarkdownResult;
  links(args: { filter?: string; limit: number }): { links: LinkInfo[]; count: number; truncated: boolean };
  forms(args: Record<string, never>): { forms: FormInfo[] };
  find(args: { text: string; regex: boolean; limit: number }): {
    matches: FindMatch[];
    count: number;
    truncated: boolean;
  };
  query(args: { selector: string; attrs?: string[]; limit: number }): {
    items: QueryItem[];
    count: number;
    truncated: boolean;
  };
  info(args: Record<string, never>): PageInfo;
  elementInfo(args: { locator: Locator }): ElementInfo;

  /** null when nothing matches (refs that vanished throw E_REF_NOT_FOUND instead). */
  probe(args: ProbeArgs): ProbeResult | null;
  waitState(args: { locator: Locator; state: WaitState }): { met: boolean; refMissing: boolean };
  hasText(args: { text: string }): boolean;

  click(args: ClickArgs): { tag: string };
  hover(args: { ref: string }): null;
  focus(args: { ref: string }): null;
  focused(args: { ref?: string }): FocusedInfo | null;
  /** Focuses and selects the content of a text field. Returns false for non-text controls. */
  selectAll(args: { ref: string }): boolean;
  value(args: { ref: string }): string | null;
  fill(args: { ref: string; value: string }): null;
  select(args: { ref: string; values: string[] }): { selected: string[] };
  checkState(args: { ref: string }): { checked: boolean | null };
  scrollIntoView(args: { ref: string }): null;
  scroll(args: ScrollArgs): ScrollResult;
  /** Synthetic typing on the focused element: one step per key (or raw text without a key). */
  type(args: { steps: KeyStep[] }): null;
  dragHtml5(args: { from: string; to: string }): null;
  dragMouse(args: { from: string; to: string }): null;
  /** Tags the element with a one-off attribute so main-world code (CDP) can find it. */
  mark(args: { ref: string; attr: string; nonce: string }): null;
  unmark(args: { ref: string; attr: string }): null;
  /** Sets files on an `<input type=file>` (no debugger: upload on Firefox), then fires input/change. */
  setFiles(args: { ref: string; files: PageFile[] }): { files: number };

  storageGet(args: { area: StorageAreaName; key?: string }): {
    origin: string;
    entries?: Record<string, string>;
    key?: string;
    value?: string | null;
  };
  storageSet(args: { area: StorageAreaName; key: string; value: string }): { origin: string; key: string };
  storageClear(args: { area: StorageAreaName; key?: string }): { origin: string; removed: number };
}

export type AgentOp = keyof AgentOps;
export type AgentArgs<K extends AgentOp> = Parameters<AgentOps[K]>[0];
export type AgentResult<K extends AgentOp> = Awaited<ReturnType<AgentOps[K]>>;
