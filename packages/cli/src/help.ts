import {
  CLI_COMMANDS,
  type CliCommandSpec,
  type CliFlag,
  COMMANDS,
  type CommandSpec,
  GLOBAL_FLAGS,
  type JsonSchema,
  kebab,
  NAMESPACE_TITLES,
  namespaceOf,
  resolveCli,
  TABCTL_VERSION,
  TabctlError,
  usageOf,
} from '@tabctl/protocol';

/** Help text generated from the registry: root, namespace and per-command help. */

const wrap = (text: string, width: number, indent: string): string => {
  const max = Math.max(30, width - indent.length);
  const out: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (line && line.length + 1 + word.length > max) {
        out.push(indent + line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    out.push(indent + line);
  }
  return out.join('\n');
};

/** Two-column list: `left` padded, `right` wrapped under its own column. */
const twoColumns = (rows: readonly (readonly [string, string])[], width: number, indent = '  '): string => {
  const pad = Math.min(34, Math.max(...rows.map(([l]) => l.length)) + 2);
  return rows
    .map(([left, right]) => {
      const body = wrap(right, width, ' '.repeat(indent.length + pad)).trimStart();
      return left.length + 2 > pad
        ? `${indent}${left}\n${' '.repeat(indent.length + pad)}${body}`
        : `${indent}${left.padEnd(pad)}${body}`;
    })
    .join('\n');
};

const typeLabel = (s: JsonSchema): string => {
  if (s.enum) return s.enum.map(String).join('|');
  const t = s.type === undefined ? 'json' : typeof s.type === 'string' ? s.type : s.type.join('|');
  if (t === 'array') return `${s.items?.type === undefined ? 'json' : String(s.items.type)}...`;
  return t === 'integer' ? 'n' : t === 'object' ? 'json' : t;
};

const flagLeft = (name: string, short: string | undefined, valueLabel: string | undefined): string =>
  `${short ? `-${short}, ` : '    '}--${kebab(name)}${valueLabel ? ` <${valueLabel}>` : ''}`;

const cliFlagRow = (f: CliFlag): [string, string] => [
  flagLeft(f.name, f.short, f.type === 'boolean' ? undefined : 'value'),
  f.description + (f.repeatable ? ' (repeatable)' : ''),
];

function paramRows(c: CommandSpec): [string, string][] {
  const required = new Set(c.params.required ?? []);
  return Object.entries(c.params.properties).map(([name, s]) => {
    const notes: string[] = [];
    if (required.has(name)) notes.push('required');
    // Most descriptions already state their default.
    if (s.default !== undefined && !/default/i.test(s.description ?? '')) {
      notes.push(`default ${JSON.stringify(s.default)}`);
    }
    const short = name === 'tab' ? 't' : undefined;
    return [
      flagLeft(name, short, s.type === 'boolean' ? undefined : typeLabel(s)),
      `${s.description ?? ''}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`,
    ];
  });
}

const GLOBAL_SUMMARY = GLOBAL_FLAGS.filter((f) => !['help', 'version'].includes(f.name)).map(cliFlagRow);

export function renderCommandHelp(c: CommandSpec, width: number): string {
  const out: string[] = [
    `Usage: ${usageOf(c)}`,
    '',
    wrap(c.summary, width, '  '),
    '',
    wrap(c.description, width, '  '),
  ];
  const meta = [`method ${c.method}`, `runs in the ${c.executor}`];
  if (c.cli.aliases.length > 0)
    meta.push(`aliases: ${c.cli.aliases.map((a) => `tabctl ${a.join(' ')}`).join(', ')}`);
  if (c.requires) meta.push(`requires: ${c.requires.join(', ')}`);
  out.push('', wrap(meta.join(' · '), width, '  '));
  if (c.cli.positionals.length > 0) {
    out.push('', 'Arguments (in order):');
    out.push(
      twoColumns(
        c.cli.positionals.map((p) => {
          const schema = c.params.properties[p];
          const flag = c.cli.flags.find((f) => f.name === p);
          return [kebab(p), schema?.description ?? flag?.description ?? ''] as [string, string];
        }),
        width,
      ),
    );
  }
  const params = paramRows(c);
  if (params.length > 0) out.push('', 'Flags:', twoColumns(params, width));
  if (c.cli.flags.length > 0) out.push('', 'CLI flags:', twoColumns(c.cli.flags.map(cliFlagRow), width));
  out.push('', 'Result:', wrap(c.result, width, '  '));
  out.push('', 'Examples:', ...c.examples.map((e) => `  ${e}`));
  out.push(
    '',
    wrap(
      'Global flags: --browser/-b, --timeout, --json, --raw, --quiet/-q, --params <json>, … (see `tabctl help`)',
      width,
      '',
    ),
  );
  return out.join('\n');
}

export function renderCliCommandHelp(c: CliCommandSpec, width: number): string {
  const out = [`Usage: ${c.usage}`, '', wrap(c.summary, width, '  '), '', wrap(c.description, width, '  ')];
  if (c.flags.length > 0) out.push('', 'Flags:', twoColumns(c.flags.map(cliFlagRow), width));
  out.push('', 'Examples:', ...c.examples.map((e) => `  ${e}`));
  return out.join('\n');
}

const positionalsLabel = (c: CommandSpec): string =>
  usageOf(c)
    .replace(/^tabctl /, '')
    .replace(/ \[flags\]$/, '');

/** Commands under a word prefix, e.g. `tab` or `daemon`. */
export function renderNamespaceHelp(words: readonly string[], width: number): string {
  const matches = (path: readonly string[]) => words.every((w, i) => path[i] === w);
  const rows: [string, string][] = [];
  for (const c of COMMANDS) if (matches(c.cli.path)) rows.push([positionalsLabel(c), c.summary]);
  for (const c of CLI_COMMANDS) if (matches(c.path)) rows.push([c.usage.replace(/^tabctl /, ''), c.summary]);
  if (rows.length === 0) {
    throw new TabctlError('E_UNKNOWN_METHOD', `Unknown command "${words.join(' ')}"`, {
      hint: 'Run `tabctl help` to list commands.',
    });
  }
  const ns = words[0] ?? '';
  const title = NAMESPACE_TITLES[ns] ?? ns;
  return [
    `${title} commands:`,
    '',
    twoColumns(rows, width),
    '',
    `Details: tabctl help ${words.join(' ')} <command>`,
  ].join('\n');
}

export function renderRootHelp(width: number): string {
  const namespaces = new Map<string, string[]>();
  const addToNamespace = (path: readonly string[]) => {
    const ns = path[0] as string;
    namespaces.set(ns, [...(namespaces.get(ns) ?? []), path.slice(1).join(' ')]);
  };
  for (const c of COMMANDS) if (c.cli.path.length > 1) addToNamespace(c.cli.path);
  for (const c of CLI_COMMANDS) if (c.path.length > 1) addToNamespace(c.path);
  const single = COMMANDS.filter((c) => c.cli.path.length === 1).map(
    (c) => [positionalsLabel(c), c.summary] as [string, string],
  );
  const shortcuts = COMMANDS.flatMap((c) =>
    c.cli.aliases.filter((a) => a.length === 1).map((a) => a[0] as string),
  );
  const nsRows = [...namespaces].map(
    ([ns, subs]) =>
      [ns, `${NAMESPACE_TITLES[namespaceOf(ns)] ?? ns}: ${subs.join(', ')}`] as [string, string],
  );
  const cliRows = CLI_COMMANDS.filter((c) => c.path.length === 1).map((c) => {
    const usage = c.usage.replace(/^tabctl /, '');
    return [usage.length > 34 ? `${c.path.join(' ')} [flags]` : usage, c.summary] as [string, string];
  });
  return [
    `tabctl ${TABCTL_VERSION} - control real browsers from the command line, built for AI agents`,
    '',
    'Usage: tabctl <command> [arguments] [flags]',
    '',
    'Quick start:',
    twoColumns(
      [
        [
          'tabctl launch --headless',
          'start a browser with the extension (or load it: tabctl extension path)',
        ],
        ['tabctl open https://example.com', 'open a tab inside the agent tab group'],
        ['tabctl map', 'list interactive elements with refs (e1k3f, e2k3f, ...)'],
        ['tabctl click e2k3f', 'act on an element by ref, CSS, text= or role='],
        ['tabctl text', 'read the visible text'],
        ['tabctl screenshot shot.png', 'capture the page'],
      ],
      width,
    ),
    '',
    'Command groups (tabctl help <group>):',
    twoColumns(nsRows, width),
    '',
    'Top-level commands:',
    twoColumns([...single, ...cliRows], width),
    '',
    'Shortcuts:',
    wrap(shortcuts.join(', '), width, '  '),
    '',
    'Global flags:',
    twoColumns(GLOBAL_SUMMARY, width),
    '',
    wrap(
      'Output is JSON ({"ok":true,"result":...}) when stdout is not a terminal; exit codes follow the error code (see docs/cli-reference.md). Run `tabctl help <command>` for arguments, flags and examples, `tabctl schema` for machine-readable schemas, `tabctl tools --format openai|anthropic|gemini|mcp` for LLM tool definitions.',
      width,
      '',
    ),
  ].join('\n');
}

/** Help for whatever `words` name: nothing (root), a namespace, or a command. */
export function renderHelp(words: readonly string[], width: number): string {
  if (words.length === 0) return renderRootHelp(width);
  const hit = resolveCli(words);
  if (hit && hit.consumed === words.length) {
    return hit.kind === 'wire'
      ? renderCommandHelp(hit.command, width)
      : renderCliCommandHelp(hit.command, width);
  }
  const byMethod = COMMANDS.find((c) => c.method === words[0] || c.method.replaceAll('.', '_') === words[0]);
  if (byMethod && words.length === 1) return renderCommandHelp(byMethod, width);
  return renderNamespaceHelp(words, width);
}
