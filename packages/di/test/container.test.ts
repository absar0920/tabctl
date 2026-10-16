import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { Container, DIError, type Resolver, token } from '../src/index.js';

interface Logger {
  log(msg: string): void;
}
class MemoryLogger implements Logger {
  readonly lines: string[] = [];
  log(msg: string): void {
    this.lines.push(msg);
  }
}
const LOGGER = token<Logger>('Logger');
const CONFIG = token<{ port: number }>('Config');

class Server {
  constructor(
    readonly logger: Logger,
    readonly config: { port: number },
  ) {}
}
const SERVER = token<Server>('Server');

describe('token', () => {
  it('is unique by identity even with the same name', () => {
    const a = token<number>('X');
    const b = token<number>('X');
    expect(a).not.toBe(b);
    const c = new Container().register(a, { useValue: 1 }).register(b, { useValue: 2 });
    expect(c.resolve(a)).toBe(1);
    expect(c.resolve(b)).toBe(2);
  });
});

describe('Container registration kinds', () => {
  it('resolves values, factories and classes with typed deps', () => {
    const c = new Container();
    c.register(CONFIG, { useValue: { port: 1 } });
    c.register(LOGGER, { useFactory: () => new MemoryLogger() });
    c.register(SERVER, { useClass: Server, deps: [LOGGER, CONFIG] });
    const server = c.resolve(SERVER);
    expectTypeOf(server).toEqualTypeOf<Server>();
    expect(server.config.port).toBe(1);
    expect(server.logger).toBeInstanceOf(MemoryLogger);
    expect(server.logger).toBe(c.resolve(LOGGER));
  });

  it('rejects deps whose types do not match the constructor (compile time)', () => {
    const c = new Container();
    // @ts-expect-error CONFIG and LOGGER are in the wrong order
    c.register(SERVER, { useClass: Server, deps: [CONFIG, LOGGER] });
    // @ts-expect-error missing deps for a constructor that needs arguments
    c.register(token<Server>('S2'), { useClass: Server });
    expect(c.has(SERVER)).toBe(true);
  });

  it('passes a resolver to factories', () => {
    const c = new Container();
    c.register(CONFIG, { useValue: { port: 7 } });
    c.register(SERVER, { useFactory: (r) => new Server(new MemoryLogger(), r.resolve(CONFIG)) });
    expect(c.resolve(SERVER).config.port).toBe(7);
  });

  it('rejects malformed providers', () => {
    const c = new Container();
    expect(() => c.register(LOGGER, {} as never)).toThrow(/exactly one of/);
    expect(() =>
      c.register(LOGGER, { useValue: new MemoryLogger(), useFactory: () => new MemoryLogger() } as never),
    ).toThrow(DIError);
    expect(() =>
      c.register(LOGGER, { useFactory: () => new MemoryLogger(), lifetime: 'forever' as never }),
    ).toThrow(/Invalid lifetime/);
    expect(() => c.register(SERVER, { useClass: Server, deps: ['nope'] as never })).toThrow(
      /array of tokens/,
    );
    expect(() => c.register({ name: 'fake' } as never, { useValue: 1 })).toThrow(/token\(\)/);
  });

  it('throws on duplicate registration but allows override', () => {
    const c = new Container().register(CONFIG, { useValue: { port: 1 } });
    expect(() => c.register(CONFIG, { useValue: { port: 2 } })).toThrowError(
      expect.objectContaining({ kind: 'duplicate-provider' }),
    );
    c.override(CONFIG, { useValue: { port: 2 } });
    expect(c.resolve(CONFIG).port).toBe(2);
  });
});

