import { DEVICE_NAMES } from '../../devices.js';
import type { JsonSchema } from '../../schema.js';
import { defineCommand } from '../define.js';
import { CLEAR, LIMIT, OUTPUT_PATH_FLAG, URL_PARAM, WAIT_TIMEOUT } from '../params.js';

const ANY_URL: JsonSchema = {
  type: 'boolean',
  default: false,
  description: 'Allow URLs that are not open in a controlled tab (default false: scoped to controlled tabs).',
};

const COOKIE_URL: JsonSchema = {
  ...URL_PARAM,
  description: 'URL whose cookies to use (default: the current tab URL).',
};

const STORAGE_AREA: JsonSchema = {
  type: 'string',
  enum: ['local', 'session'],
  default: 'local',
  description: 'localStorage (`local`, default) or sessionStorage (`session`) of the page origin.',
};

export const consoleCommands = [
  defineCommand({
    method: 'console.start',
    summary: 'Start capturing console messages and uncaught errors of a tab.',
    description:
      'Messages are buffered per tab (last 1000) until read. Uses the debugger when available, otherwise a main-world hook. Only messages logged after start are captured (earlier ones are not replayed).',
    result: '{capturing: true, driver}',
    examples: ['tabctl console start'],
  }),
  defineCommand({
    method: 'console.read',
    summary: 'Read buffered console messages (starts capture implicitly if needed).',
    description:
      'Filter by minimum level. Use clear=true to consume messages so the next read only shows new ones.',
    readOnly: true,
    params: {
      level: {
        type: 'string',
        enum: ['debug', 'log', 'info', 'warn', 'error'],
        description: 'Minimum level to include (default: all).',
      },
      clear: CLEAR,
      limit: LIMIT(200),
    },
    result: '{messages: [{level, text, url?, line?, ts}], dropped}',
    cli: { aliases: [['console']] },
    examples: ['tabctl console read', 'tabctl console --level error --clear'],
  }),
  defineCommand({
    method: 'console.stop',
    summary: 'Stop console capture for a tab and drop its buffer.',
    description: 'Detaches the hook; the debugger detaches too if nothing else uses it.',
    result: '{capturing: false}',
    examples: ['tabctl console stop'],
  }),
];

