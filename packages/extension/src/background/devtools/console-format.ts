import type { ExceptionDetails, RemoteObject } from '../drivers/cdp.js';

/** Pure conversions of CDP console/log/exception events into tabctl console messages. */

export type ConsoleLevel = 'debug' | 'log' | 'info' | 'warn' | 'error';

export interface ConsoleMessage {
  level: ConsoleLevel;
  text: string;
  url?: string;
  line?: number;
  ts: number;
}

const RANK: Readonly<Record<ConsoleLevel, number>> = { debug: 0, log: 1, info: 1, warn: 2, error: 3 };

/** True when `level` is at least `minimum` (log and info rank equally). */
export const atLeast = (level: ConsoleLevel, minimum: ConsoleLevel | undefined): boolean =>
  minimum === undefined || RANK[level] >= RANK[minimum];

/** Maps CDP `Runtime.consoleAPICalled.type` and `Log.entryAdded.level` to tabctl levels. */
export function consoleLevel(type: string): ConsoleLevel {
  switch (type) {
    case 'debug':
    case 'trace':
    case 'verbose':
    case 'startGroupCollapsed':
      return 'debug';
    case 'info':
      return 'info';
    case 'warning':
    case 'warn':
      return 'warn';
    case 'error':
    case 'assert':
      return 'error';
    default:
      return 'log';
  }
}

interface PropertyPreview {
  name: string;
  type: string;
  value?: string;
  subtype?: string;
}

interface Preview {
  subtype?: string;
  overflow?: boolean;
  properties?: PropertyPreview[];
}

type RemoteArg = RemoteObject & { preview?: Preview };

const previewValue = (p: PropertyPreview): string =>
  p.type === 'string' ? JSON.stringify(p.value ?? '') : (p.value ?? p.type);

/** One console argument as text, like DevTools prints it (objects from their preview). */
export function formatRemote(arg: RemoteArg): string {
  switch (arg.type) {
    case 'string':
      return String(arg.value ?? '');
    case 'undefined':
      return 'undefined';
    case 'number':
    case 'boolean':
    case 'bigint':
      return arg.unserializableValue ?? String(arg.value);
    case 'symbol':
    case 'function':
      return arg.description ?? arg.type;
  }
  if (arg.subtype === 'null') return 'null';
  const preview = arg.preview;
  if (preview?.properties && arg.subtype !== 'node' && arg.subtype !== 'error') {
    const more = preview.overflow ? ', …' : '';
    if (arg.subtype === 'array' || arg.subtype === 'typedarray')
      return `[${preview.properties.map(previewValue).join(', ')}${more}]`;
    return `{${preview.properties.map((p) => `${p.name}: ${previewValue(p)}`).join(', ')}${more}}`;
  }
  return arg.description ?? String(arg.value ?? arg.type);
}

/** Applies printf-style substitutions (%s %d %i %f %o %O %c) of a first string argument. */
export function formatArgs(args: readonly RemoteArg[]): string {
  if (args.length === 0) return '';
  const [first, ...rest] = args;
  if (first?.type !== 'string' || !/%[sdifoOc]/.test(String(first.value)))
    return args.map(formatRemote).join(' ');
  let i = 0;
  const head = String(first.value).replace(/%([sdifoOc%])/g, (match, spec: string) => {
    if (spec === '%') return '%';
    const arg = rest[i];
    if (!arg) return match;
    i++;
    if (spec === 'c') return '';
    if (spec === 'd' || spec === 'i') return String(Math.trunc(Number(arg.value)));
    if (spec === 'f') return String(Number(arg.value));
    return formatRemote(arg);
  });
  return [head, ...rest.slice(i).map(formatRemote)].join(' ');
}

interface StackTrace {
  callFrames?: { url: string; lineNumber: number }[];
}

/** `Runtime.consoleAPICalled` → message. */
export function fromConsoleApi(params: {
  type: string;
  args: RemoteArg[];
  timestamp?: number;
  stackTrace?: StackTrace;
}): ConsoleMessage {
  const message: ConsoleMessage = {
    level: consoleLevel(params.type),
    text: formatArgs(params.args),
    ts: Math.round(params.timestamp ?? Date.now()),
  };
  const frame = params.stackTrace?.callFrames?.[0];
  if (frame?.url) {
    message.url = frame.url;
    message.line = frame.lineNumber + 1;
  }
  return message;
}

/** `Runtime.exceptionThrown` → error message (uncaught exceptions and rejections). */
export function fromException(params: {
  timestamp?: number;
  exceptionDetails: ExceptionDetails;
}): ConsoleMessage {
  const d = params.exceptionDetails;
  const description =
    d.exception?.description ?? (d.exception?.value !== undefined ? String(d.exception.value) : '');
  const text = description ? `${d.text === 'Uncaught' ? 'Uncaught ' : `${d.text} `}${description}` : d.text;
  const message: ConsoleMessage = {
    level: 'error',
    text: text.trim(),
    ts: Math.round(params.timestamp ?? Date.now()),
  };
  if (d.url) {
    message.url = d.url;
    if (d.lineNumber !== undefined) message.line = d.lineNumber + 1;
  }
  return message;
}

/** `Log.entryAdded` (browser-generated: network errors, CSP violations, interventions) → message. */
export function fromLogEntry(params: {
  entry: { level: string; text: string; url?: string; lineNumber?: number; timestamp?: number };
}): ConsoleMessage {
  const e = params.entry;
  const message: ConsoleMessage = {
    level: consoleLevel(e.level),
    text: e.text,
    ts: Math.round(e.timestamp ?? Date.now()),
  };
  if (e.url) message.url = e.url;
  if (e.lineNumber !== undefined) message.line = e.lineNumber + 1;
  return message;
}
