import type { InjectionService } from '../devtools/injections.js';
import { defineHandlers, type HandlerContext, type HandlerModule } from '../dispatch/handler.js';
import type { JsWorld } from '../drivers/driver.js';
import type { DriverSelector } from '../drivers/selector.js';

/** Wraps a function body so `return`, `await` and `args` work (js.run). */
export const functionBody = (code: string, args: readonly unknown[] = []): string =>
  `(async (args) => {\n${code}\n})(${JSON.stringify(args)})`;

/** `js.*` commands: evaluation (CDP Runtime when available, else scripting) and init scripts. */
export class JsHandlers implements HandlerModule {
  constructor(
    private readonly drivers: DriverSelector,
    private readonly injections: InjectionService,
  ) {}

  readonly handlers = defineHandlers({
    'js.eval': async (
      p: { expression: string; world: JsWorld; awaitPromise: boolean; args?: unknown[] },
      ctx: HandlerContext,
    ) => {
      const driver = this.drivers.select('preferred', ctx.tabId);
      const result = await driver.evaluate(ctx.tabId, {
        expression: p.expression,
        world: p.world,
        awaitPromise: p.awaitPromise,
        ...(p.args ? { args: p.args } : {}),
      });
      return { ...result, driver: driver.kind };
    },

    'js.run': async (p: { code: string; args?: unknown[]; world: JsWorld }, ctx: HandlerContext) => {
      const driver = this.drivers.select('preferred', ctx.tabId);
      const result = await driver.evaluate(ctx.tabId, {
        expression: functionBody(p.code, p.args),
        world: p.world,
        awaitPromise: true,
      });
      return { ...result, driver: driver.kind };
    },

    'js.inject': (p: { code: string; runAt: 'document_start' | 'now' }, ctx: HandlerContext) =>
      this.injections.inject(ctx.tabId, p.code, p.runAt === 'now'),

    'js.uninject': (p: { id?: string }, ctx: HandlerContext) => this.injections.uninject(ctx.tabId, p.id),
  });
}
