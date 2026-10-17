# @tabctl/di

A tiny typed dependency-injection container: tokens, singleton/scoped/transient lifetimes, factories,
classes with explicit dependencies, child scopes and disposal. No decorators, no
`reflect-metadata`, zero dependencies. The daemon, the CLI and the extension background each wire
their services with it in one composition root (`src/container.ts`).

```ts
import { Container, DIError, token } from '@tabctl/di';

interface Logger { log(msg: string): void }
class ConsoleLogger implements Logger { log(msg: string) { console.log(`[log] ${msg}`); } }
class Greeter {
  constructor(private readonly logger: Logger, private readonly name: string) {}
  greet() { this.logger.log(`hello ${this.name}`); }
  dispose() { console.log('greeter disposed'); }
}

const LOGGER = token<Logger>('Logger');
const NAME = token<string>('Name');
const GREETER = token<Greeter>('Greeter');
const REQUEST_ID = token<string>('RequestId');

const c = new Container();
c.register(LOGGER, { useClass: ConsoleLogger });                       // singleton by default
c.register(NAME, { useValue: 'world' });                               // owned by the caller
c.register(GREETER, { useClass: Greeter, deps: [LOGGER, NAME] });      // deps are type-checked
c.register(REQUEST_ID, { useFactory: () => crypto.randomUUID(), lifetime: 'scoped' });

c.resolve(GREETER).greet();                                            // [log] hello world
const a = c.createScope();
a.resolve(REQUEST_ID) === a.resolve(REQUEST_ID);                       // true: one per scope
await c.dispose();                                                     // greeter disposed
```

## Rules

- **Lifetimes:** `singleton` (default; one per container that owns the registration), `scoped` (one
  per scope; the root counts as a scope), `transient` (new on every resolve).
- **Registering a token twice** in one container throws. Tests replace a provider with
  `c.override(token, provider)`.
- **Cycles** are reported with their resolution path:
  `Circular dependency detected: A -> B -> A (resolution path: A -> B -> A)`.
- **Captive dependencies:** a singleton that depends on a scoped service, even through transients,
  throws: `Singleton "Greeter" cannot depend on scoped "RequestId" (resolution path: Greeter ->
  RequestId)`.
- **Disposal:** `await c.dispose()` calls `dispose()` / `[Symbol.asyncDispose]` /
  `[Symbol.dispose]` in reverse creation order. `useValue` instances are only disposed with
  `{ useValue, dispose: true | fn }`. Factories and classes take `dispose: false | (instance) => …`.
  `await using scope = c.createScope()` works too.
- **Scopes** can `register` their own providers. `c.tryResolve(token)` returns `undefined` instead of
  throwing, and `c.has(token)` checks for a provider.

Every failure is a `DIError` with a `kind` (`missing-provider`, `circular-dependency`,
`duplicate-provider`, `invalid-provider`, `captive-dependency`, `disposed`) and the resolution
`path`.
