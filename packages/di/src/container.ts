import { DIError, formatPath } from './errors.js';
import type { Disposer, Lifetime, Provider, Resolver } from './provider.js';
import type { Token } from './token.js';

type Create = (resolver: Resolver) => unknown;

interface Registration {
  readonly token: Token<unknown>;
  readonly owner: Container;
  readonly lifetime: Lifetime | 'value';
  readonly create: Create;
  readonly value: unknown;
  /** `undefined` = use the instance's own dispose method, `false` = never dispose. */
  readonly disposer: Disposer<unknown> | false | undefined;
}

/** Per-resolve bookkeeping. The stack array is shared by the whole resolution for cheap cycle checks. */
interface Context {
  readonly stack: Token<unknown>[];
  /** Scope that receives scoped and transient instances. */
  readonly scope: Container;
  /** Set while building a singleton: scoped services cannot be captured by it. */
  readonly singleton: Token<unknown> | undefined;
}

interface Tracked {
  readonly instance: unknown;
  readonly disposer: Disposer<unknown> | undefined;
}

const ASYNC_DISPOSE: symbol | undefined =
  typeof Symbol.asyncDispose === 'symbol' ? Symbol.asyncDispose : undefined;
const SYNC_DISPOSE: symbol | undefined = typeof Symbol.dispose === 'symbol' ? Symbol.dispose : undefined;

/** Finds the teardown function of an instance: asyncDispose, then dispose symbol, then dispose(). */
function ownDisposer(instance: unknown): (() => unknown) | undefined {
  if (instance === null || (typeof instance !== 'object' && typeof instance !== 'function')) return undefined;
  const obj = instance as Record<PropertyKey, unknown>;
  for (const key of [ASYNC_DISPOSE, SYNC_DISPOSE, 'dispose'] as const) {
    if (key === undefined) continue;
    const fn = obj[key];
    if (typeof fn === 'function') return () => (fn as () => unknown).call(instance);
  }
  return undefined;
}

function isToken(value: unknown): value is Token<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Token<unknown>).key === 'symbol' &&
    typeof (value as Token<unknown>).name === 'string'
  );
}

/**
 * Typed dependency-injection container. Registrations are inherited by child scopes created with
 * {@link Container.createScope}; a scope may register or override providers locally.
 */
export class Container implements Resolver, AsyncDisposable {
  readonly #parent: Container | undefined;
  readonly #registrations = new Map<symbol, Registration>();
  /** Cached singleton/scoped instances, keyed by registration so overrides never see stale instances. */
  readonly #instances = new Map<Registration, unknown>();
  readonly #tracked: Tracked[] = [];
  readonly #children = new Set<Container>();
  #disposal: Promise<void> | undefined;

  constructor(parent?: Container) {
    this.#parent = parent;
  }

  /** True once {@link dispose} has been called. */
  get disposed(): boolean {
    return this.#disposal !== undefined;
  }

  /** Registers a provider. Throws if the token already has a provider in this container. */
  register<T>(token: Token<T>, provider: Provider<T>): this;
  register<T, const D extends readonly Token<unknown>[]>(token: Token<T>, provider: Provider<T, D>): this;
  register(token: Token<unknown>, provider: Provider<unknown, readonly Token<unknown>[]>): this {
    this.#assertAlive();
    if (this.#registrations.has(token.key)) {
      throw new DIError(
        'duplicate-provider',
        `Token "${token.name}" is already registered in this container`,
      );
    }
    this.#set(token, provider);
    return this;
  }

  /**
   * Replaces (or adds) the provider for a token in this container and drops its cached instance.
   * Intended for tests that swap real services for fakes.
   */
  override<T>(token: Token<T>, provider: Provider<T>): this;
  override<T, const D extends readonly Token<unknown>[]>(token: Token<T>, provider: Provider<T, D>): this;
  override(token: Token<unknown>, provider: Provider<unknown, readonly Token<unknown>[]>): this {
    this.#assertAlive();
    const previous = this.#registrations.get(token.key);
    if (previous) this.#instances.delete(previous);
    this.#set(token, provider);
    return this;
  }

  /** True if the token has a provider in this container or one of its ancestors. */
  has(token: Token<unknown>): boolean {
    return this.#lookup(token) !== undefined;
  }

  resolve<T>(token: Token<T>): T {
    return this.#resolve(token, { stack: [], scope: this, singleton: undefined }) as T;
  }

  /** Like {@link resolve} but returns `undefined` when the token itself has no provider. */
  tryResolve<T>(token: Token<T>): T | undefined {
    if (!this.has(token)) return undefined;
    return this.resolve(token);
  }

  /** Creates a child scope. Scoped services get one instance per scope. */
  createScope(): Container {
    this.#assertAlive();
    const child = new Container(this);
    this.#children.add(child);
    return child;
  }

  /**
   * Disposes child scopes, then every instance this container created, in reverse creation order.
   * Idempotent. Errors are collected and rethrown together as an AggregateError.
   */
  dispose(): Promise<void> {
    this.#disposal ??= this.#runDisposal();
    return this.#disposal;
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.dispose();
  }

