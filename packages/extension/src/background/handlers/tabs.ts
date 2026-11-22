import { normalizeUrl, TabctlError } from '@tabctl/protocol';
import type { SettingsStore } from '../../shared/settings-store.js';
import { type BrowserApi, errorMessage, type Tab } from '../browser/api.js';
import { defineHandlers, type HandlerContext, type HandlerModule } from '../dispatch/handler.js';
import type { PageScripts } from '../drivers/scripts.js';
import { tabId as idOf } from '../groups/open-tab.js';
import type { GroupProvider } from '../groups/provider.js';
import type { TabGuard } from '../tabs/guard.js';
import { toTabInfo } from '../tabs/info.js';
import {
  domReadyTimeout,
  type LoadState,
  type NavigationWaiter,
  type WaitUntil,
} from '../tabs/navigation.js';
import { assertNavigable } from '../tabs/url-policy.js';

/** How long a history traversal may take to start before it counts as a no-op (no such entry). */
export const HISTORY_START_GRACE_MS = 1_500;

interface TabOpenParams {
  url?: string;
  active: boolean;
  groupId?: number;
  wait: WaitUntil;
}

interface TabWaitParams {
  state: LoadState;
  url?: string;
  timeoutMs: number;
}

/** `tab.*` commands. Tab-scoped handlers receive an already-guarded `ctx.tabId`. */
export class TabHandlers implements HandlerModule {
  constructor(
    private readonly api: BrowserApi,
    private readonly groups: GroupProvider,
    private readonly guard: TabGuard,
    private readonly navigation: NavigationWaiter,
    private readonly settings: SettingsStore,
    private readonly scripts: PageScripts,
  ) {}

  readonly handlers = defineHandlers({
    'tab.list': async (p: { groupId?: number }, ctx: HandlerContext) => {
      // With --group: only that group's tabs (none while the group does not exist yet).
      const only =
        p.groupId !== undefined
          ? this.guard.group(p.groupId)
          : ctx.group !== undefined
            ? (this.guard.findNamed(ctx.group)?.groupId ?? -1)
            : undefined;
      const tabs = (await this.api.tabs.query({}))
        .filter((t) => {
          if (t.id === undefined) return false;
          const groupId = this.groups.groupOf(t.id);
          return groupId !== undefined && (only === undefined || groupId === only);
        })
        .sort((a, b) => a.windowId - b.windowId || a.index - b.index);
      return { tabs: tabs.map((t) => toTabInfo(t, this.groups)) };
    },

    'tab.open': async (p: TabOpenParams, ctx: HandlerContext) => {
      const url = p.url === undefined ? 'about:blank' : normalizeUrl(p.url);
      assertNavigable(url);
      const groupId =
        p.groupId !== undefined
          ? this.guard.group(p.groupId)
          : ctx.group !== undefined
            ? this.guard.findNamed(ctx.group)?.groupId
            : this.groups.defaultGroupId();
      let tabId: number;
      if (groupId === undefined) {
        const settings = this.settings.get();
        if (!settings.autoCreateGroup) {
          throw new TabctlError('E_NO_GROUP', 'There is no agent tab group and auto-create is off.', {
            hint: 'Create one with `tabctl group create`, or turn on auto-create in the extension options.',
          });
        }
        ({ tabId } = await this.groups.create({
          title: ctx.group === undefined ? settings.groupTitle : this.guard.namedTitle(ctx.group),
          color: settings.groupColor,
          url,
          active: p.active,
        }));
      } else {
        const group = this.groups.get(groupId);
        const tab = await this.api.tabs.create({
          url,
          active: p.active,
          ...(group ? { windowId: group.windowId } : {}),
        });
        tabId = idOf(tab);
        await this.groups.addTab(tabId, groupId);
        this.groups.touch(tabId);
      }
      let warning: string | undefined;
      if (p.wait !== 'none') {
        try {
          await this.navigation.waitForState(tabId, p.wait, ctx.remainingMs());
        } catch (error) {
          warning = domReadyTimeout(error)?.warning;
          if (warning === undefined) throw error;
        }
      }
      const info = await this.#info(tabId);
      return warning === undefined ? info : { ...info, warning };
    },

    'tab.close': async (_p: unknown, ctx: HandlerContext) => {
      await this.api.tabs.remove(ctx.tabId);
      return { closed: ctx.tabId };
    },

    'tab.select': async (_p: unknown, ctx: HandlerContext) => this.#info(ctx.tabId),

    'tab.activate': async (_p: unknown, ctx: HandlerContext) => {
      const tab = await this.api.tabs.update(ctx.tabId, { active: true });
      if (tab) await this.api.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
      return this.#info(ctx.tabId);
    },

    'tab.navigate': async (p: { url: string; wait: WaitUntil }, ctx: HandlerContext) => {
      const url = normalizeUrl(p.url);
      assertNavigable(url);
      const outcome = await this.#navigate(ctx, p.wait, () =>
        this.api.tabs.update(ctx.tabId, { url }).then(() => true),
      );
      return navigationResult(ctx.tabId, outcome, url);
    },

    'tab.back': async (p: { wait: WaitUntil }, ctx: HandlerContext) => this.#history(ctx, p.wait, -1),

    'tab.forward': async (p: { wait: WaitUntil }, ctx: HandlerContext) => this.#history(ctx, p.wait, 1),

    'tab.reload': async (p: { hard: boolean; wait: WaitUntil }, ctx: HandlerContext) => {
      const outcome = await this.#navigate(ctx, p.wait, () =>
        this.api.tabs.reload(ctx.tabId, { bypassCache: p.hard }).then(() => true),
      );
      return navigationResult(ctx.tabId, outcome);
    },

