import { type Locator, parseLocator } from '@tabctl/protocol';
import { type AXNode, compactAxTree, formatAxTree } from '../devtools/a11y.js';
import { defineHandlers, type HandlerContext, type HandlerModule } from '../dispatch/handler.js';
import type { CdpSessions } from '../drivers/cdp-sessions.js';
import { type DriverSelector, requireCdp } from '../drivers/selector.js';
import type { PageAgent } from '../page/agent.js';

const optionalLocator = (raw: string | undefined): Locator | undefined =>
  raw === undefined ? undefined : parseLocator(raw);

/** `page.*` reading commands: served by the page agent, plus the CDP accessibility tree. */
export class PageHandlers implements HandlerModule {
  constructor(
    private readonly agent: PageAgent,
    private readonly drivers: DriverSelector,
    private readonly sessions: CdpSessions | undefined,
  ) {}

  readonly handlers = defineHandlers({
    'page.map': (
      p: { all: boolean; within?: string; viewportOnly: boolean; max: number; format: 'text' | 'json' },
      ctx: HandlerContext,
    ) => {
      const within = optionalLocator(p.within);
      return this.agent.call(ctx.tabId, 'map', {
        all: p.all,
        viewportOnly: p.viewportOnly,
        max: p.max,
        format: p.format,
        ...(within ? { within } : {}),
      });
    },

    'page.text': (p: { locator?: string; maxChars?: number; offset?: number }, ctx: HandlerContext) =>
      this.agent.call(ctx.tabId, 'text', this.#read(p)),

    'page.html': (
      p: { locator?: string; outer: boolean; maxChars?: number; offset?: number },
      ctx: HandlerContext,
    ) => this.agent.call(ctx.tabId, 'html', { ...this.#read(p), outer: p.outer }),

    'page.markdown': (p: { locator?: string; maxChars?: number; offset?: number }, ctx: HandlerContext) =>
      this.agent.call(ctx.tabId, 'markdown', this.#read(p)),

    'page.links': (p: { filter?: string; limit: number }, ctx: HandlerContext) =>
      this.agent.call(
        ctx.tabId,
        'links',
        p.filter === undefined ? { limit: p.limit } : { filter: p.filter, limit: p.limit },
      ),

    'page.forms': (_p: unknown, ctx: HandlerContext) => this.agent.call(ctx.tabId, 'forms', {}),

    'page.find': (p: { text: string; regex: boolean; limit: number }, ctx: HandlerContext) =>
      this.agent.call(ctx.tabId, 'find', { text: p.text, regex: p.regex, limit: p.limit }),

    'page.query': (p: { selector: string; attrs?: string[]; limit: number }, ctx: HandlerContext) =>
      this.agent.call(ctx.tabId, 'query', {
        selector: p.selector,
        limit: p.limit,
        ...(p.attrs ? { attrs: p.attrs } : {}),
      }),

    'page.info': (_p: unknown, ctx: HandlerContext) => this.agent.call(ctx.tabId, 'info', {}),

    'page.accessibility': async (
      p: { interestingOnly: boolean; maxDepth?: number; format: 'text' | 'json' },
      ctx: HandlerContext,
    ) => {
      const cdp = requireCdp(this.drivers, this.sessions, ctx.tabId);
      const { nodes } = await cdp.send<{ nodes: AXNode[] }>(ctx.tabId, 'Accessibility.getFullAXTree', {});
      const tree = compactAxTree(nodes, {
        interestingOnly: p.interestingOnly,
        ...(p.maxDepth !== undefined ? { maxDepth: p.maxDepth } : {}),
      });
      if (p.format === 'json')
        return { tree: tree.length === 1 ? tree[0] : { role: 'root', name: '', states: [], children: tree } };
      return { text: formatAxTree(tree) };
    },
  });

  #read(p: { locator?: string; maxChars?: number; offset?: number }): {
    locator?: Locator;
    maxChars?: number;
    offset?: number;
  } {
    const locator = optionalLocator(p.locator);
    return {
      ...(locator ? { locator } : {}),
      ...(p.maxChars !== undefined ? { maxChars: p.maxChars } : {}),
      ...(p.offset ? { offset: p.offset } : {}),
    };
  }
}
