import { TabctlError } from '@tabctl/protocol';
import type { BrowserApi, DeclarativeNetRequestApi, DnrRule } from '../browser/api.js';
import type { GroupProvider } from '../groups/provider.js';

/**
 * Request blocking with declarativeNetRequest *session* rules scoped to one tab (`condition.tabIds`).
 * The browser's rule list is the source of truth, so blocking survives service-worker restarts
 * without extra state. Planning is pure (unit-tested); the service applies the plan.
 */

export const blockedPatterns = (rules: readonly DnrRule[], tabId: number): string[] =>
  rules
    .filter(
      (r) => r.action.type === 'block' && r.condition.tabIds?.length === 1 && r.condition.tabIds[0] === tabId,
    )
    .map((r) => r.condition.urlFilter ?? '')
    .filter(Boolean);

export function planBlock(rules: readonly DnrRule[], tabId: number, patterns: readonly string[]): DnrRule[] {
  const existing = new Set(blockedPatterns(rules, tabId));
  let nextId = rules.reduce((max, r) => Math.max(max, r.id), 0) + 1;
  const add: DnrRule[] = [];
  for (const urlFilter of new Set(patterns)) {
    if (existing.has(urlFilter)) continue;
    add.push({
      id: nextId++,
      priority: 1,
      action: { type: 'block' },
      condition: { urlFilter, tabIds: [tabId] },
    });
  }
  return add;
}

export function planUnblock(
  rules: readonly DnrRule[],
  tabId: number,
  patterns?: readonly string[],
): number[] {
  const wanted = patterns && patterns.length > 0 ? new Set(patterns) : undefined;
  return rules
    .filter(
      (r) =>
        r.action.type === 'block' &&
        r.condition.tabIds?.length === 1 &&
        r.condition.tabIds[0] === tabId &&
        (!wanted || wanted.has(r.condition.urlFilter ?? '')),
    )
    .map((r) => r.id);
}

export class RequestBlocker {
  constructor(
    private readonly api: BrowserApi,
    groups: GroupProvider,
  ) {
    groups.onEvent((event) => {
      if (event.type === 'tab.removed' && this.api.declarativeNetRequest)
        void this.unblock(event.tabId).catch(() => undefined);
    });
  }

  #dnr(): DeclarativeNetRequestApi {
    const dnr = this.api.declarativeNetRequest;
    if (!dnr) throw new TabctlError('E_UNSUPPORTED', 'declarativeNetRequest is unavailable in this browser.');
    return dnr;
  }

  async block(tabId: number, patterns: readonly string[]): Promise<{ blocked: string[] }> {
    const dnr = this.#dnr();
    const addRules = planBlock(await dnr.getSessionRules(), tabId, patterns);
    if (addRules.length > 0) {
      try {
        await dnr.updateSessionRules({ addRules });
      } catch (error) {
        throw new TabctlError('E_INVALID_PARAMS', `Invalid block pattern: ${(error as Error).message}`, {
          hint: 'Use urlFilter syntax: "||example.com^", "*.mp4", "/ads/".',
        });
      }
    }
    return { blocked: blockedPatterns(await dnr.getSessionRules(), tabId) };
  }

  /** Removes every tab-scoped block rule (pause). */
  async releaseAll(): Promise<void> {
    const dnr = this.api.declarativeNetRequest;
    if (!dnr) return;
    const removeRuleIds = (await dnr.getSessionRules())
      .filter((r) => r.action.type === 'block' && (r.condition.tabIds?.length ?? 0) > 0)
      .map((r) => r.id);
    if (removeRuleIds.length > 0) await dnr.updateSessionRules({ removeRuleIds });
  }

  async unblock(tabId: number, patterns?: readonly string[]): Promise<{ blocked: string[] }> {
    const dnr = this.#dnr();
    const removeRuleIds = planUnblock(await dnr.getSessionRules(), tabId, patterns);
    if (removeRuleIds.length > 0) await dnr.updateSessionRules({ removeRuleIds });
    return { blocked: blockedPatterns(await dnr.getSessionRules(), tabId) };
  }
}
