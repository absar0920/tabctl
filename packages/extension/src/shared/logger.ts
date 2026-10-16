export interface Logger {
  debug(message: string, ...data: unknown[]): void;
  info(message: string, ...data: unknown[]): void;
  warn(message: string, ...data: unknown[]): void;
  error(message: string, ...data: unknown[]): void;
}

/** Console logger with a `[tabctl]` prefix; debug output is off unless enabled. */
export class ConsoleLogger implements Logger {
  constructor(private readonly verbose = false) {}

  debug(message: string, ...data: unknown[]): void {
    if (this.verbose) console.debug(`[tabctl] ${message}`, ...data);
  }
  info(message: string, ...data: unknown[]): void {
    console.info(`[tabctl] ${message}`, ...data);
  }
  warn(message: string, ...data: unknown[]): void {
    console.warn(`[tabctl] ${message}`, ...data);
  }
  error(message: string, ...data: unknown[]): void {
    console.error(`[tabctl] ${message}`, ...data);
  }
}
