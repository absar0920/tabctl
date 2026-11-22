import { TabctlError } from '@tabctl/protocol';
import { bytesToBase64 } from '../../shared/base64.js';
import { MAX_RESULT_BYTES, toJsonSafe } from '../../shared/json-safe.js';
import type { BrowserApi } from '../browser/api.js';
import type { PageAgent } from '../page/agent.js';
import type { TabAccess } from '../tabs/access.js';
import type {
  Driver,
  EvalResult,
  EvaluateOptions,
  MouseInput,
  MouseResult,
  Screenshot,
  ScreenshotOptions,
} from './driver.js';
import { parseChord, typingSteps } from './keys.js';
import { type PageOutcome, pageEvaluate, pageKeyboard, pageMouse } from './page-input.js';
import type { PageScripts } from './scripts.js';

const BUTTON_INDEX = { left: 0, middle: 1, right: 2 } as const;

/** Time for the compositor to paint a tab that was just activated before capturing it. */
const ACTIVATE_PAINT_MS = 120;

function unwrap<T>(outcome: PageOutcome<T> | undefined, hint?: string): T {
  if (!outcome) throw new TabctlError('E_NAVIGATION', 'The page went away while the script was running.');
  if (!outcome.ok) {
    throw new TabctlError('E_SCRIPT_ERROR', outcome.error, {
      hint,
      ...(outcome.stack ? { data: { stack: outcome.stack } } : {}),
    });
  }
  return outcome.value;
}

const SERIALIZER_SOURCE = toJsonSafe.toString();

const EVAL_HINT =
  'If the page forbids eval (Content-Security-Policy): a plain property path still works (e.g. `ytInitialData.contents`, `document.title`), or read the page with `tabctl text` / `tabctl html`, or use a Chromium browser with the debugger enabled.';

/**
 * Portable driver built on `scripting.executeScript` (works on Firefox and when the debugger is
 * disabled): synthetic DOM events and `captureVisibleTab` screenshots (the tab is activated first).
 */
export class ScriptingDriver implements Driver {
  readonly kind = 'scripting' as const;

  constructor(
    private readonly api: BrowserApi,
    private readonly scripts: PageScripts,
    private readonly agent: PageAgent,
    private readonly access: TabAccess,
  ) {}

  async evaluate(tabId: number, options: EvaluateOptions): Promise<EvalResult> {
    const outcome = await this.scripts.run(
      tabId,
      pageEvaluate,
      [
        options.expression,
        [...(options.args ?? [])],
        options.awaitPromise,
        SERIALIZER_SOURCE,
        MAX_RESULT_BYTES,
      ],
      { world: options.world === 'main' ? 'MAIN' : 'ISOLATED' },
    );
    const result = outcome as PageOutcome<{ json: string; type: string }> | undefined;
    if (result && !result.ok && result.evalBlocked && options.world !== 'main') {
      // Firefox applies the extension's MV3 CSP (no eval) to content scripts: strings can only be
      // evaluated in the page's own world there.
      throw new TabctlError(
        'E_UNSUPPORTED',
        "This browser does not allow evaluating code in the extension's isolated world.",
        { hint: 'Use --world main (the page itself), or a Chromium browser with the debugger enabled.' },
      );
    }
    const { json, type } = unwrap(result, EVAL_HINT);
    return { value: JSON.parse(json), type };
  }

  async mouse(tabId: number, input: MouseInput): Promise<MouseResult> {
    const outcome = await this.scripts.run(tabId, pageMouse, [
      {
        action: input.action,
        x: input.x,
        y: input.y,
        button: BUTTON_INDEX[input.button ?? 'left'],
        clickCount: input.clickCount ?? 1,
        modifiers: input.modifiers ?? 0,
        deltaX: input.deltaX ?? 0,
        deltaY: input.deltaY ?? 0,
      },
    ]);
    unwrap(outcome);
    return { navigated: false };
  }

  async press(tabId: number, chord: string): Promise<void> {
    const { key, modifierBits } = parseChord(chord);
    const outcome = await this.scripts.run(tabId, pageKeyboard, [
      { key: { ...key, modifiers: modifierBits } },
    ]);
    unwrap(outcome);
  }

  async insertText(tabId: number, text: string): Promise<void> {
    unwrap(await this.scripts.run(tabId, pageKeyboard, [{ text }]));
  }

