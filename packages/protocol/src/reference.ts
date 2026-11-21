import { type ErrorCode, EXIT_CODES } from './errors.js';
import { CLI_COMMANDS, GLOBAL_FLAGS } from './registry/cli.js';
import { kebab } from './registry/define.js';
import { COMMANDS, namespaceOf } from './registry/index.js';
import type { CliFlag, CommandSpec } from './registry/types.js';
import type { JsonSchema } from './schema.js';

/** Human titles of command namespaces (docs, CLI help). */
export const NAMESPACE_TITLES: Readonly<Record<string, string>> = {
  daemon: 'Daemon',
  browser: 'Browsers',
  events: 'Events',
  wait: 'Waiting',
  script: 'Script library',
  batch: 'Batch',
  schema: 'Schema',
  tools: 'Tool export',
  group: 'Agent tab groups',
  tab: 'Tabs',
  page: 'Page reading',
  el: 'Element interaction',
  input: 'Keyboard and mouse',
  js: 'JavaScript',
  capture: 'Capture',
  console: 'Console',
  network: 'Network',
  cookies: 'Cookies',
  storage: 'Web storage',
  emulate: 'Emulation',
  dialog: 'Dialogs',
  download: 'Downloads',
};

/** What each error code means, for the exit-code table of the reference. */
const ERROR_MEANINGS: Readonly<Record<ErrorCode, string>> = {
  E_INTERNAL: 'Unexpected failure (a bug, or a browser error tabctl cannot classify).',
  E_BAD_REQUEST: 'The request is malformed or not allowed in this state.',
  E_UNKNOWN_METHOD: 'No such command (the hint suggests the closest one).',
  E_INVALID_PARAMS: 'Missing, unknown or mistyped parameters or flags.',
  E_UNAUTHORIZED: 'Missing or wrong token.',
  E_NO_BROWSER: 'No browser instance is connected, or none matches `--browser`.',
  E_AMBIGUOUS_BROWSER: 'Several instances match; pick one with `--browser` (`data.candidates`).',
  E_BROWSER_DISCONNECTED: 'The instance went away while the request was pending.',
  E_NO_GROUP: 'There is no agent tab group (and auto-create is off).',
  E_TAB_NOT_CONTROLLED: 'The tab is not inside an agent tab group.',
  E_TAB_NOT_FOUND: 'No tab with that id.',
  E_REF_NOT_FOUND: 'The ref is from an earlier page; run `tabctl map` again.',
  E_ELEMENT_NOT_FOUND: 'Nothing matched the locator within the auto-wait.',
  E_ELEMENT_NOT_INTERACTABLE: 'The element is hidden, disabled, moving, covered or not editable.',
  E_TIMEOUT: 'The deadline passed.',
  E_NAVIGATION: 'The navigation failed (DNS, refused connection, certificate, ...).',
  E_SCRIPT_ERROR: 'Page JavaScript threw (`data.stack`).',
  E_UNSUPPORTED: 'This browser or its settings lack a capability the command needs.',
  E_PERMISSION: 'Agent control is paused, the URL is privileged, or another debugger is attached.',
  E_DAEMON_UNAVAILABLE: 'The client cannot reach the daemon.',
  E_DIALOG_OPEN: 'A JavaScript dialog blocks the page; `tabctl dialog accept|dismiss`.',
};

/** Stable HTML anchor of a command section, e.g. `cmd-tab-open` (headings alone would collide with namespaces). */
const anchorOf = (path: readonly string[]): string => `cmd-${path.join('-')}`;

const cell = (s: string): string => s.replaceAll('|', '\\|').replaceAll('\n', ' ');

const typeLabel = (s: JsonSchema): string => {
  const base = s.type === undefined ? 'json' : typeof s.type === 'string' ? s.type : s.type.join(' \\| ');
  if (s.enum) return s.enum.map((v) => `\`${String(v)}\``).join(', ');
  if (base === 'array' && s.items?.type) return `${String(s.items.type)}[]`;
  return base;
};

/** `tabctl tab open [url] [flags]`, with `<x>` for required and `<x...>` for variadic positionals. */
export function usageOf(c: CommandSpec): string {
  const required = new Set(c.params.required ?? []);
  const parts = c.cli.positionals.map((p, i) => {
    const variadic = i === c.cli.positionals.length - 1 && c.params.properties[p]?.type === 'array';
    const name = `${kebab(p)}${variadic ? '...' : ''}`;
    return required.has(p) ? `<${name}>` : `[${name}]`;
  });
  return ['tabctl', ...c.cli.path, ...parts, '[flags]'].join(' ');
}

