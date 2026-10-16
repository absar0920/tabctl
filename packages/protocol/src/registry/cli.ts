import type { CliCommandSpec, CliFlag } from './types.js';

/** Flags accepted by every CLI command. */
export const GLOBAL_FLAGS: readonly CliFlag[] = [
  {
    name: 'browser',
    short: 'b',
    type: 'string',
    description: 'Target browser instance: id, label or browser name (env TABCTL_BROWSER).',
  },
  { name: 'tab', short: 't', type: 'string', description: 'Target tab id for tab-scoped commands.' },
  { name: 'timeout', type: 'string', description: 'Request timeout in ms (default 30000).' },
  {
    name: 'daemonUrl',
    type: 'string',
    description: 'Daemon URL, e.g. ws://127.0.0.1:47321 (env TABCTL_URL).',
  },
  { name: 'token', type: 'string', description: 'Auth token (default: read from ~/.config/tabctl/token).' },
  { name: 'params', type: 'string', description: 'Raw JSON params, merged under explicit flags.' },
  {
    name: 'json',
    type: 'boolean',
    description: 'Print one JSON document (default when stdout is not a TTY).',
  },
  { name: 'raw', type: 'boolean', description: 'Print the bare result value (e.g. just the text).' },
  { name: 'quiet', short: 'q', type: 'boolean', description: 'Print nothing on success.' },
  { name: 'noAutostart', type: 'boolean', description: 'Do not auto-start the daemon.' },
  { name: 'verbose', short: 'v', type: 'boolean', description: 'Log diagnostics to stderr.' },
  { name: 'help', short: 'h', type: 'boolean', description: 'Show help for the command.' },
  { name: 'version', short: 'V', type: 'boolean', description: 'Print the tabctl version.' },
];

/** Commands implemented entirely by the CLI (no wire method). */
export const CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['daemon', 'start'],
    summary: 'Start the daemon (detached by default).',
    description:
      'Usually unnecessary: every command auto-starts the daemon. Use --foreground for supervisors (systemd, docker).',
    usage: 'tabctl daemon start [--foreground] [--host <ip>] [--port <n>]',
    flags: [
      { name: 'foreground', type: 'boolean', description: 'Run in the foreground and log to stderr.' },
      { name: 'host', type: 'string', description: 'Bind address (default 127.0.0.1).' },
      { name: 'port', type: 'string', description: 'Port (default 47321, env TABCTL_PORT).' },
    ],
    examples: ['tabctl daemon start', 'tabctl daemon start --foreground --port 47400'],
  },
  {
    path: ['daemon', 'logs'],
    summary: 'Print the daemon log file.',
    description: 'Reads ~/.config/tabctl/daemon.log.',
    usage: 'tabctl daemon logs [-f] [--lines <n>]',
    flags: [
      { name: 'follow', short: 'f', type: 'boolean', description: 'Keep printing new lines.' },
      { name: 'lines', short: 'n', type: 'string', description: 'Number of trailing lines (default 100).' },
    ],
    examples: ['tabctl daemon logs -f'],
  },
  {
    path: ['doctor'],
    summary: 'Diagnose the setup: daemon, token, connected browsers, extension build, browser binaries.',
    description: 'Prints each check with a fix when it fails. Start here when something does not work.',
    usage: 'tabctl doctor',
    flags: [],
    examples: ['tabctl doctor', 'tabctl doctor --json'],
  },
  {
    path: ['config', 'get'],
    summary: 'Show CLI/daemon configuration (all keys or one).',
    description: 'Configuration lives in ~/.config/tabctl/config.json.',
    usage: 'tabctl config get [key]',
    flags: [],
    examples: ['tabctl config get', 'tabctl config get port'],
  },
  {
    path: ['config', 'set'],
    summary: 'Set a configuration key.',
    description: 'Values are parsed as JSON when possible (numbers, booleans), otherwise stored as strings.',
    usage: 'tabctl config set <key> <value>',
    flags: [],
    examples: ['tabctl config set port 47400', 'tabctl config set defaultBrowser work'],
  },
  {
    path: ['completion'],
    summary: 'Print a shell completion script.',
    description: 'Source it from your shell rc file.',
    usage: 'tabctl completion bash|zsh|fish',
    flags: [],
    examples: ['tabctl completion bash >> ~/.bashrc', 'tabctl completion zsh > ~/.zfunc/_tabctl'],
  },
  {
    path: ['mcp'],
    summary: 'Run an MCP (Model Context Protocol) server on stdio exposing every command as a tool.',
    description: 'Point any MCP-capable agent (Claude Code, Cursor, etc.) at `tabctl mcp`.',
    usage: 'tabctl mcp [--browser <sel>]',
    flags: [],
    examples: ['tabctl mcp', 'claude mcp add tabctl -- tabctl mcp'],
  },
  {
    path: ['launch'],
    summary: 'Launch a browser with the tabctl extension loaded (works headless on servers).',
    description:
      'Starts Chrome/Chromium (or Firefox via web-ext) with a dedicated profile and the built extension, then waits until it connects to the daemon.',
    usage: 'tabctl launch [--browser chrome|chromium|firefox] [--headless] [--profile <dir>] [--open <url>]',
    flags: [
      { name: 'browser', short: 'b', type: 'string', description: 'chrome (default), chromium, or firefox.' },
      { name: 'headless', type: 'boolean', description: 'Run without a display (--headless=new).' },
      {
        name: 'profile',
        type: 'string',
        description: 'User data dir (default ~/.config/tabctl/profiles/<browser>).',
      },
      { name: 'executable', type: 'string', description: 'Browser binary path (env TABCTL_CHROME).' },
      { name: 'open', type: 'string', description: 'Open this URL in an agent group after launch.' },
    ],
    examples: ['tabctl launch --headless', 'tabctl launch --browser chromium --profile ~/agent-profile'],
  },
  {
    path: ['extension', 'path'],
    summary: 'Print the directory of the built extension (for "Load unpacked").',
    description:
      'Chromium browsers: chrome://extensions, Developer mode, Load unpacked. Firefox: about:debugging.',
    usage: 'tabctl extension path [--firefox]',
    flags: [{ name: 'firefox', type: 'boolean', description: 'Print the Firefox build directory.' }],
    examples: ['tabctl extension path', 'tabctl extension path --firefox'],
  },
];
