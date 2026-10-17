import { EVENT_NAMES } from '../../events.js';
import { defineCommand } from '../define.js';
import { ARGS, CODE_FILE_FLAG } from '../params.js';

const SCRIPT_NAME = {
  type: 'string',
  minLength: 1,
  maxLength: 100,
  pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$',
  description: 'Script name: letters, digits, dot, dash, underscore (stored as <name>.js).',
} as const;

export const daemonCommands = [
  defineCommand({
    method: 'daemon.status',
    summary: 'Show daemon version, uptime, port, pid and connected browser instances.',
    description:
      'Cheap health check. Use it first to verify a browser is connected before driving it. Lists every connected extension instance with its id, label, browser and capabilities.',
    executor: 'daemon',
    readOnly: true,
    result: '{version, protocol, pid, uptimeMs, host, port, instances: InstanceInfo[], defaultInstance?}',
    cli: { path: ['status'], aliases: [['daemon', 'status']] },
    examples: ['tabctl status', 'tabctl status --json'],
  }),
  defineCommand({
    method: 'daemon.stop',
    summary: 'Stop the daemon (connected extensions reconnect when it comes back).',
    description:
      'Gracefully shuts down tabctld: pending requests fail with E_BROWSER_DISCONNECTED. The next tabctl command auto-starts it again unless --no-autostart is given.',
    executor: 'daemon',
    tool: false,
    result: '{stopping: true, pid}',
    examples: ['tabctl daemon stop'],
  }),
  defineCommand({
    method: 'browser.list',
    summary: 'List connected browser instances (one per extension install per browser profile).',
    description:
      'Each instance has an instanceId, a label (set in the extension options), browser name/version/engine, profile and capabilities. Use the id, label or browser name with --browser to target one when several are connected.',
    executor: 'daemon',
    readOnly: true,
    result:
      '{instances: [{instanceId, label, browser:{name,version,engine}, profile?, capabilities, default, connectedAt}]}',
    cli: { path: ['browser', 'list'], aliases: [['browsers']] },
    examples: ['tabctl browsers', 'tabctl browser list --json'],
  }),
  defineCommand({
    method: 'browser.use',
    summary: 'Pin the default browser instance used when --browser is not given.',
    description:
      'Persisted in the daemon config, so it survives restarts. The selector matches an instanceId, a label, or a browser name (chrome, firefox, vivaldi...). Pass "auto" to clear the pin.',
    executor: 'daemon',
    params: {
      selector: {
        type: 'string',
        minLength: 1,
        description: 'Instance id, label or browser name; `auto` clears the pin.',
      },
    },
    required: ['selector'],
    result: '{default: string | null, instance?: InstanceInfo}',
    cli: { positionals: ['selector'] },
    examples: ['tabctl browser use work-chrome', 'tabctl browser use firefox', 'tabctl browser use auto'],
  }),
  defineCommand({
    method: 'events.subscribe',
    summary: 'Stream browser events (tab, navigation, console, network, dialog, download) as NDJSON.',
    description: `Prints one JSON object per line: {event, instanceId, data}. Without --follow, exits after the first matching event (handy to wait for e.g. download.changed). Known events: ${EVENT_NAMES.join(', ')}. Prefix match is supported: "tab." matches all tab events.`,
    executor: 'daemon',
    streaming: true,
    readOnly: true,
    params: {
      events: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description: 'Event names or prefixes to receive (default: all).',
      },
    },
    result: 'Stream of {event, instanceId, data} frames.',
    cli: {
      path: ['events'],
      aliases: [['events', 'subscribe']],
      positionals: ['events'],
      flags: [
        {
          name: 'follow',
          short: 'f',
          type: 'boolean',
          description: 'Keep streaming until interrupted (default: exit after the first event).',
        },
      ],
    },
    examples: ['tabctl events -f', 'tabctl events tab. console.message -f', 'tabctl events download.changed'],
  }),
];

