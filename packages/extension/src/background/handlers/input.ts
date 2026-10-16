import { DEFAULT_ACTION_TIMEOUT_MS, parseLocator } from '@tabctl/protocol';
import { defineHandlers, type HandlerContext, type HandlerModule } from '../dispatch/handler.js';
import type { MouseButton } from '../drivers/driver.js';
import { parseChord } from '../drivers/keys.js';
import type { DriverSelector } from '../drivers/selector.js';
import type { Actionability } from '../page/actionability.js';
import type { PageAgent } from '../page/agent.js';
import { sleep } from '../util/time.js';

/** `input.*` commands: keyboard, scrolling and coordinate-level mouse. */
export class InputHandlers implements HandlerModule {
  constructor(
    private readonly agent: PageAgent,
    private readonly actions: Actionability,
    private readonly drivers: DriverSelector,
  ) {}

  readonly handlers = defineHandlers({
    'input.press': async (p: { keys: string[]; locator?: string; delayMs: number }, ctx: HandlerContext) => {
      // Validate every chord before pressing anything.
      for (const key of p.keys) parseChord(key);
      if (p.locator !== undefined) {
        const target = await this.actions.wait(ctx.tabId, parseLocator(p.locator), {
          timeoutMs: Math.min(DEFAULT_ACTION_TIMEOUT_MS, ctx.remainingMs()),
          enabled: false,
        });
        await this.agent.call(ctx.tabId, 'focus', { ref: target.ref });
      }
      const driver = this.drivers.select('preferred');
      for (let i = 0; i < p.keys.length; i++) {
        if (i > 0 && p.delayMs > 0) await sleep(p.delayMs);
        await driver.press(ctx.tabId, p.keys[i] as string);
      }
      return { ok: true, driver: driver.kind };
    },

    'input.scroll': (
      p: { x: number; y: number; to?: 'top' | 'bottom'; locator?: string },
      ctx: HandlerContext,
    ) =>
      this.agent.call(ctx.tabId, 'scroll', {
        x: p.x,
        y: p.y,
        ...(p.to ? { to: p.to } : {}),
        ...(p.locator !== undefined ? { locator: parseLocator(p.locator) } : {}),
      }),

    'input.mouse': async (
      p: { action: 'move' | 'down' | 'up' | 'click'; x: number; y: number; button: MouseButton },
      ctx: HandlerContext,
    ) => {
      const driver = this.drivers.select('preferred');
      await driver.mouse(ctx.tabId, { action: p.action, x: p.x, y: p.y, button: p.button });
      return { ok: true, driver: driver.kind };
    },
  });
}
