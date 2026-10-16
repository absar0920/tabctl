import type { Logger } from '../shared/logger.js';
import type { ControlState } from './control.js';
import type { CdpSessions } from './drivers/cdp-sessions.js';

/** A service holding agent-installed state that keeps acting on pages after the command returned. */
export interface AgentEffects {
  /** Undoes every effect on every tab. Must not need agent access (the user just paused). */
  releaseAll(): Promise<void>;
}

/**
 * The kill switch's second half (SPEC §3). Rejecting new commands is not enough: the agent may have
 * left effects that keep acting on pages — init scripts re-run on every navigation, dialog policies
 * auto-accepting `confirm()`, request blocking, network/console capture (bodies included), emulation
 * overrides and geolocation grants, held debugger sessions. Pausing tears all of them down and
 * detaches the debugger; resuming does not restore them. In-flight commands are stopped by the
 * dispatcher and by {@link TabAccess} at their next page step.
 */
export class PauseTeardown {
  #unsubscribe: (() => void) | undefined;
  /** Teardowns run one after another (pause, resume, pause again while the first one runs). */
  #chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly control: ControlState,
    private readonly effects: readonly (AgentEffects | undefined)[],
    private readonly sessions: CdpSessions | undefined,
    private readonly logger: Logger,
  ) {}

  /** Subscribes to the switch; also tears down at once when starting paused (state from before a restart). */
  start(): void {
    this.#unsubscribe ??= this.control.onChange((paused) => {
      if (paused) void this.teardown();
    });
    if (this.control.isPaused()) void this.teardown();
  }

  /** Releases every agent effect, then detaches the debugger from every tab. */
  teardown(): Promise<void> {
    this.#chain = this.#chain.then(() => this.#teardown());
    return this.#chain;
  }

  dispose(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
  }

  async #teardown(): Promise<void> {
    await Promise.all(
      this.effects.map((effect) =>
        effect?.releaseAll().catch((error: unknown) => this.logger.warn('pause: releasing failed', error)),
      ),
    );
    await this.sessions
      ?.detachAll()
      .catch((error: unknown) => this.logger.warn('pause: detach failed', error));
    this.logger.info('agent control paused: agent effects removed');
  }
}
