import { TabctlError } from '@tabctl/protocol';
import { MAX_RESULT_BYTES, toJsonSafe } from '../../shared/json-safe.js';
import { isExtensionFrameBlock } from '../dispatch/errors.js';
import type { CdpSessions } from './cdp-sessions.js';
import type {
  Driver,
  EvalResult,
  EvaluateOptions,
  MouseInput,
  MouseResult,
  Screenshot,
  ScreenshotOptions,
} from './driver.js';
import { type KeyChord, type KeyDefinition, MODIFIER_BITS, parseChord, typingSteps } from './keys.js';

export interface RemoteObject {
  type: string;
  subtype?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  objectId?: string;
}

export interface ExceptionDetails {
  text: string;
  exception?: RemoteObject;
  lineNumber?: number;
  columnNumber?: number;
  url?: string;
}

interface EvaluateResult {
  result: RemoteObject;
  exceptionDetails?: ExceptionDetails;
}

/** Converts a CDP exception into E_SCRIPT_ERROR: first line as message, full stack in `data`. */
export function scriptError(details: ExceptionDetails): TabctlError {
  const raw = details.exception?.description ?? details.exception?.value ?? details.text;
  const full = String(raw);
  const message = full.split('\n    at ')[0]?.trim() || 'Script error';
  return new TabctlError('E_SCRIPT_ERROR', message, {
    data: { stack: full, line: details.lineNumber, column: details.columnNumber },
  });
}

/** Function declaration run on a result object (`this`) to turn it into JSON text in the page. */
const SERIALIZE_DECLARATION = `function (max) { return (${toJsonSafe.toString()})(this, max); }`;
const OBJECT_GROUP = 'tabctl-eval';

/** Smallest possible screencast: only used to make hidden tabs render frames (frames are not acked). */
const SCREENCAST_KEEPALIVE = { format: 'jpeg', quality: 1, maxWidth: 8, maxHeight: 8, everyNthFrame: 1 };

const UNSERIALIZABLE: Readonly<Record<string, number>> = {
  NaN: Number.NaN,
  Infinity: Number.POSITIVE_INFINITY,
  '-Infinity': Number.NEGATIVE_INFINITY,
  '-0': -0,
};

/** Wraps an expression so `args` is in scope: `((args) => (expr))([...])`. */
export const withArgs = (expression: string, args: readonly unknown[] | undefined): string =>
  args === undefined ? expression : `((args) => (${expression}\n))(${JSON.stringify(args)})`;

/** Converts a by-value CDP result to plain JSON (undefined → null, NaN/Infinity kept as numbers). */
export function remoteValue(object: RemoteObject): unknown {
  if (object.unserializableValue !== undefined) {
    const special = UNSERIALIZABLE[object.unserializableValue];
    if (special !== undefined) return special;
    if (object.unserializableValue.endsWith('n')) return object.unserializableValue; // BigInt
    return null;
  }
  if (object.type === 'undefined') return null;
  return object.value ?? null;
}

/** JSON-safe value of a primitive remote object (non-finite numbers as strings, like `toJsonSafe`). */
export function primitiveResult(object: RemoteObject): EvalResult {
  const value = remoteValue(object);
  const type = object.subtype === 'null' ? 'null' : object.type;
  if (typeof value === 'number' && !Number.isFinite(value)) return { value: String(value), type };
  if (Object.is(value, -0)) return { value: 0, type };
  return { value, type };
}

const BUTTONS = { left: 'left', right: 'right', middle: 'middle' } as const;
const BUTTON_MASK = { left: 1, right: 2, middle: 4 } as const;

/**
 * Chromium DevTools-protocol driver: trusted input events, evaluation that ignores the page CSP (in the
 * main world or a private isolated world), and `Page.captureScreenshot` (full page, clip, background tabs).
 */
export class CdpDriver implements Driver {
  readonly kind = 'cdp' as const;

  /**
   * @param fallback Driver for a tab whose page refuses the debugger (a frame of another extension in it,
   * see {@link CdpSessions.isBlocked}): the primitive runs there instead of failing.
   */
  constructor(
    private readonly sessions: CdpSessions,
    private readonly fallback?: Driver,
  ) {}