    'tab.info': async (_p: unknown, ctx: HandlerContext) => this.#info(ctx.tabId),

    'tab.duplicate': async (_p: unknown, ctx: HandlerContext) => {
      const copy = await this.api.tabs.duplicate(ctx.tabId);
      const copyId = idOf(copy);
      const groupId = this.groups.groupOf(ctx.tabId);
      if (groupId !== undefined && this.groups.groupOf(copyId) !== groupId)
        await this.groups.addTab(copyId, groupId);
      this.groups.touch(copyId);
      return this.#info(copyId);
    },

    'tab.wait': async (p: TabWaitParams, ctx: HandlerContext) => {
      const started = Date.now();
      const budget = Math.min(p.timeoutMs, ctx.remainingMs());
      if (p.url !== undefined) await this.navigation.waitForUrl(ctx.tabId, p.url, budget);
      await this.navigation.waitForState(ctx.tabId, p.state, Math.max(0, budget - (Date.now() - started)));
      const tab = await this.api.tabs.get(ctx.tabId);
      return {
        url: tab.url ?? '',
        title: tab.title ?? '',
        status: tab.status ?? 'complete',
        waitedMs: Date.now() - started,
      };
    },

    'tab.pin': async (p: { pinned: boolean }, ctx: HandlerContext) => {
      if (p.pinned && this.groups.native) {
        throw new TabctlError('E_UNSUPPORTED', 'Pinning would take the tab out of its agent tab group.', {
          hint: 'Browsers do not allow pinned tabs inside tab groups, so tabctl would lose control of it.',
        });
      }
      await this.api.tabs.update(ctx.tabId, { pinned: p.pinned });
      return this.#info(ctx.tabId);
    },

    'tab.mute': async (p: { muted: boolean }, ctx: HandlerContext) => {
      await this.api.tabs.update(ctx.tabId, { muted: p.muted });
      return this.#info(ctx.tabId);
    },

