/** Facts about the running daemon, filled in once the server is listening. */
export interface RuntimeInfo {
  readonly pid: number;
  readonly startedAt: number;
  host: string;
  port: number;
}

/** Lets commands (daemon.stop) ask the daemon to shut down without depending on it. */
export interface ShutdownController {
  /** Requests a graceful stop; runs after the current response has been flushed. */
  request(reason: string): void;
  onRequest(listener: (reason: string) => void): void;
}

export class DeferredShutdown implements ShutdownController {
  readonly #listeners: ((reason: string) => void)[] = [];

  request(reason: string): void {
    setImmediate(() => {
      for (const listener of this.#listeners) listener(reason);
    });
  }

  onRequest(listener: (reason: string) => void): void {
    this.#listeners.push(listener);
  }
}
