import { normalizeUrl, TabctlError } from '@tabctl/protocol';
import type { StorageAreaName } from '../../page/protocol.js';
import type { BrowserApi, Cookie, CookiesApi } from '../browser/api.js';
import { defineHandlers, type HandlerContext, type HandlerModule } from '../dispatch/handler.js';
import type { GroupProvider } from '../groups/provider.js';
import type { PageAgent } from '../page/agent.js';

interface UrlScope {
  url?: string;
  anyUrl: boolean;
}

const publicCookie = (c: Cookie) => ({
  name: c.name,
  value: c.value,
  domain: c.domain,
  path: c.path,
  secure: c.secure,
  httpOnly: c.httpOnly,
  sameSite: c.sameSite,
  ...(c.expirationDate !== undefined ? { expirationDate: c.expirationDate } : {}),
});

/** Hosts related for cookie scoping: equal, or one is a subdomain of the other. */
export const relatedHosts = (a: string, b: string): boolean =>
  a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

/** URL to pass to `cookies.remove` for a stored cookie. */
export const cookieUrl = (c: Pick<Cookie, 'secure' | 'domain' | 'path'>): string =>
  `${c.secure ? 'https' : 'http'}://${c.domain.replace(/^\./, '')}${c.path}`;

/**
 * `cookies.*` (browser cookie store, httpOnly included) and `storage.*` (page web storage through the
 * page agent). Cookie access is limited to sites open in controlled tabs unless `anyUrl` is set.
 */
export class CookieStorageHandlers implements HandlerModule {
  constructor(
    private readonly api: BrowserApi,
    private readonly groups: GroupProvider,
    private readonly agent: PageAgent,
  ) {}

  readonly handlers = defineHandlers({
    'cookies.get': async (p: UrlScope & { name?: string }, ctx: HandlerContext) => {
      const url = await this.#url(p, ctx);
      const cookies = await this.#cookies().getAll({ url, ...(p.name ? { name: p.name } : {}) });
      return { cookies: cookies.map(publicCookie) };
    },

    'cookies.set': async (
      p: UrlScope & {
        name: string;
        value: string;
        domain?: string;
        path?: string;
        secure?: boolean;
        httpOnly?: boolean;
        sameSite?: string;
        expirationDate?: number;
      },
      ctx: HandlerContext,
    ) => {
      const url = await this.#url(p, ctx);
      const { anyUrl: _anyUrl, url: _url, tab: _tab, ...details } = p as typeof p & { tab?: number };
      let cookie: Cookie | null;
      try {
        cookie = await this.#cookies().set({ url, path: '/', ...details });
      } catch (error) {
        throw new TabctlError(
          'E_INVALID_PARAMS',
          `The browser rejected the cookie: ${(error as Error).message}`,
        );
      }
      if (!cookie) {
        throw new TabctlError('E_INVALID_PARAMS', 'The browser rejected the cookie.', {
          hint: 'Secure cookies need an https URL; SameSite=None requires Secure; the domain must match the URL.',
        });
      }
      return { cookie: publicCookie(cookie) };
    },

    'cookies.clear': async (p: UrlScope & { name?: string }, ctx: HandlerContext) => {
      const url = await this.#url(p, ctx);
      const cookies = this.#cookies();
      const all = await cookies.getAll({ url, ...(p.name ? { name: p.name } : {}) });
      await Promise.all(
        all.map((c) =>
          cookies.remove({ url: cookieUrl(c), name: c.name, ...(c.storeId ? { storeId: c.storeId } : {}) }),
        ),
      );
      return { removed: all.length };
    },

    'storage.get': (p: { area: StorageAreaName; key?: string }, ctx: HandlerContext) =>
      this.agent.call(ctx.tabId, 'storageGet', {
        area: p.area,
        ...(p.key !== undefined ? { key: p.key } : {}),
      }),

    'storage.set': (p: { area: StorageAreaName; key: string; value: string }, ctx: HandlerContext) =>
      this.agent.call(ctx.tabId, 'storageSet', { area: p.area, key: p.key, value: p.value }),

    'storage.clear': (p: { area: StorageAreaName; key?: string }, ctx: HandlerContext) =>
      this.agent.call(ctx.tabId, 'storageClear', {
        area: p.area,
        ...(p.key !== undefined ? { key: p.key } : {}),
      }),
  });

  #cookies(): CookiesApi {
    const cookies = this.api.cookies;
    if (!cookies) throw new TabctlError('E_UNSUPPORTED', 'The cookies API is unavailable in this browser.');
    return cookies;
  }

  /** The URL to use (explicit or the tab's), checked against controlled tabs unless `anyUrl`. */
  async #url(p: UrlScope, ctx: HandlerContext): Promise<string> {
    const url = p.url !== undefined ? normalizeUrl(p.url) : ((await this.api.tabs.get(ctx.tabId)).url ?? '');
    let host: string;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error(parsed.protocol);
      host = parsed.hostname;
    } catch {
      throw new TabctlError('E_INVALID_PARAMS', `Cookies need an http(s) URL, got "${url || '(none)'}".`, {
        hint: 'Navigate the tab to a web page first, or pass --url.',
      });
    }
    if (p.anyUrl) return url;
    const tabs = await this.api.tabs.query({});
    const allowed = tabs.some((t) => {
      if (t.id === undefined || this.groups.groupOf(t.id) === undefined || !t.url) return false;
      try {
        return relatedHosts(new URL(t.url).hostname, host);
      } catch {
        return false;
      }
    });
    if (!allowed) {
      throw new TabctlError('E_PERMISSION', `${host} is not open in a controlled tab.`, {
        hint: 'Open the site in the agent group first, or pass --any-url.',
      });
    }
    return url;
  }
}