  evaluate(tabId: number, options: EvaluateOptions): Promise<EvalResult> {
    return this.#orFallback(
      tabId,
      () => this.#evaluate(tabId, options),
      (d) => d.evaluate(tabId, options),
    );
  }

  mouse(tabId: number, input: MouseInput): Promise<MouseResult> {
    return this.#orFallback(
      tabId,
      () => this.#mouse(tabId, input),
      (d) => d.mouse(tabId, input),
    );
  }

  press(tabId: number, chord: string): Promise<void> {
    return this.#orFallback(
      tabId,
      () => this.#press(tabId, chord),
      (d) => d.press(tabId, chord),
    );
  }

  insertText(tabId: number, text: string): Promise<void> {
    return this.#orFallback(
      tabId,
      () => this.#insertText(tabId, text),
      (d) => d.insertText(tabId, text),
    );
  }

  async type(tabId: number, text: string, delayMs: number): Promise<void> {
    // Only before the first key: falling back half way would type the start twice.
    if (this.fallback && this.sessions.isBlocked(tabId)) return this.fallback.type(tabId, text, delayMs);
    let first = true;
    for (const step of typingSteps(text)) {
      if (!first && delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      try {
        if ('text' in step) await this.#insertText(tabId, step.text);
        else await this.#typeKey(tabId, step.key);
      } catch (error) {
        if (first && this.fallback && isExtensionFrameBlock(error))
          return this.fallback.type(tabId, text, delayMs);
        throw error;
      }
      first = false;
    }
  }

  screenshot(tabId: number, options: ScreenshotOptions): Promise<Screenshot> {
    // Page scripts cannot capture beyond the viewport: a full-page or clipped capture keeps its error.
    if (options.fullPage || options.clip) return this.#screenshot(tabId, options);
    return this.#orFallback(
      tabId,
      () => this.#screenshot(tabId, options),
      (d) => d.screenshot(tabId, options),
    );
  }

  /** Runs over CDP, or with the fallback driver when the tab's page refuses the debugger. */
  async #orFallback<T>(
    tabId: number,
    run: () => Promise<T>,
    fallback: (driver: Driver) => Promise<T>,
  ): Promise<T> {
    if (this.fallback && this.sessions.isBlocked(tabId)) return fallback(this.fallback);
    try {
      return await run();
    } catch (error) {
      // The refused command never reached the page, so running it another way does it once.
      if (this.fallback && isExtensionFrameBlock(error)) return fallback(this.fallback);
      throw error;
    }
  }

  async #evaluate(tabId: number, options: EvaluateOptions): Promise<EvalResult> {
    const params: Record<string, unknown> = {
      expression: withArgs(options.expression, options.args),
      awaitPromise: options.awaitPromise,
      returnByValue: false,
      objectGroup: OBJECT_GROUP,
      userGesture: true,
    };
    if (options.world === 'isolated') params.contextId = await this.#isolatedContext(tabId);
    const response = await this.sessions.send<EvaluateResult>(tabId, 'Runtime.evaluate', params);
    if (response.exceptionDetails) throw scriptError(response.exceptionDetails);
    const { result } = response;
    if (result.objectId === undefined) return primitiveResult(result);
    try {
      const serialized = await this.sessions.send<EvaluateResult>(tabId, 'Runtime.callFunctionOn', {
        objectId: result.objectId,
        functionDeclaration: SERIALIZE_DECLARATION,
        arguments: [{ value: MAX_RESULT_BYTES }],
        returnByValue: true,
      });
      if (serialized.exceptionDetails) throw scriptError(serialized.exceptionDetails);
      const { json, type } = serialized.result.value as { json: string; type: string };
      return { value: JSON.parse(json), type };
    } finally {
      void this.sessions
        .sendIfAttached(tabId, 'Runtime.releaseObjectGroup', { objectGroup: OBJECT_GROUP })
        .catch(() => undefined);
    }
  }

  async #mouse(tabId: number, input: MouseInput): Promise<MouseResult> {
    const button = BUTTONS[input.button ?? 'left'];
    const base = { x: input.x, y: input.y, modifiers: input.modifiers ?? 0 };
    const send = (type: string, extra: Record<string, unknown> = {}) =>
      this.sessions.send(tabId, 'Input.dispatchMouseEvent', { type, ...base, ...extra });
    switch (input.action) {
      case 'move':
        await send('mouseMoved');
        break;
      case 'down':
        await send('mousePressed', {
          button,
          buttons: BUTTON_MASK[button],
          clickCount: input.clickCount ?? 1,
        });
        break;
      case 'up':
        await send('mouseReleased', { button, clickCount: input.clickCount ?? 1 });
        break;
      case 'wheel':
        await send('mouseWheel', { deltaX: input.deltaX ?? 0, deltaY: input.deltaY ?? 0 });
        break;
      case 'click': {
        const count = input.clickCount ?? 1;
        await send('mouseMoved');
        let pressed = false;
        try {
          for (let i = 1; i <= count; i++) {
            pressed = true;
            await send('mousePressed', { button, buttons: BUTTON_MASK[button], clickCount: i });
            await send('mouseReleased', { button, clickCount: i });
          }
        } catch (error) {
          // Once the press went out, a navigation that swaps the renderer drops the answer to the
          // command in flight: the click happened, the old document is gone.
          if (pressed && isNavigationDetach(error)) return { navigated: true };
          throw error;
        }
        break;
      }
    }
    return { navigated: false };
  }

  async #press(tabId: number, chord: string): Promise<void> {
    const parsed = parseChord(chord);
    let bits = 0;
    for (const modifier of parsed.modifiers) {
      bits |= MODIFIER_BITS[modifier];
      await this.#key(tabId, 'rawKeyDown', parseChord(modifier), bits);
    }
    await this.#key(tabId, parsed.key.text ? 'keyDown' : 'rawKeyDown', parsed, bits);
    await this.#key(tabId, 'keyUp', parsed, bits);
    for (const modifier of [...parsed.modifiers].reverse()) {
      bits &= ~MODIFIER_BITS[modifier];
      await this.#key(tabId, 'keyUp', parseChord(modifier), bits);
    }
  }

  async #insertText(tabId: number, text: string): Promise<void> {
    await this.sessions.send(tabId, 'Input.insertText', { text });
  }

  async #screenshot(tabId: number, options: ScreenshotOptions): Promise<Screenshot> {
    const params: Record<string, unknown> = { format: options.format, fromSurface: true };
    if (options.quality !== undefined && options.format !== 'png') params.quality = options.quality;
    const scale = options.scale ?? 1;
    if (options.clip) {
      params.clip = { ...options.clip, scale };
      params.captureBeyondViewport = true;
    } else if (options.fullPage) {
      const metrics = await this.sessions.send<{ cssContentSize?: { width: number; height: number } }>(
        tabId,
        'Page.getLayoutMetrics',
      );
      const size = metrics.cssContentSize;
      if (size) {
        params.clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.ceil(size.height), scale };
        params.captureBeyondViewport = true;
      }
    } else if (scale !== 1) {
      const metrics = await this.sessions.send<{
        cssVisualViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number };
      }>(tabId, 'Page.getLayoutMetrics');
      const vp = metrics.cssVisualViewport;
      params.clip = { x: vp.pageX, y: vp.pageY, width: vp.clientWidth, height: vp.clientHeight, scale };
    }
    // Background tabs are hidden and produce no compositor frames, so a capture can wait forever
    // for one. A tiny screencast keeps the tab rendering for the duration of the capture.
    await this.sessions.send(tabId, 'Page.startScreencast', SCREENCAST_KEEPALIVE);
    try {
      const { data } = await this.sessions.send<{ data: string }>(tabId, 'Page.captureScreenshot', params);
      return { data, format: options.format };
    } finally {
      await this.sessions.send(tabId, 'Page.stopScreencast').catch(() => undefined);
    }
  }

  #key(tabId: number, type: string, chord: KeyChord, modifiers: number): Promise<unknown> {
    const { key } = chord;
    const params: Record<string, unknown> = {
      type,
      modifiers,
      key: key.key,
      code: key.code,
      windowsVirtualKeyCode: key.keyCode,
      nativeVirtualKeyCode: key.keyCode,
    };
    if (key.location !== undefined) params.location = key.location;
    if (type === 'keyDown' && key.text) {
      params.text = key.text;
      params.unmodifiedText = key.text;
    }
    return this.sessions.send(tabId, 'Input.dispatchKeyEvent', params);
  }

  async #typeKey(tabId: number, key: KeyDefinition): Promise<void> {
    const chord: KeyChord = { modifiers: [], modifierBits: 0, key };
    await this.#key(tabId, key.text ? 'keyDown' : 'rawKeyDown', chord, 0);
    await this.#key(tabId, 'keyUp', chord, 0);
  }

  /** A private JS world in the top frame (CSP-proof, invisible to page scripts). */
  async #isolatedContext(tabId: number): Promise<number> {
    const { frameTree } = await this.sessions.send<{ frameTree: { frame: { id: string } } }>(
      tabId,
      'Page.getFrameTree',
    );
    const { executionContextId } = await this.sessions.send<{ executionContextId: number }>(
      tabId,
      'Page.createIsolatedWorld',
      { frameId: frameTree.frame.id, worldName: 'tabctl' },
    );
    return executionContextId;
  }
}

/** CDP errors for a command whose document went away under it (navigation or renderer swap). */
function isNavigationDetach(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Detached while handling command|Inspected target navigated or closed|Target closed/i.test(message);
}
