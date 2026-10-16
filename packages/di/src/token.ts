/**
 * A typed, unique key for a service. The phantom `__type` field carries the service type at
 * compile time only; tokens are compared by identity, so two tokens with the same name are distinct.
 */
export interface Token<T> {
  readonly name: string;
  readonly key: symbol;
  /** Phantom marker, never set at runtime. */
  readonly __type?: T;
}

/** The service type a token stands for. */
export type TokenType<K> = K extends Token<infer T> ? T : never;

/** Maps a tuple of tokens to the tuple of their service types (used to type `useClass` deps). */
export type TokenTypes<D extends readonly Token<unknown>[]> = { -readonly [I in keyof D]: TokenType<D[I]> };

/** Creates a new unique token. `name` is used in error messages only. */
export function token<T>(name: string): Token<T> {
  return Object.freeze({ name, key: Symbol(name) });
}
