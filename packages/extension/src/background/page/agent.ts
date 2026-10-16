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

/** Inject+call rounds before a missing agent is reported as a navigation. */
const INJECT_ATTEMPTS = 3;

export class ScriptingPageAgent implements PageAgent {
  constructor(
    private readonly api: BrowserApi,
    private readonly access: TabAccess,
  ) {}

  async call<K extends AgentOp>(tabId: number, op: K, args: AgentArgs<K>): Promise<AgentResult<K>> {
    let { result: response } = await this.#exec(tabId, op, args);
    // The agent installs itself synchronously, so a call right behind a successful inject only misses it
    // when the document was replaced in between (redirect chain, meta refresh, a navigation the previous
    // action started). That is a navigation, which wait loops retry; try a few times before saying so.
    for (let attempt = 0; response === AGENT_MISSING; attempt++) {
      if (attempt === INJECT_ATTEMPTS) {
        throw new TabctlError('E_NAVIGATION', 'The page changed while the tabctl page agent was starting.', {
          hint: 'Wait for the page to settle (`tabctl wait url …` or `tabctl tab wait`), then retry.',
        });
      }
      const injected = await this.#inject(tabId);
      const called = await this.#exec(tabId, op, args);
      response = called.result;
      if (response === AGENT_MISSING && injected !== undefined && injected === called.documentId) {
        throw new TabctlError('E_INTERNAL', 'The tabctl page agent did not start in this page.');
      }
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

  /** Runs the shim; `documentId` is the document it ran in, where the browser reports it (Chromium). */
  async #exec(tabId: number, op: string, args: unknown): Promise<{ result: unknown; documentId?: string }> {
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
      return first?.documentId === undefined
        ? { result: first?.result }
        : { result: first.result, documentId: first.documentId };
    } catch (error) {
      throw scriptFailure(error);
    }
  }

  /** Injects the agent; resolves to the document it went into, where the browser reports it. */
  async #inject(tabId: number): Promise<string | undefined> {
    this.access.assert(tabId);
    try {
      const [first] = await this.#scripting().executeScript({
        target: { tabId, frameIds: [0] },
        files: [AGENT_FILE],
        world: 'ISOLATED',
        injectImmediately: true,
      });
      return first?.documentId;
    } catch (error) {
      throw scriptFailure(error);
    }
  }
}