    'tab.zoom': async (p: { factor: number }, ctx: HandlerContext) => {
      await this.api.tabs.setZoom(ctx.tabId, p.factor);
      return { factor: await this.api.tabs.getZoom(ctx.tabId) };
    },
  });

  async #info(tabId: number) {
    return toTabInfo(await this.api.tabs.get(tabId), this.groups);
  }

  /**
   * Runs `trigger` with a navigation waiter armed first. `trigger` resolves false when no navigation
   * happens (e.g. no history entry), which cancels the wait. With `startGraceMs`, a navigation that
   * has not even started that long after `trigger` resolved counts as none (then `navigated` is false;
   * with `wait: 'none'` the waiter is still armed for that, and only waits for the start).
   */
  async #navigate(
    ctx: HandlerContext,
    wait: WaitUntil,
    trigger: () => Promise<boolean>,
    startGraceMs?: number,
  ): Promise<NavigationOutcome> {
    const armed: LoadState | undefined =
      wait !== 'none' ? wait : startGraceMs !== undefined ? 'domcontentloaded' : undefined;
    const pending =
      armed === undefined ? undefined : this.navigation.expect(ctx.tabId, armed, ctx.remainingMs());
    let navigated: boolean;
    let warning: string | undefined;
    try {
      let navigates = await trigger();
      if (navigates && pending && startGraceMs !== undefined) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        navigates = await Promise.race([
          pending.started.then(() => true),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), startGraceMs);
          }),
        ]);
        clearTimeout(timer);
      }
      navigated = navigates;
      if (!navigates || wait === 'none') pending?.cancel();
      else {
        try {
          await pending?.done;
        } catch (error) {
          warning = domReadyTimeout(error)?.warning;
          if (warning === undefined) throw error;
        }
      }
    } catch (error) {
      pending?.cancel();
      throw error;
    }
    const httpStatus = navigated ? pending?.httpStatus() : undefined;
    return {
      tab: await this.api.tabs.get(ctx.tabId),
      navigated,
      ...(httpStatus === undefined ? {} : { httpStatus }),
      ...(warning === undefined ? {} : { warning }),
    };
  }

  /**
   * History navigation. `tabs.goBack/goForward` refuse to traverse entries that Chromium's history
   * intervention marks skippable (navigations made without a user gesture, i.e. by an agent), so when
   * they report "no page in history" the page's own history is used (Navigation API tells whether an
   * entry exists). Without any entry this is a no-op, as documented. Firefox resolves goBack/goForward
   * without an entry as a silent no-op, hence the start grace period.
   */
  async #history(ctx: HandlerContext, wait: WaitUntil, delta: -1 | 1) {
    const tabs = this.api.tabs;
    const outcome = await this.#navigate(
      ctx,
      wait,
      async () => {
        try {
          await (delta < 0 ? tabs.goBack(ctx.tabId) : tabs.goForward(ctx.tabId));
          return true;
        } catch (error) {
          if (!/history/i.test(errorMessage(error))) throw error;
        }
        return this.scripts.run(ctx.tabId, pageHistoryGo, [delta], { world: 'ISOLATED' });
      },
      HISTORY_START_GRACE_MS,
    );
    return navigationResult(ctx.tabId, outcome);
  }
}

interface NavigationOutcome {
  tab: Tab;
  /** False when nothing navigated (back/forward without a history entry). */
  navigated: boolean;
  /** HTTP status of the top-frame document response, when one was seen. */
  httpStatus?: number;
  /** The page's DOM is ready but it did not reach the wanted load state in time. */
  warning?: string;
}

/**
 * The one result shape of tab.navigate/back/forward/reload: `{tabId, url, title, status, navigated,
 * httpStatus?}`. A 404 page loads like any page: `httpStatus` is how the agent tells it is an error page.
 */
function navigationResult(tabId: number, outcome: NavigationOutcome, fallbackUrl = '') {
  const { tab, navigated, httpStatus, warning } = outcome;
  return {
    tabId,
    url: tab.url ?? fallbackUrl,
    title: tab.title ?? '',
    status: tab.status ?? 'complete',
    navigated,
    ...(httpStatus === undefined ? {} : { httpStatus }),
    ...(warning === undefined ? {} : { warning }),
  };
}

/** In-page history traversal; returns false when there is no entry in that direction. */
function pageHistoryGo(delta: number): boolean {
  const nav = (window as unknown as { navigation?: { canGoBack: boolean; canGoForward: boolean } })
    .navigation;
  if (nav && !(delta < 0 ? nav.canGoBack : nav.canGoForward)) return false;
  if (!nav && history.length < 2) return false;
  history.go(delta);
  return true;
}