export const scriptCommands = [
  defineCommand({
    method: 'script.save',
    summary: 'Save a reusable JavaScript snippet to the script library.',
    description:
      'Scripts live in ~/.config/tabctl/scripts/<name>.js and run like js.run: a function body where `return` gives the result and `args` holds the arguments. Overwrites an existing script of the same name.',
    executor: 'daemon',
    params: {
      name: SCRIPT_NAME,
      code: {
        type: 'string',
        minLength: 1,
        description: 'Script body (function body; `return` the result).',
      },
      description: { type: 'string', description: 'One-line description shown in `script list`.' },
    },
    required: ['name', 'code'],
    result: '{name, path, bytes}',
    cli: { positionals: ['name', 'code'], flags: [CODE_FILE_FLAG] },
    examples: [
      'tabctl script save title "return document.title"',
      'tabctl script save scrape-prices --file ./prices.js --description "Extract product prices"',
    ],
  }),
  defineCommand({
    method: 'script.list',
    summary: 'List saved scripts with their descriptions.',
    description: 'Shows the script library (~/.config/tabctl/scripts). Run one with `script exec <name>`.',
    executor: 'daemon',
    readOnly: true,
    result: '{scripts: [{name, description?, bytes, updatedAt}]}',
    cli: { aliases: [['scripts']] },
    examples: ['tabctl script list'],
  }),
  defineCommand({
    method: 'script.get',
    summary: 'Print the source of a saved script.',
    description: 'Returns the code and metadata of one library script.',
    executor: 'daemon',
    readOnly: true,
    params: { name: SCRIPT_NAME },
    required: ['name'],
    result: '{name, description?, code, path}',
    cli: { positionals: ['name'] },
    examples: ['tabctl script get title --raw'],
  }),
  defineCommand({
    method: 'script.delete',
    summary: 'Delete a saved script.',
    description:
      'Removes <name>.js from the script library. Fails with E_INVALID_PARAMS if it does not exist.',
    executor: 'daemon',
    destructive: true,
    params: { name: SCRIPT_NAME },
    required: ['name'],
    result: '{deleted: true}',
    cli: { positionals: ['name'], aliases: [['script', 'rm']] },
    examples: ['tabctl script delete title'],
  }),
  defineCommand({
    method: 'script.exec',
    summary: 'Run a saved script in a tab (like js.run) and return its result.',
    description:
      'Loads the script from the library and executes it via js.run in the target tab, so the same CSP/world rules apply. Extra positionals become `args`.',
    executor: 'daemon',
    tabScoped: true,
    params: {
      name: SCRIPT_NAME,
      args: ARGS,
      world: {
        type: 'string',
        enum: ['main', 'isolated'],
        default: 'main',
        description: 'JS world to run in (see js.run).',
      },
    },
    required: ['name'],
    result: '{value, type, driver}',
    cli: { positionals: ['name', 'args'], aliases: [['run']] },
    examples: ['tabctl script exec title', 'tabctl run scrape-prices 10 EUR'],
  }),
];

export const metaCommands = [
  defineCommand({
    method: 'batch',
    summary: 'Run many commands in one round trip (sequentially, in the same browser).',
    description:
      'Each step is {method, params}; method is a wire method (tab.navigate) or a tool name (tab_navigate). Steps run in order; with stopOnError (default) the batch stops at the first failure and reports it. Use it to cut latency for known sequences (goto, wait, map). The CLI accepts a JSON array on stdin or repeated -e "<command line>" steps.',
    executor: 'daemon',
    params: {
      steps: {
        type: 'array',
        minItems: 1,
        maxItems: 500,
        description: 'Commands to run in order.',
        items: {
          type: 'object',
          properties: {
            method: {
              type: 'string',
              minLength: 1,
              description: 'Wire method or tool name, e.g. tab.navigate or tab_navigate.',
            },
            params: {
              type: ['object', 'string'],
              description:
                'Params for that method: an object, or the same object as a JSON string (for function-calling APIs such as Gemini that cannot declare a free-form object).',
            },
          },
          required: ['method'],
          additionalProperties: false,
        },
      },
      stopOnError: {
        type: 'boolean',
        default: true,
        description: 'Stop at the first failing step (default true); otherwise run all and report each.',
      },
    },
    required: ['steps'],
    result: '{results: [{method, ok, result? | error?}], completed, failed}',
    cli: {
      flags: [
        {
          name: 'exec',
          short: 'e',
          type: 'string',
          repeatable: true,
          description:
            'A step as a tabctl command line without the leading "tabctl", e.g. -e "goto https://x".',
        },
      ],
    },
    examples: [
      'tabctl batch -e "goto https://example.com" -e "wait text Example" -e "map"',
      'tabctl batch < steps.json',
    ],
  }),
  defineCommand({
    method: 'schema',
    summary: 'Show the JSON schema of every command (or one command).',
    description:
      'Machine-readable registry: method, summary, description, params schema, result, CLI usage and examples. Agents can use it to discover capabilities at runtime.',
    executor: 'daemon',
    readOnly: true,
    params: { method: { type: 'string', minLength: 1, description: 'Only this method (e.g. el.click).' } },
    result: '{commands: CommandSpec[]} or one CommandSpec',
    cli: { positionals: ['method'] },
    examples: ['tabctl schema', 'tabctl schema el.click'],
  }),
  defineCommand({
    method: 'tools',
    summary: 'Export tool definitions for an LLM framework (OpenAI, Anthropic, Gemini, MCP, JSON schema).',
    description:
      'Produces function/tool declarations for every agent-facing command. Tool names are the method with dots replaced by underscores (tab.open -> tab_open). Execute a tool call by running `tabctl <method> --params <json>` or via the client SDK.',
    executor: 'daemon',
    readOnly: true,
    tool: false,
    params: {
      format: {
        type: 'string',
        enum: ['openai', 'anthropic', 'gemini', 'mcp', 'json-schema'],
        default: 'json-schema',
        description: 'Target format.',
      },
      methods: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description: 'Only these methods or namespace prefixes (e.g. "tab.", "el.click").',
      },
    },
    result: 'Array of tool definitions in the requested format.',
    cli: { positionals: ['methods'] },
    examples: ['tabctl tools --format openai', 'tabctl tools --format anthropic tab. page. el.'],
  }),
];
