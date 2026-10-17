# @tabctl/protocol

The shared vocabulary of tabctl, used by the daemon, the CLI, the client SDK and the extension. It
has no runtime dependencies, so it also runs inside the browser.

- **Frames** (`frames.ts`): `Request`, `Response`, `Event`, `Hello`, `Welcome`, `Challenge`,
  `InstanceInfo`, encoders and the pairing-proof inputs. See [docs/protocol.md](../../docs/protocol.md).
- **Errors** (`errors.ts`): the `E_*` codes, their CLI exit codes (`EXIT_CODES`, `exitCodeFor()`), and
  `TabctlError`, which carries a code, a hint and data, and converts to and from the wire form.
- **The command registry** (`registry/`): every command's method, summary, description, params
  schema with defaults, result shape, executor, required capabilities and CLI mapping. CLI-only
  commands and global flags are in `registry/cli.ts`.
- **Validator** (`schema.ts`): a small JSON-schema subset with defaults and optional coercion.
- **Locators** (`locator.ts`): `parseLocator()` for refs, `css=`, `text=`, `role=…[name=…]`, `xpath=`.
- **Tool export** (`tools.ts`): `toToolDefinitions('openai' | 'anthropic' | 'gemini' | 'mcp' |
  'json-schema')`, tool names (`tab_open`) and back (`methodFromToolName()`).
- **Docs** (`reference.ts`): `renderCliReference()` generates
  [docs/cli-reference.md](../../docs/cli-reference.md) (`pnpm gen:docs`).
- Also: `EVENTS` (event names and payloads), `DEVICES` (presets for `emulate.device`), URL
  normalization and host checks, `TABCTL_VERSION` (`@tabctl/protocol/version` exports only that).

```ts
import { getCommand, parseLocator, TabctlError, toToolDefinitions, usageOf, validate } from '@tabctl/protocol';

const click = getCommand('el.click');
usageOf(click);                                           // 'tabctl el click <locator> [flags]'

validate(click.params, { locator: 'e1abc', clickCount: '2' });
// { ok: false, errors: [{ path: 'clickCount', message: 'expected integer, got string' }] }
validate(click.params, { locator: 'e1abc', clickCount: '2' }, { coerce: true });
// { ok: true, value: { locator: 'e1abc', clickCount: 2, button: 'left', force: false, timeoutMs: 5000 } }

parseLocator('role=button[name="Save"]');                 // { kind: 'role', role: 'button', name: 'Save', exact: false, attrs: {} }
parseLocator('e12k3f');                                   // { kind: 'ref', ref: 'e12k3f' }

toToolDefinitions('openai', { methods: ['tab.open', 'page.'] }).map((t) => t.function.name);
// ['tab_open', 'page_map', 'page_text', 'page_html', 'page_markdown', 'page_links', …]

new TabctlError('E_REF_NOT_FOUND', 'gone').exitCode;      // 6
```

The daemon validates without coercion (the wire carries typed JSON); the CLI and the MCP server
validate with coercion, because their input is strings.

## Adding a command

Add a `defineCommand({...})` entry to the family's file in `src/registry/commands/`, then implement
it in the daemon or the extension. [docs/development.md](../../docs/development.md#adding-a-command-end-to-end)
walks through all the steps. The tests in `test/registry.test.ts` check every entry (documented
params, valid positionals, unique tool names), `test/reference.test.ts` fails when
`docs/cli-reference.md` is stale, and `test/docs-links.test.ts` checks every relative link in the
documentation.
