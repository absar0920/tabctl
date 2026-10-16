import { PROTOCOL_VERSION, TABCTL_VERSION, TabctlError } from '@tabctl/protocol';
import type { ExtensionSession } from '../connection.js';
import type { EventBus } from '../events.js';
import type { InstanceRegistry } from '../instances.js';
import type { RuntimeInfo, ShutdownController } from '../runtime.js';
import type { DaemonHandler, HandlerModule } from './types.js';

const instanceView = (s: ExtensionSession, isDefault: boolean) => ({
  ...s.info,
  default: isDefault,
  connectedAt: new Date(s.connectedAt).toISOString(),
});

/** daemon.*, browser.* and events.subscribe. */
export class DaemonHandlers implements HandlerModule {
  readonly #runtime: RuntimeInfo;
  readonly #instances: InstanceRegistry;
  readonly #events: EventBus;
  readonly #shutdown: ShutdownController;

  constructor(
    runtime: RuntimeInfo,
    instances: InstanceRegistry,
    events: EventBus,
    shutdown: ShutdownController,
  ) {
    this.#runtime = runtime;
    this.#instances = instances;
    this.#events = events;
    this.#shutdown = shutdown;
  }

  handlers(): Record<string, DaemonHandler> {
    return {
      'daemon.status': () => {
        const status: Record<string, unknown> = {
          version: TABCTL_VERSION,
          protocol: PROTOCOL_VERSION,
          pid: this.#runtime.pid,
          uptimeMs: Date.now() - this.#runtime.startedAt,
          host: this.#runtime.host,
          port: this.#runtime.port,
          instances: this.#instances.list().map((s) => s.info),
        };
        const pinned = this.#instances.pinned();
        if (pinned !== undefined) status.defaultInstance = pinned;
        return status;
      },
      'daemon.stop': (_params, ctx) => {
        if (ctx.inBatch) throw new TabctlError('E_BAD_REQUEST', 'daemon.stop cannot run inside a batch');
        this.#shutdown.request('daemon.stop');
        return { stopping: true, pid: this.#runtime.pid };
      },
      'browser.list': () => {
        const current = this.#instances.defaultInstance();
        return { instances: this.#instances.list().map((s) => instanceView(s, s === current)) };
      },
      'browser.use': async ({ selector }: { selector: string }) => {
        if (selector.toLowerCase() === 'auto') {
          await this.#instances.pin(undefined);
          return { default: null };
        }
        // Must resolve unambiguously now; the selector itself is persisted so a label pin
        // survives extension reinstalls (new instanceId).
        const instance = this.#instances.select(selector);
        await this.#instances.pin(selector);
        return { default: selector, instance: instance.info };
      },
      'events.subscribe': ({ events }: { events?: string[] }, ctx) => {
        if (!ctx.session || ctx.inBatch) {
          throw new TabctlError(
            'E_BAD_REQUEST',
            'events.subscribe must be sent directly on a client connection',
          );
        }
        const instanceId =
          ctx.target === undefined ? undefined : this.#instances.select(ctx.target).info.instanceId;
        const patterns = events ?? [];
        this.#events.subscribe(ctx.session, { patterns, instanceId });
        return instanceId === undefined
          ? { subscribed: patterns.length === 0 ? ['*'] : patterns }
          : { subscribed: patterns.length === 0 ? ['*'] : patterns, instanceId };
      },
    };
  }
}
