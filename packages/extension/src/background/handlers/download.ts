import { normalizeUrl } from '@tabctl/protocol';
import type { DownloadTracker } from '../devtools/downloads.js';
import { defineHandlers, type HandlerContext, type HandlerModule } from '../dispatch/handler.js';
import { assertNavigable } from '../tabs/url-policy.js';

/** `download.*` commands (not tab-scoped). */
export class DownloadHandlers implements HandlerModule {
  constructor(private readonly downloads: DownloadTracker) {}

  readonly handlers = defineHandlers({
    'download.url': (p: { url: string; filename?: string; wait: boolean }, ctx: HandlerContext) => {
      const url = normalizeUrl(p.url);
      // Same allow-list as navigation: no file: copies, no extension resources (bootstrap.json).
      assertNavigable(url);
      return this.downloads.download(
        { url, wait: p.wait, ...(p.filename ? { filename: p.filename } : {}) },
        ctx.remainingMs(),
      );
    },
    'download.list': (p: { limit: number }) => this.downloads.list(p.limit),
    'download.wait': (p: { id?: number; since?: string; timeoutMs: number }, ctx: HandlerContext) =>
      this.downloads.waitFor(
        { ...(p.id !== undefined ? { id: p.id } : {}), ...(p.since !== undefined ? { since: p.since } : {}) },
        Math.min(p.timeoutMs, ctx.remainingMs()),
      ),
  });
}
