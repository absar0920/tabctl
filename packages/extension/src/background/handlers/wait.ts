import { parseLocator, TabctlError } from '@tabctl/protocol';
import type { WaitState } from '../../page/protocol.js';
import type { NetworkService } from '../devtools/network.js';
import { defineHandlers, type HandlerContext, type HandlerModule } from '../dispatch/handler.js';
import type { DriverSelector } from '../drivers/selector.js';
import type { PageAgent } from '../page/agent.js';
import type { NavigationWaiter } from '../tabs/navigation.js';
import { backoffInterval, poll, unlessNavigating } from '../util/time.js';

const budget = (timeoutMs: number, ctx: HandlerContext): number => Math.min(timeoutMs, ctx.remainingMs());

/** `wait.*` commands executed in the extension (`wait.time` is served by the daemon). */
export class WaitHandlers implements HandlerModule {
  constructor(
    private readonly agent: PageAgent,
    private readonly drivers: DriverSelector,
    private readonly navigation: NavigationWaiter,
    private readonly network: NetworkService,
  ) {}

  readonly handlers = defineHandlers({
    'wait.selector': async (
      p: { locator: string; state: WaitState; timeoutMs: number },
      ctx: HandlerContext,
    ) => {
      const locator = parseLocator(p.locator);
      const { waitedMs } = await poll(
        async () => {
          const probe = await unlessNavigating(() =>
            this.agent.call(ctx.tabId, 'waitState', { locator, state: p.state }),
          );
          if (!probe) return undefined;
          const { met, refMissing } = probe;
          if (met) return true;
          if (refMissing) {
            throw new TabctlError(
              'E_REF_NOT_FOUND',
              `Ref ${p.locator} no longer exists, so it can never become ${p.state}.`,
              {
                hint: 'Run `tabctl map` again to get fresh refs.',
              },
            );
          }
          return undefined;
        },
        {
          timeoutMs: budget(p.timeoutMs, ctx),
          intervalMs: backoffInterval,
          what: `${p.locator} to be ${p.state}`,
          signal: ctx.signal,
        },
      );
      return { ok: true, waitedMs };
    },

    'wait.text': async (p: { text: string; gone: boolean; timeoutMs: number }, ctx: HandlerContext) => {
      const { waitedMs } = await poll(
        async () => {
          const present = await unlessNavigating(() =>
            this.agent.call(ctx.tabId, 'hasText', { text: p.text }),
          );
          return present !== undefined && present !== p.gone ? true : undefined;
        },
        {
          timeoutMs: budget(p.timeoutMs, ctx),
          intervalMs: backoffInterval,
          what: `text ${JSON.stringify(p.text)} to ${p.gone ? 'disappear' : 'appear'}`,
          signal: ctx.signal,
        },
      );
      return { ok: true, waitedMs };
    },

    'wait.url': async (p: { pattern: string; timeoutMs: number }, ctx: HandlerContext) => {
      const started = Date.now();
      const url = await this.navigation.waitForUrl(ctx.tabId, p.pattern, budget(p.timeoutMs, ctx));
      return { url, waitedMs: Date.now() - started };
    },

    'wait.idle': async (p: { idleMs: number; timeoutMs: number }, ctx: HandlerContext) => {
      const started = Date.now();
      const timeout = budget(p.timeoutMs, ctx);
      const idle = this.drivers.cdpAvailable()
        ? await this.network.waitIdle(ctx.tabId, p.idleMs, timeout)
        : await this.navigation.networkIdle(ctx.tabId, p.idleMs, timeout);
      if (!idle) {
        throw new TabctlError(
          'E_TIMEOUT',
          `The network was not idle for ${p.idleMs} ms within ${timeout} ms.`,
          {
            hint: 'Pages with polling, analytics beacons or websockets may never go idle; wait for an element instead.',
          },
        );
      }
      return { ok: true, waitedMs: Date.now() - started };
    },

    'wait.function': async (
      p: { expression: string; pollMs: number; timeoutMs: number },
      ctx: HandlerContext,
    ) => {
      const driver = this.drivers.select('preferred', ctx.tabId);
      const { value, waitedMs } = await poll(
        async () => {
          const result = await unlessNavigating(() =>
            driver.evaluate(ctx.tabId, { expression: p.expression, world: 'main', awaitPromise: true }),
          );
          return result?.value ? result.value : undefined;
        },
        {
          timeoutMs: budget(p.timeoutMs, ctx),
          intervalMs: p.pollMs,
          what: `${p.expression} to be truthy`,
          signal: ctx.signal,
        },
      );
      return { value, waitedMs, driver: driver.kind };
    },
  });
}
