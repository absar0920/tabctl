import { AgentError } from './errors.js';
import { createOps } from './ops.js';
import { AGENT_KEY, AGENT_VERSION, type AgentErrorShape, type AgentResponse } from './protocol.js';
import { RefStore } from './refs.js';

/**
 * Page agent entry point (bundled to `page-agent.js`, injected into the isolated world of a document
 * once). Installs `globalThis[AGENT_KEY] = { version, run }`; re-injection is a no-op unless the
 * installed agent has another version.
 */

function toShape(error: unknown): AgentErrorShape {
  if (error instanceof AgentError) {
    const shape: AgentErrorShape = { code: error.code, message: error.message };
    if (error.hint) shape.hint = error.hint;
    if (error.data !== undefined) shape.data = error.data;
    return shape;
  }
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return { code: 'E_INTERNAL', message: `Page agent error: ${message}` };
}

function install(): void {
  const scope = globalThis as unknown as Record<string, { version?: string } | undefined>;
  if (scope[AGENT_KEY]?.version === AGENT_VERSION) return;
  const ops = createOps(new RefStore());
  const run = async (op: string, args: unknown): Promise<AgentResponse> => {
    const fn = (ops as unknown as Record<string, ((a: unknown) => unknown) | undefined>)[op];
    if (!fn) return { ok: false, error: { code: 'E_INTERNAL', message: `Unknown page agent op "${op}".` } };
    try {
      return { ok: true, value: await fn(args ?? {}) };
    } catch (error) {
      return { ok: false, error: toShape(error) };
    }
  };
  Object.defineProperty(scope, AGENT_KEY, {
    value: { version: AGENT_VERSION, run },
    configurable: true,
    enumerable: false,
    writable: true,
  });
}

install();
