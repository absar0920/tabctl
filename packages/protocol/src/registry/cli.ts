import type { CliCommandSpec, CliFlag } from './types.js';

/** Flags accepted by every CLI command. */
export const GLOBAL_FLAGS: readonly CliFlag[] = [
  {
    name: 'browser',
    short: 'b',
    type: 'string',
    description: 'Target browser instance: id, label or browser name (env TABCTL_BROWSER).',
  },
  {
    name: 'group',
    type: 'string',
    description:
      'Named agent group: work only in your own tab group, created by the first `open` (env TABCTL_GROUP).',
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
    path: ['help'],
    summary: 'Show help for tabctl, a namespace, or one command.',
    description:
      'Help is generated from the command registry: summary, description, arguments, flags, result and examples. `tabctl <command> --help` is the same.',
    usage: 'tabctl help [command...]',
    flags: [],
    examples: ['tabctl help', 'tabctl help tab', 'tabctl help tab open'],
  },
  {
    path: ['daemon', 'start'],
    summary: 'Start the daemon (detached by default).',
    description:
      'Usually unnecessary: every command auto-starts the daemon. Use --foreground for supervisors (systemd, docker). The daemon speaks unencrypted ws://, so for remote use keep it on 127.0.0.1 and tunnel (ssh -N -L 47321:127.0.0.1:47321 <server>) or put a TLS-terminating reverse proxy in front (wss://).',
    usage:
      'tabctl daemon start [--foreground] [--host <ip>] [--port <n>] [--log-level <level>] [--insecure-remote]',
    flags: [
      { name: 'foreground', type: 'boolean', description: 'Run in the foreground and log to stderr.' },
      {
        name: 'host',
        type: 'string',
        description:
          'Bind address (default 127.0.0.1). 0.0.0.0/:: are reached through loopback; a non-loopback address needs --insecure-remote.',
      },
      {
        name: 'port',
        type: 'string',
        description: 'Port (default 47321, env TABCTL_PORT; 0 = a free port, printed in the result).',
      },
      { name: 'logLevel', type: 'string', description: 'debug, info (default), warn, error or silent.' },
      {
        name: 'insecureRemote',
        type: 'boolean',
        description:
          'Allow a non-loopback --host although the traffic (client token, page data) is unencrypted. Prefer an SSH tunnel or a TLS-terminating reverse proxy (wss://).',
      },
    ],
    examples: [
      'tabctl daemon start',
      'tabctl daemon start --foreground --port 47400',
      'tabctl daemon start --port 0',
    ],
  },
  {
    path: ['daemon', 'logs'],
    summary: 'Print the daemon log file.',
    description: 'Reads ~/.config/tabctl/daemon.log (JSON lines; pretty-printed on a terminal).',
    usage: 'tabctl daemon logs [-f] [--lines <n>]',
    flags: [
      { name: 'follow', short: 'f', type: 'boolean', description: 'Keep printing new lines.' },
      { name: 'lines', short: 'n', type: 'string', description: 'Number of trailing lines (default 100).' },
    ],
    examples: ['tabctl daemon logs -f', 'tabctl daemon logs -n 20 --json'],
  },
  {
    path: ['doctor'],
    summary: 'Diagnose the setup: daemon, token, connected browsers, extension build, browser binaries.',
    description:
      'Prints each check with a fix when it fails. Every connected browser gets one round trip, which shows a paused or unresponsive extension. Start here when something does not work. Exits 1 when a check fails.',
    usage: 'tabctl doctor',
    flags: [],
    examples: ['tabctl doctor', 'tabctl doctor --json'],
  },
  {
    path: ['config', 'get'],
    summary: 'Show CLI/daemon configuration (all keys or one).',
    description:
      'Configuration lives in ~/.config/tabctl/config.json. Keys: host, port, logLevel, requireExtensionToken, insecureRemote, defaultInstance.',
    usage: 'tabctl config get [key]',
    flags: [],
    examples: ['tabctl config get', 'tabctl config get port'],
  },
  {
    path: ['config', 'set'],
    summary: 'Set a configuration key.',
    description:
      'Values are parsed as JSON when possible (numbers, booleans), otherwise stored as strings. host, port and logLevel take effect when the daemon restarts (`tabctl daemon stop`).',
    usage: 'tabctl config set <key> <value>',
    flags: [],
    examples: ['tabctl config set port 47400', 'tabctl config set logLevel debug'],
  },
  {
    path: ['config', 'unset'],
    summary: 'Remove a configuration key (back to its default).',
    description: 'Deletes the key from ~/.config/tabctl/config.json.',
    usage: 'tabctl config unset <key>',
    flags: [],
    examples: ['tabctl config unset defaultInstance'],
  },
  {
    path: ['completion'],
    summary: 'Print a shell completion script.',
    description: 'Generated from the command registry. Source it from your shell rc file.',
    usage: 'tabctl completion bash|zsh|fish',
    flags: [],
    examples: [
      'tabctl completion bash >> ~/.bashrc',
      'tabctl completion zsh > ~/.zfunc/_tabctl',
      'tabctl completion fish > ~/.config/fish/completions/tabctl.fish',
    ],
  },
  {
    path: ['mcp'],
    summary: 'Run an MCP (Model Context Protocol) server on stdio exposing every command as a tool.',
    description:
      'Point any MCP-capable agent (Claude Code, Cursor, etc.) at `tabctl mcp`. Tools are named like the methods with dots replaced by underscores (tab_open); screenshots come back as image content.',
    usage: 'tabctl mcp [--browser <sel>]',
    flags: [],
    examples: ['tabctl mcp', 'claude mcp add tabctl -- tabctl mcp'],
  },
  {
    path: ['launch'],
    summary: 'Launch a browser with the tabctl extension loaded (works headless on servers).',
    description:
      'Starts Chrome for Testing/Chromium/Edge/Brave/Vivaldi (or Firefox via web-ext) with a dedicated persistent profile and the built extension, waits until the extension connects to the daemon and prints the browser pid and instance. The browser keeps running after tabctl exits unless --detach false is given. Branded Google Chrome 137+ ignores --load-extension: prefer Chrome for Testing or Chromium.',
    usage:
      'tabctl launch [--browser chrome|chromium|edge|brave|vivaldi|opera|firefox] [--headless] [--profile <dir>] [--executable <path>] [--open <url>] [--label <name>] [--arg <browser-arg>]... [--detach false] [--timeout <ms>]',
    flags: [
      {
        name: 'browser',
        short: 'b',
        type: 'string',
        description:
          'chrome (default: Chrome for Testing, else Chromium/Chrome), chromium, edge, brave, vivaldi, opera or firefox.',
      },
      {
        name: 'headless',
        type: 'boolean',
        description:
          'Run without a display (--headless=new). The default on Linux when $DISPLAY and $WAYLAND_DISPLAY are unset; --headless false there fails (start Xvfb and set DISPLAY instead).',
      },
      {
        name: 'profile',
        type: 'string',
        description: 'User data dir (default ~/.config/tabctl/profiles/<browser>).',
      },
      {
        name: 'executable',
        type: 'string',
        description: 'Browser binary path (env TABCTL_CHROME, or TABCTL_FIREFOX for --browser firefox).',
      },
      { name: 'open', type: 'string', description: 'Open this URL in an agent group after launch.' },
      { name: 'label', type: 'string', description: 'Instance label for --browser selection.' },
      {
        name: 'detach',
        type: 'boolean',
        description:
          'Leave the browser running when tabctl exits (default true; false stays attached until Ctrl-C).',
      },
      {
        name: 'arg',
        type: 'string',
        repeatable: true,
        description: 'Extra browser command-line argument, e.g. --arg=--window-size=1280,800.',
      },
    ],
    examples: [
      'tabctl launch --headless',
      'tabctl launch --browser chromium --profile ~/agent-profile --open https://example.com',
    ],
  },
  {
    path: ['extension', 'path'],
    summary: 'Print the directory of the built extension (for "Load unpacked").',
    description:
      'Chromium browsers: chrome://extensions, Developer mode, Load unpacked. Firefox: about:debugging, Load Temporary Add-on (or `web-ext run`). Then paste ~/.config/tabctl/token into the extension options ("Pairing token"); `tabctl launch` does all of this by itself.',
    usage: 'tabctl extension path [--target chrome|firefox]',
    flags: [
      { name: 'target', type: 'string', description: 'chrome (default, all Chromium browsers) or firefox.' },
      { name: 'firefox', type: 'boolean', description: 'Same as --target firefox.' },
    ],
    examples: ['tabctl extension path', 'tabctl extension path --target firefox'],
  },
];
