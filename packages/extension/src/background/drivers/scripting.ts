import { TabctlError } from '@tabctl/protocol';
import type { BrowserApi } from '../browser/api.js';
import type { Driver, EvaluateOptions, MouseInput, Screenshot, ScreenshotOptions } from './driver.js';
import { parseChord } from './keys.js';
import { type PageOutcome, pageEvaluate, pageKeyboard, pageMouse } from './page-input.js';
import type { PageScripts } from './scripts.js';

const BUTTON_INDEX = { left: 0, middle: 1, right: 2 } as const;

/** Time for the compositor to paint a tab that was just activated before capturing it. */
const ACTIVATE_PAINT_MS = 120;

function unwrap<T>(outcome: PageOutcome<T> | undefined, hint?: string): T {
  if (!outcome) throw new TabctlError('E_NAVIGATION', 'The page went away while the script was running.');
  if (!outcome.ok) throw new TabctlError('E_SCRIPT_ERROR', outcome.error, { hint });
  return outcome.value;
}

const EVAL_HINT =
  'If the page forbids eval (Content-Security-Policy), use a Chromium browser with the debugger option enabled.';

/**
 * Portable driver built on `scripting.executeScript` (works on Firefox and when the debugger is
 * disabled): synthetic DOM events and `captureVisibleTab` screenshots (the tab is activated first).
 */
export class ScriptingDriver implements Driver {
  readonly kind = 'scripting' as const;

  constructor(
    private readonly api: BrowserApi,
    private readonly scripts: PageScripts,
  ) {}

  async evaluate(tabId: number, options: EvaluateOptions): Promise<unknown> {
    const outcome = await this.scripts.run(
      tabId,
      pageEvaluate,
      [options.expression, [...(options.args ?? [])], options.awaitPromise],
      { world: options.world === 'main' ? 'MAIN' : 'ISOLATED' },
    );
    return unwrap(outcome as PageOutcome, EVAL_HINT);
  }

  async mouse(tabId: number, input: MouseInput): Promise<void> {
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
    const captureFormat = options.format === 'jpeg' ? 'jpeg' : 'png';
    const dataUrl = await this.api.tabs.captureVisibleTab(tab.windowId, {
      format: captureFormat,
      ...(options.quality !== undefined ? { quality: options.quality } : {}),
    });
    const needsProcessing =
      options.clip !== undefined || (options.scale ?? 1) !== 1 || options.format === 'webp';
    if (!needsProcessing) return { data: dataUrl.slice(dataUrl.indexOf(',') + 1), format: options.format };
    const dpr = await this.scripts.run(tabId, () => window.devicePixelRatio, []);
    return { data: await transformImage(dataUrl, options, dpr || 1), format: options.format };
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
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
