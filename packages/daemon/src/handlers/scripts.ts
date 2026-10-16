import type { ScriptLibrary } from '../scripts.js';
import type { DaemonHandler, HandlerModule } from './types.js';

/** script.* — the on-disk library; `script.exec` runs through `js.run` in the target tab. */
export class ScriptHandlers implements HandlerModule {
  readonly #library: ScriptLibrary;

  constructor(library: ScriptLibrary) {
    this.#library = library;
  }

  handlers(): Record<string, DaemonHandler> {
    return {
      'script.save': ({ name, code, description }: { name: string; code: string; description?: string }) =>
        this.#library.save(name, code, description),
      'script.list': async () => ({ scripts: await this.#library.list() }),
      'script.get': ({ name }: { name: string }) => this.#library.get(name),
      'script.delete': async ({ name }: { name: string }) => {
        await this.#library.delete(name);
        return { deleted: true };
      },
      'script.exec': async (
        { name, args, world, tab }: { name: string; args?: unknown[]; world: string; tab?: number },
        ctx,
      ) => {
        const { code } = await this.#library.get(name);
        const params: Record<string, unknown> = { code, world };
        if (args !== undefined) params.args = args;
        if (tab !== undefined) params.tab = tab;
        return ctx.call('js.run', params);
      },
    };
  }
}
