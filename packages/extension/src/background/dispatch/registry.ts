import { getCommand } from '@tabctl/protocol';
import type { Handler, HandlerModule } from './handler.js';

/** Method → handler lookup built from handler modules at startup. */
export class HandlerRegistry {
  readonly #handlers = new Map<string, Handler<unknown>>();

  constructor(modules: readonly HandlerModule[] = []) {
    for (const module of modules) this.register(module);
  }

  /** Adds a module's handlers. Rejects unknown methods, daemon-side methods and duplicates. */
  register(module: HandlerModule): this {
    for (const [method, handler] of Object.entries(module.handlers)) {
      const spec = getCommand(method);
      if (!spec) throw new Error(`Handler for unknown method "${method}".`);
      if (spec.executor !== 'extension')
        throw new Error(`"${method}" is executed by the daemon, not the extension.`);
      if (this.#handlers.has(method)) throw new Error(`Duplicate handler for "${method}".`);
      this.#handlers.set(method, handler as unknown as Handler<unknown>);
    }
    return this;
  }

  get(method: string): Handler<unknown> | undefined {
    return this.#handlers.get(method);
  }

  methods(): string[] {
    return [...this.#handlers.keys()];
  }
}
