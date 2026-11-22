import { DEFAULT_ACTION_TIMEOUT_MS, parseLocator } from '@tabctl/protocol';
import { defineHandlers, type HandlerContext, type HandlerModule } from '../dispatch/handler.js';
import type { MouseButton } from '../drivers/driver.js';
import { parseChord } from '../drivers/keys.js';
import type { DriverSelector } from '../drivers/selector.js';
import type { Actionability } from '../page/actionability.js';
import type { PageAgent } from '../page/agent.js';
import type { TabLocks } from '../tabs/locks.js';
import { sleep } from '../util/time.js';

/**
 * `input.*` commands: keyboard, scrolling and coordinate-level mouse. They move the page or focus, so
 * they take the tab's action lock like the `el.*` actions ({@link TabLocks}).
 */
export class InputHandlers implements HandlerModule {
  constructor(
    private readonly agent: PageAgent,
    private readonly actions: Actionability,
    private readonly drivers: DriverSelector,
    private readonly locks: TabLocks,
  ) {}

  #locked<T>(ctx: HandlerContext, action: () => Promise<T>): Promise<T> {
    return this.locks.run(ctx.tabId, action, { timeoutMs: ctx.remainingMs(), signal: ctx.signal });
  }

  readonly handlers = defineHandlers({
    'input.press': async (p: { keys: string[]; locator?: string; delayMs: number }, ctx: HandlerContext) => {
      // Validate every chord before pressing anything.
      for (const key of p.keys) parseChord(key);
      return this.#locked(ctx, () => this.#press(p, ctx));
    },

    'input.scroll': (
      p: { x: number; y: number; to?: 'top' | 'bottom'; locator?: string },
      ctx: HandlerContext,
    ) =>
      this.#locked(ctx, () =>
        this.agent.call(ctx.tabId, 'scroll', {
          x: p.x,
          y: p.y,
          ...(p.to ? { to: p.to } : {}),
          ...(p.locator !== undefined ? { locator: parseLocator(p.locator) } : {}),
        }),
      ),

    'input.mouse': async (
      p: { action: 'move' | 'down' | 'up' | 'click'; x: number; y: number; button: MouseButton },
      ctx: HandlerContext,
    ) =>
      this.#locked(ctx, async () => {
        const driver = this.drivers.select('preferred', ctx.tabId);
        await driver.mouse(ctx.tabId, { action: p.action, x: p.x, y: p.y, button: p.button });
        return { ok: true, driver: driver.kind };
      }),
  });

  async #press(p: { keys: string[]; locator?: string; delayMs: number }, ctx: HandlerContext) {
    if (p.locator !== undefined) {
      const target = await this.actions.wait(ctx.tabId, parseLocator(p.locator), {
        timeoutMs: Math.min(DEFAULT_ACTION_TIMEOUT_MS, ctx.remainingMs()),
        enabled: false,
      });
      await this.agent.call(ctx.tabId, 'focus', { ref: target.ref });
    }
    const driver = this.drivers.select('preferred', ctx.tabId);
    for (let i = 0; i < p.keys.length; i++) {
      if (i > 0 && p.delayMs > 0) await sleep(p.delayMs);
      await driver.press(ctx.tabId, p.keys[i] as string);
    }
    return { ok: true, driver: driver.kind };
  }
}
