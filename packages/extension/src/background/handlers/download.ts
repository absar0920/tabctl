import { normalizeUrl } from '@tabctl/protocol';
import type { DownloadTracker } from '../devtools/downloads.js';
import { defineHandlers, type HandlerContext, type HandlerModule } from '../dispatch/handler.js';

/** `download.*` commands (not tab-scoped). */
export class DownloadHandlers implements HandlerModule {
  constructor(private readonly downloads: DownloadTracker) {}

  readonly handlers = defineHandlers({
    'download.url': (p: { url: string; filename?: string; wait: boolean }, ctx: HandlerContext) =>
      this.downloads.download(
        { url: normalizeUrl(p.url), wait: p.wait, ...(p.filename ? { filename: p.filename } : {}) },
        ctx.remainingMs(),
      ),
    'download.list': (p: { limit: number }) => this.downloads.list(p.limit),
  });
}