const flagCell = (f: CliFlag): string => `\`--${kebab(f.name)}\`${f.short ? ` / \`-${f.short}\`` : ''}`;

function renderCommand(c: CommandSpec): string[] {
  const out: string[] = [];
  out.push(`<a id="${anchorOf(c.cli.path)}"></a>`, '', `### \`tabctl ${c.cli.path.join(' ')}\``, '');
  out.push(c.summary, '');
  out.push('```', usageOf(c), '```', '');
  const meta = [`method \`${c.method}\``, `runs in ${c.executor}`];
  if (c.cli.aliases.length > 0)
    meta.push(`aliases: ${c.cli.aliases.map((a) => `\`tabctl ${a.join(' ')}\``).join(', ')}`);
  if (c.tabScoped) meta.push('tab-scoped');
  if (c.requires) meta.push(`requires: ${c.requires.join(', ')}`);
  if (c.evaluatesCode) meta.push('runs page JavaScript (off when the extension option is off)');
  out.push(`${meta.join(' · ')}`, '');
  out.push(c.description, '');
  const required = new Set(c.params.required ?? []);
  const params = Object.entries(c.params.properties);
  if (params.length > 0 || c.cli.flags.length > 0) {
    out.push('| Flag | Type | Default | Description |', '|---|---|---|---|');
    for (const [name, s] of params) {
      const def =
        s.default === undefined
          ? required.has(name)
            ? '**required**'
            : ''
          : `\`${JSON.stringify(s.default)}\``;
      out.push(`| \`--${kebab(name)}\` | ${cell(typeLabel(s))} | ${def} | ${cell(s.description ?? '')} |`);
    }
    for (const f of c.cli.flags) {
      out.push(
        `| ${flagCell(f)} | ${f.type}${f.repeatable ? ' (repeatable)' : ''} | | ${cell(f.description)} (CLI only) |`,
      );
    }
    out.push('');
  }
  out.push(`**Result:** \`${c.result}\``, '');
  out.push('```sh', ...c.examples, '```', '');
  return out;
}

/** Renders docs/cli-reference.md from the registry (kept in sync by `pnpm gen:docs` and a test). */
export function renderCliReference(): string {
  const groups = new Map<string, CommandSpec[]>();
  for (const c of COMMANDS) {
    const ns = namespaceOf(c.method);
    const list = groups.get(ns) ?? [];
    list.push(c);
    groups.set(ns, list);
  }
  const out: string[] = [
    '# CLI reference',
    '',
    '<!-- Generated from the command registry (packages/protocol) by `pnpm gen:docs`. Do not edit by hand. -->',
    '',
    `tabctl has ${COMMANDS.length} registry commands plus ${CLI_COMMANDS.length} CLI-only commands. Every command`,
    'parameter is also a `--kebab-case` flag, positionals map to parameters in the order shown in the usage line,',
    "and `--params '<json>'` passes raw JSON. Run `tabctl schema <method>` for the machine-readable form.",
    '',
    '## Contents',
    '',
    ...[...groups.keys()].map(
      (ns) => `- [${NAMESPACE_TITLES[ns] ?? ns}](#${ns}) (${groups.get(ns)?.length})`,
    ),
    '- [CLI-only commands](#cli-only-commands)',
    '- [Command index](#command-index)',
    '- [Exit codes](#exit-codes)',
    '',
    '## Global flags',
    '',
    '| Flag | Type | Description |',
    '|---|---|---|',
    ...GLOBAL_FLAGS.map((f) => `| ${flagCell(f)} | ${f.type} | ${cell(f.description)} |`),
    '',
    '## Command index',
    '',
    '| Command | Shortcut | Method | Summary |',
    '|---|---|---|---|',
    ...[...groups.values()].flat().map((c) => {
      const shortcuts = c.cli.aliases.map((a) => `\`${a.join(' ')}\``).join(', ');
      return `| [\`${c.cli.path.join(' ')}\`](#${anchorOf(c.cli.path)}) | ${shortcuts} | \`${c.method}\` | ${cell(c.summary)} |`;
    }),
    ...CLI_COMMANDS.map(
      (c) => `| [\`${c.path.join(' ')}\`](#${anchorOf(c.path)}) | | (CLI only) | ${cell(c.summary)} |`,
    ),
    '',
  ];
  for (const [ns, list] of groups) {
    out.push(`<a id="${ns}"></a>`, '', `## ${NAMESPACE_TITLES[ns] ?? ns}`, '');
    for (const c of list) out.push(...renderCommand(c));
  }
  out.push('## CLI-only commands', '');
  for (const c of CLI_COMMANDS) {
    out.push(
      `<a id="${anchorOf(c.path)}"></a>`,
      '',
      `### \`tabctl ${c.path.join(' ')}\``,
      '',
      c.summary,
      '',
      '```',
      c.usage,
      '```',
      '',
      c.description,
      '',
    );
    if (c.flags.length > 0) {
      out.push('| Flag | Type | Description |', '|---|---|---|');
      for (const f of c.flags)
        out.push(
          `| ${flagCell(f)} | ${f.type}${f.repeatable ? ' (repeatable)' : ''} | ${cell(f.description)} |`,
        );
      out.push('');
    }
    out.push('```sh', ...c.examples, '```', '');
  }
  out.push(
    '## Exit codes',
    '',
    'Errors print `{"ok":false,"error":{code,message,hint?}}` in JSON mode, else `error: <message> [<code>]` and',
    '`hint:` on stderr. The exit status follows the code. `batch` exits with the status of its first failed step.',
    '',
    '| Code | Exit status | Meaning |',
    '|---|---|---|',
    '| success | 0 | |',
  );
  for (const [code, exit] of (Object.entries(EXIT_CODES) as [ErrorCode, number][]).sort(
    (a, b) => a[1] - b[1],
  ))
    out.push(`| \`${code}\` | ${exit} | ${cell(ERROR_MEANINGS[code])} |`);
  out.push('');
  return out.join('\n');
}
