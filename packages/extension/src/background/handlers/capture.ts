import { DEFAULT_ACTION_TIMEOUT_MS, parseLocator, TabctlError } from '@tabctl/protocol';
import { base64ByteLength, bytesToBase64 } from '../../shared/base64.js';
import type { BrowserApi } from '../browser/api.js';
import { base64ImageSize, PAPER_SIZES } from '../capture/image.js';
import { defineHandlers, type HandlerContext, type HandlerModule } from '../dispatch/handler.js';
import type { CdpSessions } from '../drivers/cdp-sessions.js';
import type { ImageFormat, ScreenshotOptions } from '../drivers/driver.js';
import { type DriverSelector, requireCdp } from '../drivers/selector.js';
import type { Actionability } from '../page/actionability.js';
import type { PageAgent } from '../page/agent.js';

type Clip = { x: number; y: number; width: number; height: number };

interface ScreenshotParams {
  format: ImageFormat;
  quality?: number;
  fullPage: boolean;
  locator?: string;
  clip?: Clip;
  scale?: number;
}

/** `capture.*` commands: screenshots (CDP or captureVisibleTab), PDF (CDP) and MHTML (pageCapture). */
export class CaptureHandlers implements HandlerModule {
  constructor(
    private readonly api: BrowserApi,
    private readonly agent: PageAgent,
    private readonly actions: Actionability,
    private readonly drivers: DriverSelector,
    private readonly sessions: CdpSessions | undefined,
  ) {}

  readonly handlers = defineHandlers({
    'capture.screenshot': async (p: ScreenshotParams, ctx: HandlerContext) => {
      const driver = this.drivers.select('preferred', ctx.tabId);
      const cdp = driver.kind === 'cdp';
      let clip = p.clip;
      if (p.locator !== undefined) {
        const target = await this.actions.wait(ctx.tabId, parseLocator(p.locator), {
          timeoutMs: Math.min(DEFAULT_ACTION_TIMEOUT_MS, ctx.remainingMs()),
          enabled: false,
        });
        const r = target.rect;
        // CDP clips are document coordinates; captureVisibleTab crops the viewport.
        clip = cdp ? { ...r, x: r.x + target.scroll.x, y: r.y + target.scroll.y } : r;
      } else if (clip && !cdp) {
        const { scroll } = await this.agent.call(ctx.tabId, 'info', {});
        clip = { ...clip, x: clip.x - scroll.x, y: clip.y - scroll.y };
      }
      if (clip && (clip.width < 1 || clip.height < 1)) {
        throw new TabctlError(
          'E_ELEMENT_NOT_INTERACTABLE',
          'The area to capture is empty (zero width or height).',
        );
      }
      const options: ScreenshotOptions = { format: p.format, fullPage: p.fullPage && !clip };
      if (p.quality !== undefined) options.quality = p.quality;
      if (p.scale !== undefined) options.scale = p.scale;
      if (clip) options.clip = clip;
      const shot = await driver.screenshot(ctx.tabId, options);
      const { width, height } = base64ImageSize(shot.data);
      return { data: shot.data, format: shot.format, width, height, driver: driver.kind };
    },

    'capture.pdf': async (
      p: {
        landscape: boolean;
        printBackground: boolean;
        paperFormat: string;
        scale: number;
        pageRanges?: string;
      },
      ctx: HandlerContext,
    ) => {
      const cdp = requireCdp(this.drivers, this.sessions, ctx.tabId);
      const paper = PAPER_SIZES[p.paperFormat] ?? (PAPER_SIZES.A4 as { width: number; height: number });
      try {
        const { data } = await cdp.send<{ data: string }>(ctx.tabId, 'Page.printToPDF', {
          landscape: p.landscape,
          printBackground: p.printBackground,
          paperWidth: paper.width,
          paperHeight: paper.height,
          scale: p.scale,
          ...(p.pageRanges ? { pageRanges: p.pageRanges } : {}),
        });
        return { data, bytes: base64ByteLength(data) };
      } catch (error) {
        if (/page range/i.test((error as Error).message)) {
          throw new TabctlError('E_INVALID_PARAMS', `Invalid pageRanges "${p.pageRanges}".`, {
            hint: 'Example: "1-3, 5".',
          });
        }
        throw error;
      }
    },

    'capture.snapshot': async (_p: unknown, ctx: HandlerContext) => {
      if (this.drivers.cdpAvailable() && this.sessions) {
        // CDP returns the archive as text; pageCapture's Blob is not always readable from a worker.
        const { data } = await this.sessions.send<{ data: string }>(ctx.tabId, 'Page.captureSnapshot', {
          format: 'mhtml',
        });
        const bytes = new TextEncoder().encode(data);
        return { data: bytesToBase64(bytes), bytes: bytes.length, driver: 'cdp' };
      }
      const pageCapture = this.api.pageCapture;
      if (!pageCapture)
        throw new TabctlError('E_UNSUPPORTED', 'MHTML snapshots need the pageCapture API (Chromium).');
      const blob = await pageCapture.saveAsMHTML({ tabId: ctx.tabId });
      if (!blob) throw new TabctlError('E_INTERNAL', 'The browser returned no MHTML data.');
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return { data: bytesToBase64(bytes), bytes: bytes.length, driver: 'scripting' };
    },
  });
}