  async #runDisposal(): Promise<void> {
    const errors: unknown[] = [];
    for (const child of [...this.#children].reverse()) {
      try {
        await child.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    for (let i = this.#tracked.length - 1; i >= 0; i--) {
      const { instance, disposer } = this.#tracked[i] as Tracked;
      try {
        if (disposer) await disposer(instance);
        else await ownDisposer(instance)?.();
      } catch (error) {
        errors.push(error);
      }
    }
    this.#tracked.length = 0;
    this.#instances.clear();
    if (this.#parent) this.#parent.#children.delete(this);
    if (errors.length > 0)
      throw new AggregateError(errors, `${errors.length} error(s) while disposing container`);
  }

  #assertAlive(): void {
    if (this.#disposal) throw new DIError('disposed', 'Container has been disposed');
  }

  #set(token: Token<unknown>, provider: Provider<unknown, readonly Token<unknown>[]>): void {
    if (!isToken(token))
      throw new DIError('invalid-provider', 'register() expects a token created with token()');
    const reg = this.#normalize(token, provider);
    this.#registrations.set(token.key, reg);
    if (reg.lifetime === 'value' && reg.disposer !== false) {
      this.#tracked.push({ instance: reg.value, disposer: reg.disposer });
    }
  }

  #normalize(token: Token<unknown>, provider: Provider<unknown, readonly Token<unknown>[]>): Registration {
    const p = provider as Partial<Record<'useValue' | 'useFactory' | 'useClass', unknown>> & {
      deps?: unknown;
      lifetime?: unknown;
      dispose?: unknown;
    };
    const kinds = (['useValue', 'useFactory', 'useClass'] as const).filter((k) => k in p);
    if (kinds.length !== 1) {
      throw new DIError(
        'invalid-provider',
        `Provider for "${token.name}" must have exactly one of useValue, useFactory, useClass`,
      );
    }
    const lifetime = p.lifetime ?? 'singleton';
    if (lifetime !== 'singleton' && lifetime !== 'scoped' && lifetime !== 'transient') {
      throw new DIError('invalid-provider', `Invalid lifetime "${String(lifetime)}" for "${token.name}"`);
    }
    if (kinds[0] === 'useValue') {
      const dispose = p.dispose;
      const disposer =
        typeof dispose === 'function' ? (dispose as Disposer<unknown>) : dispose === true ? undefined : false;
      return { token, owner: this, lifetime: 'value', create: () => p.useValue, value: p.useValue, disposer };
    }
    const disposer =
      p.dispose === false
        ? false
        : typeof p.dispose === 'function'
          ? (p.dispose as Disposer<unknown>)
          : undefined;
    let create: Create;
    if (kinds[0] === 'useFactory') {
      if (typeof p.useFactory !== 'function') {
        throw new DIError('invalid-provider', `useFactory for "${token.name}" must be a function`);
      }
      create = p.useFactory as Create;
    } else {
      const Ctor = p.useClass as new (...args: unknown[]) => unknown;
      if (typeof Ctor !== 'function') {
        throw new DIError('invalid-provider', `useClass for "${token.name}" must be a class`);
      }
      const deps = (p.deps ?? []) as unknown[];
      if (!Array.isArray(deps) || !deps.every(isToken)) {
        throw new DIError('invalid-provider', `deps for "${token.name}" must be an array of tokens`);
      }
      create =
        deps.length === 0
          ? () => new Ctor()
          : (r) => {
              const args = new Array<unknown>(deps.length);
              for (let i = 0; i < deps.length; i++) args[i] = r.resolve(deps[i] as Token<unknown>);
              return new Ctor(...args);
            };
    }
    return { token, owner: this, lifetime, create, value: undefined, disposer };
  }

  #lookup(token: Token<unknown>): Registration | undefined {
    for (let c: Container | undefined = this; c; c = c.#parent) {
      const reg = c.#registrations.get(token.key);
      if (reg) return reg;
    }
    return undefined;
  }

  #resolve(token: Token<unknown>, ctx: Context): unknown {
    ctx.scope.#assertAlive();
    const reg = ctx.scope.#lookup(token);
    if (!reg) {
      throw new DIError('missing-provider', `No provider for "${token.name}"`, formatPath(ctx.stack, token));
    }
    switch (reg.lifetime) {
      case 'value':
        return reg.value;
      case 'singleton': {
        const owner = reg.owner;
        if (owner.#instances.has(reg)) return owner.#instances.get(reg);
        const instance = this.#build(reg, ctx, { stack: ctx.stack, scope: owner, singleton: token });
        owner.#instances.set(reg, instance);
        return instance;
      }
      case 'scoped': {
        if (ctx.singleton) {
          throw new DIError(
            'captive-dependency',
            `Singleton "${ctx.singleton.name}" cannot depend on scoped "${token.name}"`,
            formatPath(ctx.stack, token),
          );
        }
        const scope = ctx.scope;
        if (scope.#instances.has(reg)) return scope.#instances.get(reg);
        const instance = this.#build(reg, ctx, ctx);
        scope.#instances.set(reg, instance);
        return instance;
      }
      case 'transient':
        return this.#build(reg, ctx, ctx);
    }
  }

  /** Runs the provider with cycle detection and records the instance for disposal. */
  #build(reg: Registration, outer: Context, inner: Context): unknown {
    const { stack } = outer;
    if (stack.includes(reg.token)) {
      const start = stack.indexOf(reg.token);
      throw new DIError(
        'circular-dependency',
        `Circular dependency detected: ${formatPath(stack.slice(start), reg.token).join(' -> ')}`,
        formatPath(stack, reg.token),
      );
    }
    stack.push(reg.token);
    let instance: unknown;
    try {
      instance = reg.create(this.#resolverFor(inner));
    } finally {
      stack.pop();
    }
    if (reg.disposer !== false && (reg.disposer || ownDisposer(instance))) {
      inner.scope.#tracked.push({ instance, disposer: reg.disposer });
    }
    return instance;
  }

  #resolverFor(ctx: Context): Resolver {
    const scope = ctx.scope;
    return {
      resolve: <T>(t: Token<T>) => this.#resolve(t, ctx) as T,
      tryResolve: <T>(t: Token<T>) => (scope.has(t) ? (this.#resolve(t, ctx) as T) : undefined),
      has: (t) => scope.has(t),
    };
  }
}
