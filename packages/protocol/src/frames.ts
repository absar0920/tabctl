import type { WireError } from './errors.js';

/** Capabilities an extension instance may advertise (detected at runtime, browser dependent). */
export const CAPABILITIES = [
  'debugger',
  'tabGroups',
  'scripting',
  'downloads',
  'cookies',
  'pageCapture',
  'declarativeNetRequest',
  'webNavigation',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export type BrowserEngine = 'chromium' | 'gecko';

export interface InstanceInfo {
  instanceId: string;
  label: string;
  browser: { name: string; version: string; engine: BrowserEngine };
  profile?: string;
  extensionVersion: string;
  capabilities: string[];
}

/** client → daemon and daemon → extension. `target` (instance selector) is only used client → daemon. */
export interface RequestFrame {
  t: 'req';
  id: string;
  method: string;
  params?: Record<string, unknown>;
  target?: string;
  /**
   * Named agent group (`--group`, `TABCTL_GROUP`): the request works in that group only. Passed on to
   * the extension, and to every step of a daemon command (batch, script.exec).
   */
  group?: string;
  timeoutMs?: number;
  /**
   * daemon → extension only: the contents of the files of an `el.upload`, read by the daemon (which runs
   * on the browser's machine). Lets the extension set them without the debugger (Firefox). Absent when
   * the files are larger than {@link MAX_UPLOAD_BYTES} together.
   */
  files?: UploadFile[];
}

/** One file of an upload, as the daemon read it. */
export interface UploadFile {
  /** Base name, e.g. `report.pdf`. */
  name: string;
  /** MIME type guessed from the extension (`application/octet-stream` when unknown). */
  type: string;
  /** Modification time, epoch ms. */
  lastModified: number;
  /** File contents, base64. */
  data: string;
}

/** Largest total size of the files the daemon sends along with an `el.upload` (32 MiB). */
export const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;

const isUploadFile = (v: unknown): v is UploadFile =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as UploadFile).name === 'string' &&
  typeof (v as UploadFile).type === 'string' &&
  typeof (v as UploadFile).lastModified === 'number' &&
  typeof (v as UploadFile).data === 'string';

export interface SuccessResponseFrame {
  t: 'res';
  id: string;
  ok: true;
  result: unknown;
}

export interface ErrorResponseFrame {
  t: 'res';
  id: string;
  ok: false;
  error: WireError;
}

export type ResponseFrame = SuccessResponseFrame | ErrorResponseFrame;

/** extension → daemon → subscribed clients. */
export interface EventFrame {
  t: 'evt';
  event: string;
  instanceId?: string;
  data: unknown;
}

/**
 * First frame of a client, and the extension's answer to the daemon's {@link ChallengeFrame}. Clients
 * present the `token`; extensions never send it: they prove they know it with
 * `proof = HMAC-SHA256(token, extensionProofInput(challenge.nonce, nonce))` (hex).
 */
export interface HelloFrame {
  t: 'hello';
  v: 1;
  role: 'client' | 'extension';
  token?: string;
  /** Extension: fresh random nonce (hex) the daemon's welcome proof must cover. */
  nonce?: string;
  /** Extension: HMAC proof of the pairing token (absent when the extension has no token). */
  proof?: string;
  instance?: InstanceInfo;
  client?: { name: string; version: string };
}

export interface WelcomeFrame {
  t: 'welcome';
  v: 1;
  daemonVersion: string;
  instanceId?: string;
  /**
   * Extension connections: the daemon's proof that it knows the pairing token,
   * `HMAC-SHA256(token, daemonProofInput(hello.nonce, challenge.nonce))` (hex). The extension serves no
   * request before it checked this.
   */
  proof?: string;
}

/** Daemon → extension, first frame on `/ext`: a fresh random nonce (hex) for mutual authentication. */
export interface ChallengeFrame {
  t: 'challenge';
  v: 1;
  nonce: string;
}

/** What the extension signs: binds the daemon's challenge and the extension's own nonce. */
export const extensionProofInput = (daemonNonce: string, extensionNonce: string): string =>
  `tabctl-extension|${daemonNonce}|${extensionNonce}`;

/** What the daemon signs (different prefix and order: a proof can never be reflected back). */
export const daemonProofInput = (extensionNonce: string, daemonNonce: string): string =>
  `tabctl-daemon|${extensionNonce}|${daemonNonce}`;

/** Nonces are 32 random bytes in hex; anything else is refused. */
export const isPairingNonce = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export interface PingFrame {
  t: 'ping';
  ts: number;
}

export interface PongFrame {
  t: 'pong';
  ts: number;
}

export type Frame =
  | RequestFrame
  | ResponseFrame
  | EventFrame
  | HelloFrame
  | WelcomeFrame
  | ChallengeFrame
  | PingFrame
  | PongFrame;

export type FrameType = Frame['t'];

const FRAME_TYPES = new Set<string>(['req', 'res', 'evt', 'hello', 'welcome', 'challenge', 'ping', 'pong']);

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Structural check of a decoded frame. Cheap: only verifies the discriminator and the fields every
 * consumer relies on; method params are validated separately against the command registry.
 */
export function isFrame(value: unknown): value is Frame {
  if (!isObject(value) || typeof value.t !== 'string' || !FRAME_TYPES.has(value.t)) return false;
  switch (value.t) {
    case 'req':
      return (
        typeof value.id === 'string' &&
        typeof value.method === 'string' &&
        (value.params === undefined || isObject(value.params)) &&
        (value.target === undefined || typeof value.target === 'string') &&
        (value.group === undefined || isGroupName(value.group)) &&
        (value.files === undefined || (Array.isArray(value.files) && value.files.every(isUploadFile))) &&
        (value.timeoutMs === undefined || (typeof value.timeoutMs === 'number' && value.timeoutMs > 0))
      );
    case 'res':
      return (
        typeof value.id === 'string' &&
        (value.ok === true ||
          (value.ok === false &&
            isObject(value.error) &&
            typeof value.error.code === 'string' &&
            typeof value.error.message === 'string'))
      );
    case 'evt':
      return typeof value.event === 'string';
    case 'hello':
      return value.v === 1 && (value.role === 'client' || value.role === 'extension');
    case 'welcome':
      return value.v === 1 && typeof value.daemonVersion === 'string';
    case 'challenge':
      return value.v === 1 && typeof value.nonce === 'string';
    default:
      return typeof value.ts === 'number';
  }
}

/** Parses a text frame; returns `undefined` for invalid JSON or malformed frames. */
export function decodeFrame(text: string): Frame | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  return isFrame(value) ? value : undefined;
}

export function encodeFrame(frame: Frame): string {
  return JSON.stringify(frame);
}

export const okResponse = (id: string, result: unknown): SuccessResponseFrame => ({
  t: 'res',
  id,
  ok: true,
  result,
});
export const errorResponse = (id: string, error: WireError): ErrorResponseFrame => ({
  t: 'res',
  id,
  ok: false,
  error,
});

/** Longest agent group name (`--group`). */
export const MAX_GROUP_NAME_LENGTH = 40;

/** A usable agent group name: 1–40 characters after trimming, no line breaks. */
export function isGroupName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() === value &&
    value.length > 0 &&
    value.length <= MAX_GROUP_NAME_LENGTH &&
    !/[\r\n]/.test(value)
  );
}

/** Title of a named agent group: the configured group title, a separator, then the name. */
export function namedGroupTitle(baseTitle: string, name: string): string {
  return `${baseTitle} · ${name}`;
}
