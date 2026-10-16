import { describe, expect, it } from 'vitest';
import type { BrowserApi, InjectionResult } from '../src/background/browser/api.js';
import { ScriptingPageAgent } from '../src/background/page/agent.js';
import { AGENT_MISSING } from '../src/page/protocol.js';
import { allowAllTabs } from './fakes/helpers.js';

type Injection = { files?: string[]; func?: unknown };

/** A scripting API whose page agent call answers from a script of per-call results. */
function agentWith(answers: (() => { result: unknown; documentId?: string })[]) {
  const calls: string[] = [];
  let docId = 0;
  const api = {
    scripting: {
      executeScript: async (inj: Injection): Promise<InjectionResult[]> => {
        if (inj.files) {
          calls.push('inject');
          return [{ frameId: 0, documentId: `doc-${++docId}` }];
        }
        calls.push('call');
        const next = answers.shift();
        if (!next) throw new Error('unexpected call');
        const { result, documentId } = next();
        return [{ frameId: 0, result, ...(documentId ? { documentId } : {}) }];
      },
    },
  } as unknown as BrowserApi;
  return {
    agent: new ScriptingPageAgent(api, allowAllTabs),
    calls,
    doc: () => `doc-${docId}`,
  };
}

const ok = (value: unknown) => ({ result: { ok: true, value } });
const missing = () => ({ result: AGENT_MISSING });

describe('ScriptingPageAgent', () => {
  it('injects the agent once when a document has none', async () => {
    const { agent, calls } = agentWith([missing, () => ok({ url: 'x' })]);
    await expect(agent.call(1, 'info', {} as never)).resolves.toEqual({ url: 'x' });
    expect(calls).toEqual(['call', 'inject', 'call']);
  });

  it('re-injects when the document was replaced between inject and call', async () => {
    const { agent, calls } = agentWith([missing, missing, () => ok(42)]);
    await expect(agent.call(1, 'info', {} as never)).resolves.toBe(42);
    expect(calls).toEqual(['call', 'inject', 'call', 'inject', 'call']);
  });

  it('reports an agent that keeps missing as a navigation (retried by wait loops)', async () => {
    const { agent, calls } = agentWith([missing, missing, missing, missing]);
    await expect(agent.call(1, 'info', {} as never)).rejects.toMatchObject({ code: 'E_NAVIGATION' });
    expect(calls.filter((c) => c === 'inject')).toHaveLength(3);
  });

  it('keeps E_INTERNAL for a missing agent in the very document it was injected into', async () => {
    const answers: (() => { result: unknown; documentId?: string })[] = [missing];
    const h = agentWith(answers);
    // The call right behind the inject runs in the document the inject reported.
    answers.push(() => ({ result: AGENT_MISSING, documentId: h.doc() }));
    await expect(h.agent.call(1, 'info', {} as never)).rejects.toMatchObject({ code: 'E_INTERNAL' });
    expect(h.calls).toEqual(['call', 'inject', 'call']);
  });
});