export const networkCommands = [
  defineCommand({
    method: 'network.start',
    summary: 'Start recording network requests of a tab.',
    description:
      'Records url, method, status, resource type, timing and size (last 2000 requests). With the debugger also headers and, optionally, response bodies for HAR export.',
    params: {
      captureBodies: {
        type: 'boolean',
        default: false,
        description: 'Also keep response bodies (debugger; memory heavy). Needed for full HAR.',
      },
    },
    result: '{recording: true, driver}',
    examples: ['tabctl network start'],
  }),
  defineCommand({
    method: 'network.read',
    summary: 'Read recorded requests, optionally filtered.',
    description:
      'filter is a case-insensitive substring of the URL; also narrow by resource type or status. Find API calls and failures quickly. To read what a request returned, pass its id to network.body (debugger).',
    readOnly: true,
    params: {
      filter: { type: 'string', description: 'URL substring filter.' },
      type: {
        type: 'string',
        enum: [
          'document',
          'stylesheet',
          'image',
          'media',
          'font',
          'script',
          'xhr',
          'fetch',
          'websocket',
          'other',
        ],
        description: 'Only this resource type.',
      },
      failed: {
        type: 'boolean',
        default: false,
        description: 'Only failed requests (network error or status >= 400).',
      },
      clear: CLEAR,
      limit: LIMIT(200),
    },
    result:
      '{requests: [{id, url, method, status, type, mimeType, startedAt, durationMs, size, failed, error?}], dropped}',
    cli: { aliases: [['requests']], positionals: ['filter'] },
    examples: ['tabctl network read api/', 'tabctl requests --type fetch --failed'],
  }),
  defineCommand({
    method: 'network.body',
    summary: 'Read the response body of one recorded request (e.g. the JSON an API call returned).',
    description:
      'Takes an id from network.read. Uses the body kept by network.start --capture-bodies, else asks the browser for it (works while it still has it). Text and JSON come back as text; binary content as base64 (`base64: true`). Long bodies come in chunks: call again with offset=nextOffset. Requires the debugger.',
    readOnly: true,
    params: {
      id: { type: 'string', minLength: 1, description: 'Request id from network.read.' },
      maxChars: {
        type: 'integer',
        minimum: 1,
        default: 100_000,
        description: 'Characters to return (default 100000).',
      },
      offset: { type: 'integer', minimum: 0, default: 0, description: 'Start of the chunk (default 0).' },
    },
    required: ['id'],
    result: '{id, url, status, mimeType, base64, text, length, offset, nextOffset?, truncated}',
    cli: { positionals: ['id'] },
    examples: ['tabctl network body 1234.56', 'tabctl network body 1234.56 --raw > orders.json'],
    requires: ['debugger'],
  }),
  defineCommand({
    method: 'network.har',
    summary: 'Export recorded requests as a HAR 1.2 file (debugger).',
    description:
      'Start recording with network.start first (with captureBodies for content). The CLI writes the file.',
    readOnly: true,
    result: '{har: object, entries} (CLI: {path, entries})',
    cli: { positionals: ['path'], flags: [OUTPUT_PATH_FLAG('network', 'har')] },
    examples: ['tabctl network har session.har'],
    requires: ['debugger'],
  }),
  defineCommand({
    method: 'network.stop',
    summary: 'Stop recording network requests and drop the log.',
    description: 'Blocking rules (network.block) are not affected.',
    result: '{recording: false}',
    examples: ['tabctl network stop'],
  }),
  defineCommand({
    method: 'network.block',
    summary: 'Block requests matching URL patterns in a tab (ads, trackers, heavy media).',
    description:
      'Patterns use declarativeNetRequest urlFilter syntax: `*` wildcard, `||` domain anchor, `^` separator, e.g. "||doubleclick.net^", "*.mp4". Rules are scoped to the tab and session.',
    params: {
      patterns: {
        type: 'array',
        minItems: 1,
        items: { type: 'string', minLength: 1 },
        description: 'urlFilter patterns to block.',
      },
    },
    required: ['patterns'],
    result: '{blocked: string[]}',
    cli: { aliases: [['block']], positionals: ['patterns'] },
    examples: ['tabctl block "||googletagmanager.com^" "*.woff2"'],
    requires: ['declarativeNetRequest'],
  }),
  defineCommand({
    method: 'network.unblock',
    summary: 'Remove blocking rules from a tab (some patterns, or all).',
    description: 'Without patterns, removes every rule added by network.block for the tab.',
    params: {
      patterns: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description: 'Patterns to unblock (default: all).',
      },
    },
    result: '{blocked: string[]}',
    cli: { aliases: [['unblock']], positionals: ['patterns'] },
    examples: ['tabctl unblock'],
    requires: ['declarativeNetRequest'],
  }),
];

export const cookieCommands = [
  defineCommand({
    method: 'cookies.get',
    summary: 'Read cookies for the current tab URL (or a given URL), optionally by name.',
    description: 'Includes httpOnly cookies. Scoped to URLs open in controlled tabs unless anyUrl=true.',
    readOnly: true,
    params: {
      url: COOKIE_URL,
      name: { type: 'string', minLength: 1, description: 'Only the cookie with this name.' },
      anyUrl: ANY_URL,
    },
    result: '{cookies: [{name, value, domain, path, secure, httpOnly, sameSite, expirationDate?}]}',
    cli: { aliases: [['cookies']], positionals: ['name'] },
    examples: ['tabctl cookies', 'tabctl cookies get session_id'],
    requires: ['cookies'],
  }),
  defineCommand({
    method: 'cookies.set',
    summary: 'Set a cookie for the current tab URL (or a given URL).',
    description:
      'Omit expirationDate for a session cookie. Scoped to controlled tab URLs unless anyUrl=true.',
    params: {
      name: { type: 'string', minLength: 1, description: 'Cookie name.' },
      value: { type: 'string', description: 'Cookie value.' },
      url: COOKIE_URL,
      domain: { type: 'string', description: 'Cookie domain (default: host of url).' },
      path: { type: 'string', description: 'Cookie path (default "/").' },
      secure: { type: 'boolean', description: 'Secure flag.' },
      httpOnly: { type: 'boolean', description: 'HttpOnly flag.' },
      sameSite: {
        type: 'string',
        enum: ['no_restriction', 'lax', 'strict', 'unspecified'],
        description: 'SameSite policy.',
      },
      expirationDate: { type: 'number', description: 'Expiry as seconds since the UNIX epoch.' },
      anyUrl: ANY_URL,
    },
    required: ['name', 'value'],
    result: '{cookie}',
    cli: { positionals: ['name', 'value'] },
    examples: ['tabctl cookies set theme dark', 'tabctl cookies set token abc --http-only --secure'],
    requires: ['cookies'],
  }),
  defineCommand({
    method: 'cookies.clear',
    summary: 'Delete cookies for the current tab URL (all, or one by name).',
    description: 'Useful to log out or reset a session. Scoped to controlled tab URLs unless anyUrl=true.',
    destructive: true,
    params: {
      url: COOKIE_URL,
      name: { type: 'string', minLength: 1, description: 'Only delete this cookie.' },
      anyUrl: ANY_URL,
    },
    result: '{removed: number}',
    cli: { positionals: ['name'] },
    examples: ['tabctl cookies clear', 'tabctl cookies clear session_id'],
    requires: ['cookies'],
  }),
];

