import type { Token, TokenTypes } from './token.js';

/**
 * - `singleton`: one instance per container that owns the registration (created on first resolve).
 * - `scoped`: one instance per scope (the root container counts as a scope).
 * - `transient`: a new instance on every resolve.
 */
export type Lifetime = 'singleton' | 'scoped' | 'transient';

/** Read-only view of a container handed to factories. */
export interface Resolver {
  resolve<T>(token: Token<T>): T;
  tryResolve<T>(token: Token<T>): T | undefined;
  has(token: Token<unknown>): boolean;
}

/** Custom teardown, used instead of the instance's own dispose()/Symbol.(async)Dispose. */
export type Disposer<T> = (instance: T) => unknown;

export interface ValueProvider<T> {
  useValue: T;
  /**
   * Values are owned by the caller and are not disposed by default. `true` disposes the value with
   * its own dispose method; a function is used as a custom disposer.
   */
  dispose?: boolean | Disposer<T>;
}

export interface FactoryProvider<T> {
  useFactory: (resolver: Resolver) => T;
  /** Defaults to `singleton`. */
  lifetime?: Lifetime;
  /** `false` disables disposal; a function replaces the instance's own dispose method. */
  dispose?: false | Disposer<T>;
}

export interface ClassProvider<T, D extends readonly Token<unknown>[]> {
  useClass: new (...args: TokenTypes<D>) => T;
  /** Tokens resolved and passed to the constructor, in order. */
  deps?: D;
  /** Defaults to `singleton`. */
  lifetime?: Lifetime;
  dispose?: false | Disposer<T>;
}

export type Provider<T, D extends readonly Token<unknown>[] = readonly []> =
  | ValueProvider<T>
  | FactoryProvider<T>
  | ClassProvider<T, D>;
