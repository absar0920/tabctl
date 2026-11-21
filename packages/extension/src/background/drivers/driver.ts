/**
 * Execution drivers (SPEC §5). A driver performs the browser-engine-level primitives whose best
 * implementation differs between the DevTools protocol (trusted input, CSP-proof evaluation, full-page
 * capture) and the portable `scripting` API (synthetic DOM events, `captureVisibleTab`). Element
 * lookup, waiting and DOM reading are driver independent and live in page helpers used by handlers.
 */
export type DriverKind = 'cdp' | 'scripting';

export type JsWorld = 'main' | 'isolated';

export interface EvaluateOptions {
  /** A JavaScript expression; `args` is in scope when given. */
  expression: string;
  world: JsWorld;
  awaitPromise: boolean;
  args?: readonly unknown[];
}

export type MouseButton = 'left' | 'right' | 'middle';

/** What a mouse action did beyond its events. */
export interface MouseResult {
  /**
   * The page navigated away while the click was being sent (the debugger lost the old document), so
   * its last events got no answer. The click itself happened.
   */
  navigated: boolean;
}

export interface MouseInput {
  action: 'move' | 'down' | 'up' | 'click' | 'wheel';
  /** CSS pixels relative to the viewport. */
  x: number;
  y: number;
  button?: MouseButton;
  clickCount?: number;
  /** CDP modifier bit mask (see MODIFIER_BITS). */
  modifiers?: number;
  deltaX?: number;
  deltaY?: number;
}

export type ImageFormat = 'png' | 'jpeg' | 'webp';

export interface ScreenshotOptions {
  format: ImageFormat;
  /** 0-100, jpeg/webp only. */
  quality?: number;
  /** Region in CSS pixels relative to the document (CDP) or viewport (scripting). */
  clip?: { x: number; y: number; width: number; height: number };
  fullPage?: boolean;
  /** Output scale factor (default 1). */
  scale?: number;
}

export interface Screenshot {
  /** Base64 image data (no data: prefix). */
  data: string;
  format: ImageFormat;
}

export interface EvalResult {
  /** JSON-safe value (see `toJsonSafe`): DOM nodes described, cycles marked, `undefined` → null. */
  value: unknown;
  /** Kind of the original value (`typeof`, plus null, array, node, date, error, ...). */
  type: string;
}

export interface Driver {
  readonly kind: DriverKind;
  /** Evaluates an expression; exceptions become E_SCRIPT_ERROR (message, stack in `data`). */
  evaluate(tabId: number, options: EvaluateOptions): Promise<EvalResult>;
  mouse(tabId: number, input: MouseInput): Promise<MouseResult>;
  /** Presses a key chord such as `Enter`, `Control+A` or `Shift+Tab` (down + up). */
  press(tabId: number, chord: string): Promise<void>;
  /** Inserts text at the focused element as if typed (no per-key events with CDP). */
  insertText(tabId: number, text: string): Promise<void>;
  /** Types text key by key into the focused element (keydown/keypress/input/keyup per character). */
  type(tabId: number, text: string, delayMs: number): Promise<void>;
  screenshot(tabId: number, options: ScreenshotOptions): Promise<Screenshot>;
}