describe('lifetimes', () => {
  const make = (lifetime: 'singleton' | 'scoped' | 'transient') => {
    const factory = vi.fn(() => ({}));
    const T = token<object>(`T-${lifetime}`);
    const c = new Container().register(T, { useFactory: factory, lifetime });
    return { c, T, factory };
  };

  it('singleton (default) is created once and shared with scopes', () => {
    const factory = vi.fn(() => ({}));
    const T = token<object>('T');
    const c = new Container().register(T, { useFactory: factory });
    const s = c.createScope();
    expect(c.resolve(T)).toBe(s.resolve(T));
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('transient is created on every resolve', () => {
    const { c, T, factory } = make('transient');
    expect(c.resolve(T)).not.toBe(c.resolve(T));
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('scoped is one per scope', () => {
    const { c, T } = make('scoped');
    const a = c.createScope();
    const b = c.createScope();
    expect(a.resolve(T)).toBe(a.resolve(T));
    expect(a.resolve(T)).not.toBe(b.resolve(T));
    expect(c.resolve(T)).not.toBe(a.resolve(T));
  });

  it('singletons resolve their deps from the owning container, not the requesting scope', () => {
    const NAME = token<string>('Name');
    const GREETING = token<string>('Greeting');
    const c = new Container()
      .register(NAME, { useValue: 'root' })
      .register(GREETING, { useFactory: (r) => `hi ${r.resolve(NAME)}` });
    const scope = c.createScope().register(NAME, { useValue: 'scope' });
    expect(scope.resolve(NAME)).toBe('scope');
    expect(scope.resolve(GREETING)).toBe('hi root');
  });

  it('scopes can register local providers invisible to the parent', () => {
    const REQ = token<{ id: number }>('Request');
    const c = new Container();
    const scope = c.createScope().register(REQ, { useValue: { id: 1 } });
    expect(scope.resolve(REQ).id).toBe(1);
    expect(c.has(REQ)).toBe(false);
    expect(c.tryResolve(REQ)).toBeUndefined();
  });

  it('rejects singletons capturing scoped services, even through transients', () => {
    const SCOPED = token<object>('Scoped');
    const MID = token<object>('Mid');
    const SINGLE = token<object>('Single');
    const c = new Container()
      .register(SCOPED, { useFactory: () => ({}), lifetime: 'scoped' })
      .register(MID, { useFactory: (r) => ({ s: r.resolve(SCOPED) }), lifetime: 'transient' })
      .register(SINGLE, { useFactory: (r) => ({ m: r.resolve(MID) }) });
    expect(() => c.createScope().resolve(SINGLE)).toThrowError(
      expect.objectContaining({
        kind: 'captive-dependency',
        message: expect.stringContaining('Single -> Mid -> Scoped'),
      }),
    );
  });

  it('scoped services may depend on singletons and scoped services', () => {
    const SINGLE = token<object>('Single');
    const A = token<{ s: object }>('A');
    const B = token<{ a: { s: object } }>('B');
    const c = new Container()
      .register(SINGLE, { useFactory: () => ({}) })
      .register(A, { useFactory: (r) => ({ s: r.resolve(SINGLE) }), lifetime: 'scoped' })
      .register(B, { useFactory: (r) => ({ a: r.resolve(A) }), lifetime: 'scoped' });
    const scope = c.createScope();
    expect(scope.resolve(B).a).toBe(scope.resolve(A));
    expect(scope.resolve(A).s).toBe(c.resolve(SINGLE));
  });
});

describe('resolve errors', () => {
  it('reports missing providers with the resolution path', () => {
    const c = new Container().register(SERVER, { useClass: Server, deps: [LOGGER, CONFIG] });
    expect(() => c.resolve(SERVER)).toThrowError(
      expect.objectContaining({
        kind: 'missing-provider',
        path: ['Server', 'Logger'],
        message: 'No provider for "Logger" (resolution path: Server -> Logger)',
      }),
    );
  });

  it('tryResolve returns undefined only when the token itself is missing', () => {
    const c = new Container().register(SERVER, { useClass: Server, deps: [LOGGER, CONFIG] });
    expect(c.tryResolve(LOGGER)).toBeUndefined();
    expect(() => c.tryResolve(SERVER)).toThrow(DIError);
  });

  it('detects cycles and reports a readable path', () => {
    const A = token<unknown>('A');
    const B = token<unknown>('B');
    const C = token<unknown>('C');
    const ROOT = token<unknown>('Root');
    const c = new Container()
      .register(ROOT, { useFactory: (r) => r.resolve(A), lifetime: 'transient' })
      .register(A, { useFactory: (r) => r.resolve(B), lifetime: 'transient' })
      .register(B, { useFactory: (r) => r.resolve(C), lifetime: 'transient' })
      .register(C, { useFactory: (r) => r.resolve(A), lifetime: 'scoped' });
    let error: unknown;
    try {
      c.createScope().resolve(ROOT);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(DIError);
    expect((error as DIError).kind).toBe('circular-dependency');
    expect((error as DIError).message).toContain('Circular dependency detected: A -> B -> C -> A');
    expect((error as DIError).path).toEqual(['Root', 'A', 'B', 'C', 'A']);
  });

  it('detects cycles between singletons', () => {
    const A = token<unknown>('A');
    const B = token<unknown>('B');
    const c = new Container()
      .register(A, { useFactory: (r) => r.resolve(B) })
      .register(B, { useFactory: (r) => r.resolve(A) });
    expect(() => c.resolve(A)).toThrowError(expect.objectContaining({ kind: 'circular-dependency' }));
    expect(() => c.resolve(B)).toThrow('B -> A -> B');
  });

  it('detects self-dependency through tryResolve in factories', () => {
    const A = token<unknown>('A');
    const c = new Container().register(A, { useFactory: (r) => r.tryResolve(A) });
    expect(() => c.resolve(A)).toThrow(/A -> A/);
  });

  it('recovers after a failed resolve (stack is unwound)', () => {
    const A = token<number>('A');
    let fail = true;
    const c = new Container().register(A, {
      useFactory: () => {
        if (fail) throw new Error('boom');
        return 1;
      },
    });
    expect(() => c.resolve(A)).toThrow('boom');
    fail = false;
    expect(c.resolve(A)).toBe(1);
  });
});

describe('factory resolver', () => {
  it('exposes has/tryResolve relative to the resolving scope', () => {
    const OPT = token<string>('Optional');
    const PROBE = token<{ has: boolean; value: string | undefined }>('Probe');
    const c = new Container().register(PROBE, {
      useFactory: (r: Resolver) => ({ has: r.has(OPT), value: r.tryResolve(OPT) }),
      lifetime: 'scoped',
    });
    expect(c.createScope().resolve(PROBE)).toEqual({ has: false, value: undefined });
    expect(c.createScope().register(OPT, { useValue: 'x' }).resolve(PROBE)).toEqual({
      has: true,
      value: 'x',
    });
  });
});

describe('override', () => {
  it('drops the cached instance and affects later resolutions', () => {
    const c = new Container();
    c.register(LOGGER, { useClass: MemoryLogger });
    const first = c.resolve(LOGGER);
    const fake: Logger = { log: vi.fn() };
    c.override(LOGGER, { useValue: fake });
    expect(c.resolve(LOGGER)).toBe(fake);
    expect(first).not.toBe(fake);
  });

  it('can override in a child scope only', () => {
    const c = new Container().register(CONFIG, { useValue: { port: 1 } });
    const s = c.createScope().override(CONFIG, { useValue: { port: 2 } });
    expect(s.resolve(CONFIG).port).toBe(2);
    expect(c.resolve(CONFIG).port).toBe(1);
  });
});

describe('dispose', () => {
  class Res {
    constructor(
      readonly name: string,
      readonly log: string[],
    ) {}
  }

  it('disposes in reverse creation order using all dispose styles', async () => {
    const log: string[] = [];
    const A = token<object>('A');
    const B = token<object>('B');
    const C = token<object>('C');
    const D = token<object>('D');
    const c = new Container()
      .register(A, { useFactory: () => ({ dispose: () => log.push('A') }) })
      .register(B, {
        useFactory: (r) => {
          r.resolve(A);
          return { [Symbol.asyncDispose]: async () => void log.push('B') };
        },
      })
      .register(C, {
        useFactory: (r) => {
          r.resolve(B);
          return { [Symbol.dispose]: () => void log.push('C') };
        },
      })
      .register(D, { useFactory: () => ({ notDisposable: true }) });
    c.resolve(C);
    c.resolve(D);
    await c.dispose();
    expect(log).toEqual(['C', 'B', 'A']);
  });

  it('prefers asyncDispose over dispose()', async () => {
    const calls: string[] = [];
    const A = token<object>('A');
    const c = new Container().register(A, {
      useFactory: () => ({
        dispose: () => calls.push('dispose'),
        [Symbol.asyncDispose]: async () => void calls.push('async'),
      }),
    });
    c.resolve(A);
    await c.dispose();
    expect(calls).toEqual(['async']);
  });

  it('disposes child scopes first, and scoped/transient instances in their scope', async () => {
    const log: string[] = [];
    const S = token<object>('S');
    const SC = token<object>('SC');
    const TR = token<object>('TR');
    const c = new Container()
      .register(S, { useFactory: () => ({ dispose: () => log.push('singleton') }) })
      .register(SC, { useFactory: () => ({ dispose: () => log.push('scoped') }), lifetime: 'scoped' })
      .register(TR, { useFactory: () => ({ dispose: () => log.push('transient') }), lifetime: 'transient' });
    c.resolve(S);
    const scope = c.createScope();
    scope.resolve(SC);
    scope.resolve(TR);
    await scope.dispose();
    expect(log).toEqual(['transient', 'scoped']);
    const scope2 = c.createScope();
    scope2.resolve(SC);
    await c.dispose();
    expect(log).toEqual(['transient', 'scoped', 'scoped', 'singleton']);
    expect(scope2.disposed).toBe(true);
  });

  it('supports custom disposers and disabling disposal', async () => {
    const log: string[] = [];
    const A = token<Res>('A');
    const B = token<{ dispose(): void }>('B');
    const V = token<{ dispose(): void }>('V');
    const W = token<{ dispose(): void }>('W');
    const X = token<Res>('X');
    const c = new Container()
      .register(A, {
        useFactory: () => new Res('a', log),
        dispose: (r) => void r.log.push(`custom ${r.name}`),
      })
      .register(B, { useFactory: () => ({ dispose: () => log.push('B') }), dispose: false })
      .register(V, { useValue: { dispose: () => log.push('V-not-owned') } })
      .register(W, { useValue: { dispose: () => log.push('W-owned') }, dispose: true })
      .register(X, { useValue: new Res('x', log), dispose: (r) => void r.log.push(`custom ${r.name}`) });
    c.resolve(A);
    c.resolve(B);
    await c.dispose();
    expect(log).toEqual(['custom a', 'custom x', 'W-owned']);
  });

  it('is idempotent, supports await using, and rejects use afterwards', async () => {
    const dispose = vi.fn();
    const A = token<object>('A');
    {
      await using c = new Container().register(A, { useFactory: () => ({ dispose }) });
      c.resolve(A);
      await c.dispose();
      expect(c.disposed).toBe(true);
      expect(() => c.resolve(A)).toThrowError(expect.objectContaining({ kind: 'disposed' }));
      expect(() => c.createScope()).toThrow(DIError);
      expect(() => c.register(token('Z'), { useValue: 1 })).toThrow(DIError);
    }
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('keeps disposing after failures and aggregates errors', async () => {
    const log: string[] = [];
    const A = token<object>('A');
    const B = token<object>('B');
    const c = new Container()
      .register(A, { useFactory: () => ({ dispose: () => log.push('A') }) })
      .register(B, {
        useFactory: () => ({
          dispose: async () => {
            throw new Error('B failed');
          },
        }),
      });
    c.resolve(A);
    c.resolve(B);
    await expect(c.dispose()).rejects.toThrowError(AggregateError);
    expect(log).toEqual(['A']);
  });
});