export const storageCommands = [
  defineCommand({
    method: 'storage.get',
    summary: "Read the page's localStorage or sessionStorage (all keys, or one).",
    description: 'Values are strings as stored by the page (often JSON).',
    readOnly: true,
    params: { area: STORAGE_AREA, key: { type: 'string', description: 'Only this key.' } },
    result: '{origin, entries: {key: value}} or {origin, key, value}',
    cli: { positionals: ['key'] },
    examples: ['tabctl storage get', 'tabctl storage get authState --area session'],
  }),
  defineCommand({
    method: 'storage.set',
    summary: "Set a key in the page's localStorage or sessionStorage.",
    description: 'Value must be a string; JSON-encode objects yourself.',
    params: {
      key: { type: 'string', minLength: 1, description: 'Storage key.' },
      value: { type: 'string', description: 'String value.' },
      area: STORAGE_AREA,
    },
    required: ['key', 'value'],
    result: '{origin, key}',
    cli: { positionals: ['key', 'value'] },
    examples: [
      'tabctl storage set featureFlag on',
      'tabctl storage set cart \'{"items":[]}\' --area session',
    ],
  }),
  defineCommand({
    method: 'storage.clear',
    summary: "Clear the page's localStorage or sessionStorage (all, or one key).",
    description: 'Only affects the origin of the tab.',
    destructive: true,
    params: { area: STORAGE_AREA, key: { type: 'string', description: 'Only remove this key.' } },
    result: '{origin, removed: number}',
    cli: { positionals: ['key'] },
    examples: ['tabctl storage clear', 'tabctl storage clear token'],
  }),
];

