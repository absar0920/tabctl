import { TABCTL_VERSION } from '@tabctl/protocol';
import type { RequestBlocker } from '../devtools/blocking.js';
import type { ConsoleService } from '../devtools/console.js';
import type { ConsoleLevel } from '../devtools/console-format.js';
import type { DialogAction, DialogService } from '../devtools/dialogs.js';
import { buildHar } from '../devtools/har.js';
import type { NetworkService } from '../devtools/network.js';
import type { ResourceType } from '../devtools/network-log.js';
import { defineHandlers, type HandlerContext, type HandlerModule } from '../dispatch/handler.js';
import type { Environment } from '../env/instance.js';

/** `console.*` commands. */
export class ConsoleHandlers implements HandlerModule {
  constructor(private readonly console: ConsoleService) {}

  readonly handlers = defineHandlers({
    'console.start': (_p: unknown, ctx: HandlerContext) => this.console.start(ctx.tabId),
    'console.read': (p: { level?: ConsoleLevel; clear: boolean; limit: number }, ctx: HandlerContext) =>
      this.console.read(ctx.tabId, {
        clear: p.clear,
        limit: p.limit,
        ...(p.level ? { level: p.level } : {}),
      }),
    'console.stop': (_p: unknown, ctx: HandlerContext) => this.console.stop(ctx.tabId),
  });
}

/** `network.*` commands (recording, HAR export, request blocking). */
export class NetworkHandlers implements HandlerModule {
  constructor(
    private readonly network: NetworkService,
    private readonly blocker: RequestBlocker,
    private readonly env: Environment,
  ) {}

  readonly handlers = defineHandlers({
    'network.start': (p: { captureBodies: boolean }, ctx: HandlerContext) =>
      this.network.start(ctx.tabId, p.captureBodies),

    'network.read': (
      p: { filter?: string; type?: ResourceType; failed: boolean; clear: boolean; limit: number },
      ctx: HandlerContext,
    ) =>
      this.network.read(ctx.tabId, {
        failed: p.failed,
        clear: p.clear,
        limit: p.limit,
        ...(p.filter !== undefined ? { filter: p.filter } : {}),
        ...(p.type ? { type: p.type } : {}),
      }),

    'network.har': (_p: unknown, ctx: HandlerContext) => {
      const entries = this.network.entries(ctx.tabId);
      const har = buildHar(
        entries,
        { name: 'tabctl', version: TABCTL_VERSION },
        { name: this.env.browser.name, version: this.env.browser.version },
      );
      return { har, entries: entries.length };
    },

    'network.body': (p: { id: string; maxChars: number; offset: number }, ctx: HandlerContext) =>
      this.network.body(ctx.tabId, p.id, p.maxChars, p.offset),

    'network.stop': (_p: unknown, ctx: HandlerContext) => this.network.stop(ctx.tabId),

    'network.block': (p: { patterns: string[] }, ctx: HandlerContext) =>
      this.blocker.block(ctx.tabId, p.patterns),

    'network.unblock': (p: { patterns?: string[] }, ctx: HandlerContext) =>
      this.blocker.unblock(ctx.tabId, p.patterns),
  });
}

/** `dialog.*` commands. */
export class DialogHandlers implements HandlerModule {
  constructor(private readonly dialogs: DialogService) {}

  readonly handlers = defineHandlers({
    'dialog.policy': (p: { action: DialogAction; promptText?: string }, ctx: HandlerContext) =>
      this.dialogs.setPolicy(ctx.tabId, p.action, p.promptText),
    'dialog.list': (p: { clear: boolean }, ctx: HandlerContext) => this.dialogs.list(ctx.tabId, p.clear),
    'dialog.accept': (p: { promptText?: string }, ctx: HandlerContext) =>
      this.dialogs.respond(ctx.tabId, true, p.promptText),
    'dialog.dismiss': (_p: unknown, ctx: HandlerContext) => this.dialogs.respond(ctx.tabId, false),
  });
}
