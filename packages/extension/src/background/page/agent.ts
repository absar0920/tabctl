import { type ErrorCode, TabctlError } from '@tabctl/protocol';
import {
  AGENT_FILE,
  AGENT_KEY,
  AGENT_MISSING,
  AGENT_VERSION,
  type AgentArgs,
  type AgentOp,
  type AgentResponse,
  type AgentResult,
} from '../../page/protocol.js';
import type { BrowserApi } from '../browser/api.js';
import { scriptFailure } from '../drivers/scripts.js';
import type { TabAccess } from '../tabs/access.js';

/**
 * Calls operations of the page agent (`src/page`), injecting it on first use in each document. The
 * agent lives in the extension's isolated world of the tab's top frame, so it is immune to page
 * scripts and CSP, keeps element refs between calls, and is re-injected automatically after navigation.
 */
export interface PageAgent {
  call<K extends AgentOp>(tabId: number, op: K, args: AgentArgs<K>): Promise<AgentResult<K>>;
}

/** Injected shim: runs an op on the installed agent or reports that none is installed. */
function callAgent(key: string, version: string, missing: string, op: string, args: unknown): unknown {
  const agent = (
    globalThis as unknown as Record<string, { version?: string; run?(o: string, a: unknown): unknown }>
  )[key];
  if (!agent || agent.version !== version || typeof agent.run !== 'function') return missing;
  return agent.run(op, args);
}

export class ScriptingPageAgent implements PageAgent {
  constructor(
    private readonly api: BrowserApi,
    private readonly access: TabAccess,
  ) {}

  async call<K extends AgentOp>(tabId: number, op: K, args: AgentArgs<K>): Promise<AgentResult<K>> {
    let response = await this.#exec(tabId, op, args);
    if (response === AGENT_MISSING) {
      await this.#inject(tabId);
      response = await this.#exec(tabId, op, args);
      if (response === AGENT_MISSING)
        throw new TabctlError('E_INTERNAL', 'The tabctl page agent did not start in this page.');
    }
    const outcome = response as AgentResponse<AgentResult<K>> | undefined;
    if (!outcome) throw new TabctlError('E_NAVIGATION', 'The page went away while tabctl was working on it.');
    if (!outcome.ok) {
      const { code, message, hint, data } = outcome.error;
      throw new TabctlError(code as ErrorCode, message, {
        ...(hint ? { hint } : {}),
        ...(data !== undefined ? { data } : {}),
      });
    }
    return outcome.value;
  }

  #scripting() {
    const scripting = this.api.scripting;
    if (!scripting)
      throw new TabctlError('E_UNSUPPORTED', 'The scripting API is unavailable in this browser.');
    return scripting;
  }

  async #exec(tabId: number, op: string, args: unknown): Promise<unknown> {
    // Every agent call is a step of its own: stop when the tab left agent control or the user paused.
    this.access.assert(tabId);
    try {
      const [first] = await this.#scripting().executeScript({
        target: { tabId, frameIds: [0] },
        func: callAgent,
        args: [AGENT_KEY, AGENT_VERSION, AGENT_MISSING, op, args],
        world: 'ISOLATED',
        injectImmediately: true,
      });
      if (first?.error !== undefined) throw first.error;
      return first?.result;
    } catch (error) {
      throw scriptFailure(error);
    }
  }

  async #inject(tabId: number): Promise<void> {
    this.access.assert(tabId);
    try {
      await this.#scripting().executeScript({
        target: { tabId, frameIds: [0] },
        files: [AGENT_FILE],
        world: 'ISOLATED',
        injectImmediately: true,
      });
    } catch (error) {
      throw scriptFailure(error);
    }
  }
}