export const emulateCommands = [
  defineCommand({
    method: 'emulate.viewport',
    summary: 'Emulate a viewport size, device pixel ratio and mobile mode (debugger).',
    description:
      'Lasts until emulate.reset or the debugger detaches. Responsive layouts re-render immediately.',
    params: {
      width: { type: 'integer', minimum: 1, maximum: 10000, description: 'Viewport width in CSS px.' },
      height: { type: 'integer', minimum: 1, maximum: 10000, description: 'Viewport height in CSS px.' },
      deviceScaleFactor: {
        type: 'number',
        minimum: 0,
        maximum: 10,
        default: 1,
        description: 'Device pixel ratio.',
      },
      mobile: {
        type: 'boolean',
        default: false,
        description: 'Emulate a mobile device (meta viewport, overlay scrollbars).',
      },
    },
    required: ['width', 'height'],
    result: '{width, height, deviceScaleFactor, mobile}',
    cli: { aliases: [['viewport']], positionals: ['width', 'height'] },
    examples: ['tabctl viewport 390 844 --mobile --device-scale-factor 3'],
    requires: ['debugger'],
  }),
  defineCommand({
    method: 'emulate.userAgent',
    summary: 'Override the User-Agent string for a tab (debugger).',
    description: 'Applies to subsequent requests and navigator.userAgent.',
    params: { ua: { type: 'string', minLength: 1, description: 'User-Agent string.' } },
    required: ['ua'],
    result: '{ua}',
    cli: { positionals: ['ua'] },
    examples: ['tabctl emulate user-agent "Mozilla/5.0 (X11; Linux x86_64) MyBot/1.0"'],
    requires: ['debugger'],
  }),
  defineCommand({
    method: 'emulate.device',
    summary: 'Emulate a device preset (viewport, DPR, touch, mobile, user agent).',
    description: `Presets: ${DEVICE_NAMES.join(', ')}.`,
    params: { name: { type: 'string', enum: DEVICE_NAMES, description: 'Device preset name.' } },
    required: ['name'],
    result: '{name, width, height, deviceScaleFactor, mobile, touch, userAgent}',
    cli: { aliases: [['device']], positionals: ['name'] },
    examples: ['tabctl device "iPhone 15"', 'tabctl emulate device "Pixel 8"'],
    requires: ['debugger'],
  }),
  defineCommand({
    method: 'emulate.media',
    summary: 'Emulate CSS media features: color scheme, print/screen, reduced motion (debugger).',
    description: 'E.g. check dark mode or print styles. Omitted fields are reset.',
    params: {
      colorScheme: {
        type: 'string',
        enum: ['light', 'dark', 'no-preference'],
        description: 'prefers-color-scheme.',
      },
      media: { type: 'string', enum: ['screen', 'print'], description: 'CSS media type.' },
      reducedMotion: {
        type: 'string',
        enum: ['reduce', 'no-preference'],
        description: 'prefers-reduced-motion.',
      },
    },
    result: '{colorScheme?, media?, reducedMotion?}',
    examples: ['tabctl emulate media --color-scheme dark', 'tabctl emulate media --media print'],
    requires: ['debugger'],
  }),
  defineCommand({
    method: 'emulate.geolocation',
    summary: 'Override the geolocation reported to the page (debugger).',
    description:
      "Also allows the location permission for the tab's origin where possible (Chromium content setting). That grant is browser-wide, so it is revoked (the user's own setting applies again) on emulate.reset, when the debugger detaches, when the tab leaves agent control and on pause.",
    params: {
      latitude: { type: 'number', minimum: -90, maximum: 90, description: 'Latitude in degrees.' },
      longitude: { type: 'number', minimum: -180, maximum: 180, description: 'Longitude in degrees.' },
      accuracy: { type: 'number', minimum: 0, default: 10, description: 'Accuracy in meters (default 10).' },
    },
    required: ['latitude', 'longitude'],
    result: '{latitude, longitude, accuracy}',
    cli: { positionals: ['latitude', 'longitude'] },
    examples: ['tabctl emulate geolocation 48.8584 2.2945'],
    requires: ['debugger'],
  }),
  defineCommand({
    method: 'emulate.timezone',
    summary: 'Override the timezone of a tab (debugger).',
    description: 'IANA timezone id; affects Date and Intl in the page.',
    params: {
      timezoneId: { type: 'string', minLength: 1, description: 'IANA id, e.g. "America/New_York".' },
    },
    required: ['timezoneId'],
    result: '{timezoneId}',
    cli: { positionals: ['timezoneId'] },
    examples: ['tabctl emulate timezone Asia/Tokyo'],
    requires: ['debugger'],
  }),
  defineCommand({
    method: 'emulate.offline',
    summary: 'Simulate going offline (or back online) in a tab (debugger).',
    description: 'Network requests fail and navigator.onLine is false while offline.',
    params: {
      offline: { type: 'boolean', default: true, description: 'true = offline (default), false = online.' },
    },
    result: '{offline}',
    examples: ['tabctl emulate offline', 'tabctl emulate offline --offline false'],
    requires: ['debugger'],
  }),
  defineCommand({
    method: 'emulate.reset',
    summary: 'Clear all emulation overrides of a tab.',
    description: 'Resets viewport, user agent, media, geolocation, timezone and offline state.',
    result: '{reset: true}',
    examples: ['tabctl emulate reset'],
    requires: ['debugger'],
  }),
];

