import { Emitter } from '../shared/emitter.js';
import type { StorageArea } from './browser/api.js';

export const PAUSED_KEY = 'paused';

/** The user's kill switch ("Pause agent control" in the popup). Persisted across restarts. */
export interface ControlState {
  load(): Promise<void>;
  isPaused(): boolean;
  setPaused(paused: boolean): Promise<void>;
  onChange(listener: (paused: boolean) => void): () => void;
}

export class StoredControlState implements ControlState {
  #paused = false;
  readonly #changes = new Emitter<boolean>();

  constructor(private readonly area: StorageArea) {}

  async load(): Promise<void> {
    this.#paused = (await this.area.get(PAUSED_KEY))[PAUSED_KEY] === true;
  }

  isPaused(): boolean {
    return this.#paused;
  }

  async setPaused(paused: boolean): Promise<void> {
    if (paused === this.#paused) return;
    this.#paused = paused;
    this.#changes.emit(paused);
    await this.area.set({ [PAUSED_KEY]: paused });
  }

  onChange(listener: (paused: boolean) => void): () => void {
    return this.#changes.on(listener);
  }
}