  async type(tabId: number, text: string, delayMs: number): Promise<void> {
    const steps = typingSteps(text).map((step) =>
      'text' in step ? step : { key: { ...step.key, modifiers: 0 } },
    );
    if (delayMs <= 0) {
      await this.agent.call(tabId, 'type', { steps });
      return;
    }
    // Delays run here: page timers are throttled to 1 s in background tabs.
    for (let i = 0; i < steps.length; i++) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      await this.agent.call(tabId, 'type', { steps: [steps[i] as (typeof steps)[number]] });
    }
  }

  async screenshot(tabId: number, options: ScreenshotOptions): Promise<Screenshot> {
    if (options.fullPage) {
      throw new TabctlError('E_UNSUPPORTED', 'Full-page screenshots need the debugger (CDP).', {
        hint: 'Use a Chromium browser with the debugger option set to auto/always, or capture the viewport.',
      });
    }
    const tab = await this.api.tabs.get(tabId);
    if (!tab.active) {
      await this.api.tabs.update(tabId, { active: true });
      await new Promise((resolve) => setTimeout(resolve, ACTIVATE_PAINT_MS));
    }
    // captureVisibleTab captures whatever tab its window shows *now*, not `tabId`: the user may have
    // switched tabs, or the tab may have moved, closed or left agent control. Check before and after.
    const windowId = await this.#showing(tabId);
    const captureFormat = options.format === 'jpeg' ? 'jpeg' : 'png';
    const dataUrl = await this.api.tabs.captureVisibleTab(windowId, {
      format: captureFormat,
      ...(options.quality !== undefined ? { quality: options.quality } : {}),
    });
    await this.#showing(tabId, windowId);
    const needsProcessing =
      options.clip !== undefined || (options.scale ?? 1) !== 1 || options.format === 'webp';
    if (!needsProcessing) return { data: dataUrl.slice(dataUrl.indexOf(',') + 1), format: options.format };
    const dpr = await this.scripts.run(tabId, () => window.devicePixelRatio, []);
    return { data: await transformImage(dataUrl, options, dpr || 1), format: options.format };
  }

  /**
   * The window in which the agent tab is the visible (active) tab right now. Throws E_TAB_NOT_CONTROLLED
   * when it left agent control, E_TAB_NOT_FOUND when it closed, and a retryable E_TIMEOUT when another
   * tab is in front (or it moved to another window than `windowId`): the image would show that tab.
   */
  async #showing(tabId: number, windowId?: number): Promise<number> {
    this.access.assertControlled(tabId);
    const tab = await this.api.tabs.get(tabId).catch(() => undefined);
    if (!tab) throw new TabctlError('E_TAB_NOT_FOUND', `Tab ${tabId} closed during the screenshot.`);
    const [front] = await this.api.tabs.query({ active: true, windowId: tab.windowId });
    this.access.assertControlled(tabId);
    if (!tab.active || front?.id !== tabId || (windowId !== undefined && tab.windowId !== windowId)) {
      throw new TabctlError(
        'E_TIMEOUT',
        `Tab ${tabId} lost focus during the screenshot; nothing was captured.`,
        {
          hint: 'Another tab was brought to the front of its window (without the debugger, screenshots capture the visible tab). Retry.',
        },
      );
    }
    return tab.windowId;
  }
}

/** Crops (CSS px clip × devicePixelRatio), scales and re-encodes a captured image with OffscreenCanvas. */
async function transformImage(dataUrl: string, options: ScreenshotOptions, dpr: number): Promise<string> {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') {
    throw new TabctlError('E_UNSUPPORTED', 'Image cropping/scaling is not available in this browser.');
  }
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const clip = options.clip
    ? {
        x: options.clip.x * dpr,
        y: options.clip.y * dpr,
        w: options.clip.width * dpr,
        h: options.clip.height * dpr,
      }
    : { x: 0, y: 0, w: bitmap.width, h: bitmap.height };
  const scale = (options.scale ?? 1) / (options.clip ? dpr : 1);
  const width = Math.max(1, Math.round(clip.w * scale));
  const height = Math.max(1, Math.round(clip.h * scale));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new TabctlError('E_INTERNAL', 'No 2D canvas context.');
  ctx.drawImage(bitmap, clip.x, clip.y, clip.w, clip.h, 0, 0, width, height);
  bitmap.close();
  const blob = await canvas.convertToBlob({
    type: `image/${options.format}`,
    ...(options.quality !== undefined ? { quality: options.quality / 100 } : {}),
  });
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}