export const dialogCommands = [
  defineCommand({
    method: 'dialog.policy',
    summary: 'Choose how alert/confirm/prompt/beforeunload dialogs are handled in a tab.',
    description:
      'accept or dismiss automatically (prompt gets promptText), or `none` (default) to leave them open: page commands then fail with E_DIALOG_OPEN until dialog.accept/dialog.dismiss closes the dialog. A dialog already open is handled right away by accept/dismiss. Seen dialogs are listed by dialog.list.',
    params: {
      action: {
        type: 'string',
        enum: ['accept', 'dismiss', 'none'],
        description: 'What to do with new dialogs.',
      },
      promptText: { type: 'string', description: 'Text entered into prompt() dialogs when accepting.' },
    },
    required: ['action'],
    result: '{action, promptText?}',
    cli: { positionals: ['action'] },
    examples: ['tabctl dialog policy accept', 'tabctl dialog policy accept --prompt-text "yes"'],
  }),
  defineCommand({
    method: 'dialog.list',
    summary: 'List dialogs seen in a tab (type, message, how they were handled) and the open one.',
    description:
      'Check it after an action when the page seems stuck. `pending` is the dialog that is open now (tracked while the debugger is attached), else null. Without the debugger only dialogs handled by a policy are seen.',
    readOnly: true,
    params: { clear: CLEAR },
    result:
      '{dialogs: [{type, message, defaultPrompt?, handled, ts}], pending: {type, message, defaultPrompt?, ts} | null}',
    cli: { aliases: [['dialogs']] },
    examples: ['tabctl dialog list'],
  }),
  defineCommand({
    method: 'dialog.accept',
    summary: 'Accept (OK) the JavaScript dialog that is open in the tab.',
    description:
      'Closes an alert/confirm/prompt/beforeunload dialog that no policy handled (commands on the page fail with E_DIALOG_OPEN while it is open). Needs the debugger and a dialog that opened while it was attached, which is the case after CDP actions (click, type, eval); otherwise set `dialog policy` before the action. Fails with E_BAD_REQUEST when no dialog is open.',
    params: {
      promptText: {
        type: 'string',
        description: "Text entered into a prompt() dialog (default: the prompt's default value).",
      },
    },
    result: '{handled: "accepted", type, message}',
    examples: ['tabctl dialog accept', 'tabctl dialog accept --prompt-text "Ada"'],
  }),
  defineCommand({
    method: 'dialog.dismiss',
    summary: 'Dismiss (Cancel) the JavaScript dialog that is open in the tab.',
    description:
      'Like dialog.accept, but confirm() returns false and prompt() returns null. Fails with E_BAD_REQUEST when no dialog is open.',
    result: '{handled: "dismissed", type, message}',
    examples: ['tabctl dialog dismiss'],
  }),
];

export const downloadCommands = [
  defineCommand({
    method: 'download.url',
    summary: 'Download a URL with the browser (uses its cookies/session).',
    description:
      'Saved under the browser download directory; filename is relative to it. Returns the download id; with wait, the global --timeout bounds the wait. For a download a click starts, use download.wait.',
    tabScoped: false,
    params: {
      url: URL_PARAM,
      filename: { type: 'string', minLength: 1, description: 'Relative path under the download directory.' },
      wait: { type: 'boolean', default: false, description: 'Wait until the download completes or fails.' },
    },
    required: ['url'],
    result: '{id, state, filename?, bytes?}',
    cli: { aliases: [['download']], positionals: ['url', 'filename'] },
    examples: [
      'tabctl download https://example.com/file.pdf',
      'tabctl download https://x.test/a.zip a.zip --wait',
    ],
    requires: ['downloads'],
  }),
  defineCommand({
    method: 'download.list',
    summary: 'List downloads started from controlled tabs or by download.url.',
    description:
      'Newest first, with state (in_progress, complete, interrupted), bytes and local filename. A download counts as started from a controlled tab when its referrer page or URL comes from one, and from no tab outside the agent groups (the user may have the same page open: such a download stays theirs).',
    tabScoped: false,
    readOnly: true,
    params: { limit: LIMIT(50) },
    result: '{downloads: [{id, url, filename, state, bytesReceived, totalBytes, error?, startedAt}]}',
    cli: { aliases: [['downloads']] },
    examples: ['tabctl downloads'],
    requires: ['downloads'],
  }),
  defineCommand({
    method: 'download.wait',
    summary: 'Wait for a download (e.g. one a click started) to finish; returns its local file.',
    description:
      'Without id: the oldest download of the agent (started from a controlled tab or by download.url) that started at or after `since` (default: 10 s before the call, so a download your click just started is not missed) and that no earlier download.wait returned, else the next one to start. Waits until it completes or fails: check `state` (complete, interrupted) and `error`.',
    tabScoped: false,
    readOnly: true,
    params: {
      id: { type: 'integer', minimum: 0, description: 'Download id (from download.list or download.url).' },
      since: {
        type: 'string',
        minLength: 1,
        description: 'ISO timestamp: only downloads started at or after it (default: 10 s ago).',
      },
      timeoutMs: {
        ...WAIT_TIMEOUT,
        default: 30_000,
        description: 'Max ms to wait for the download to start and finish (default 30000).',
      },
    },
    result: '{id, url, filename, state, bytesReceived, totalBytes, error?, startedAt}',
    cli: { positionals: ['id'] },
    examples: ['tabctl download wait', 'tabctl download wait 12 --timeout-ms 120000'],
    requires: ['downloads'],
  }),
];
