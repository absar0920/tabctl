import { EXIT_CODES } from './errors.js';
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
  out.push(`### \`tabctl ${c.cli.path.join(' ')}\``, '');
  out.push(c.summary, '');
  out.push('```', usageOf(c), '```', '');
  const meta = [`method \`${c.method}\``, `runs in ${c.executor}`];
  if (c.cli.aliases.length > 0)
    meta.push(`aliases: ${c.cli.aliases.map((a) => `\`tabctl ${a.join(' ')}\``).join(', ')}`);
  if (c.tabScoped) meta.push('tab-scoped');
  if (c.requires) meta.push(`requires: ${c.requires.join(', ')}`);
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
    '- [Exit codes](#exit-codes)',
    '',
    '## Global flags',
    '',
    '| Flag | Type | Description |',
    '|---|---|---|',
    ...GLOBAL_FLAGS.map((f) => `| ${flagCell(f)} | ${f.type} | ${cell(f.description)} |`),
    '',
  ];
  for (const [ns, list] of groups) {
    out.push(`<a id="${ns}"></a>`, '', `## ${NAMESPACE_TITLES[ns] ?? ns}`, '');
    for (const c of list) out.push(...renderCommand(c));
  }
  out.push('## CLI-only commands', '');
  for (const c of CLI_COMMANDS) {
    out.push(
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
      for (const f of c.flags) out.push(`| ${flagCell(f)} | ${f.type} | ${cell(f.description)} |`);
      out.push('');
    }
    out.push('```sh', ...c.examples, '```', '');
  }
  out.push('## Exit codes', '', '| Code | Exit status |', '|---|---|', '| success | 0 |');
  for (const [code, exit] of Object.entries(EXIT_CODES).sort((a, b) => a[1] - b[1]))
    out.push(`| \`${code}\` | ${exit} |`);
  out.push('');
  return out.join('\n');
}
