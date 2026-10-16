import {
  decodeFrame,
  encodeFrame,
  formatIssues,
  type HelloFrame,
  type InstanceInfo,
  isPairingNonce,
  type ObjectSchema,
  PROTOCOL_VERSION,
  TABCTL_VERSION,
  TabctlError,
  validate,
} from '@tabctl/protocol';
import type { Authenticator, Role } from './auth.js';
import {
  type ClientSession,
  CloseCode,
  type Connection,
  type ExtensionSession,
  type Session,
} from './connection.js';
import type { EventBus } from './events.js';
import type { InstanceRegistry } from './instances.js';
import type { Logger } from './logger.js';
import type { Router } from './router.js';

/** Owns the lifecycle of every connection: handshake, frame dispatch, cleanup. */
export interface ConnectionHub {
  open(conn: Connection, role: Role): void;
  message(conn: Connection, text: string): void;
  closed(conn: Connection): void;
  /** Closes every connection (daemon shutdown). */
  closeAll(code: number, reason: string): void;
  readonly connectionCount: number;
}

export interface HubOptions {
  handshakeTimeoutMs: number;
}

interface Handshake {
  readonly role: Role;
  readonly timer: NodeJS.Timeout;
  /** Extension connections: the nonce of the challenge sent on open. */
  readonly challenge?: string;
}

type State = Handshake | Session;

const isSession = (state: State): state is Session => 'conn' in state;

const RES_START = '{"t":"res"';

const STRING = { type: 'string' } as const;
const INSTANCE_SCHEMA: ObjectSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    instanceId: { type: 'string', minLength: 1, maxLength: 200 },
    label: { type: 'string', maxLength: 200, default: '' },
    browser: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1 },
        version: { ...STRING, default: '' },
        engine: { type: 'string', enum: ['chromium', 'gecko'] },
      },
      required: ['name', 'engine'],
      additionalProperties: true,
    },
    profile: STRING,
    extensionVersion: { ...STRING, default: '' },
    capabilities: { type: 'array', items: STRING, default: [] },
  },
  required: ['instanceId', 'browser'],
};

/** Validates the instance description sent by an extension; an empty label falls back to the browser name. */
export function parseInstanceInfo(value: unknown): InstanceInfo {
  const result = validate<InstanceInfo>(INSTANCE_SCHEMA, value ?? {});
  if (!result.ok) {
    throw new TabctlError('E_BAD_REQUEST', `Invalid instance info: ${formatIssues(result.errors)}`);
  }
  const info = result.value;
  if (info.label.trim() === '') info.label = info.browser.name;
  return info;
}

export class DefaultConnectionHub implements ConnectionHub {
  readonly #states = new Map<Connection, State>();
  readonly #auth: Authenticator;
  readonly #instances: InstanceRegistry;
  readonly #router: Router;
  readonly #events: EventBus;
  readonly #log: Logger;
  readonly #options: HubOptions;

  constructor(
    auth: Authenticator,
    instances: InstanceRegistry,
    router: Router,
    events: EventBus,
    log: Logger,
    options: HubOptions,
  ) {
    this.#auth = auth;
    this.#instances = instances;
    this.#router = router;
    this.#events = events;
    this.#log = log;
    this.#options = options;
  }

  get connectionCount(): number {
    return this.#states.size;
  }

  open(conn: Connection, role: Role): void {
    const timer = setTimeout(() => {
      this.#reject(conn, new TabctlError('E_BAD_REQUEST', 'No hello received'), CloseCode.HandshakeTimeout);
    }, this.#options.handshakeTimeoutMs);
    if (role === 'extension') {
      // Mutual authentication (SPEC §3): the extension proves it knows the pairing token for this
      // nonce, the welcome proves the daemon knows it too. The token itself never crosses the wire.
      const challenge = this.#auth.challenge();
      this.#states.set(conn, { role, timer, challenge });
      conn.send(encodeFrame({ t: 'challenge', v: PROTOCOL_VERSION, nonce: challenge }));
    } else {
      this.#states.set(conn, { role, timer });
    }
  }

  message(conn: Connection, text: string): void {
    const state = this.#states.get(conn);
    if (!state) return;
    if (!isSession(state)) {
      this.#hello(conn, state, text);
    } else if (state.role === 'extension') {
      this.#extensionMessage(state, text);
    } else {
      this.#clientMessage(state, text);
    }
  }

  closed(conn: Connection): void {
    const state = this.#states.get(conn);
    if (!state) return;
    this.#states.delete(conn);
    if (!isSession(state)) {
      clearTimeout(state.timer);
      return;
    }
    if (state.role === 'client') {
      this.#router.clientClosed(state);
      this.#events.unsubscribeAll(state);
      this.#log.debug('client disconnected', { conn: conn.id });
      return;
    }
    this.#detachExtension(state);
  }

  closeAll(code: number, reason: string): void {
    for (const conn of [...this.#states.keys()]) {
      conn.close(code, reason);
      this.closed(conn);
    }
  }

  // ---------------------------------------------------------------------------------------------

  #hello(conn: Connection, handshake: Handshake, text: string): void {
    const frame = decodeFrame(text);
    if (frame?.t !== 'hello') {
      const version = this.#peekVersion(text);
      const message =
        version !== undefined && version !== PROTOCOL_VERSION
          ? `Unsupported protocol version ${String(version)} (daemon speaks v${PROTOCOL_VERSION})`
          : 'The first frame must be a valid hello';
      this.#reject(conn, new TabctlError('E_BAD_REQUEST', message), CloseCode.BadRequest);
      return;
    }
    if (frame.role !== handshake.role) {
      this.#reject(
        conn,
        new TabctlError(
          'E_BAD_REQUEST',
          `role "${frame.role}" must connect to the ${frame.role === 'client' ? '/client' : '/ext'} path`,
        ),
        CloseCode.BadRequest,
      );
      return;
    }
    const denied =
      frame.role === 'extension'
        ? this.#auth.checkExtension(handshake.challenge ?? '', frame)
        : this.#auth.checkToken(frame.role, frame.token);
    if (denied) {
      this.#log.warn('handshake rejected', {
        conn: conn.id,
        remote: conn.remote,
        role: frame.role,
        reason: denied.message,
      });
      this.#reject(conn, denied, CloseCode.Unauthorized);
      return;
    }
    clearTimeout(handshake.timer);
    if (frame.role === 'client') this.#acceptClient(conn, frame);
    else this.#acceptExtension(conn, frame, handshake.challenge ?? '');
  }

  #acceptClient(conn: Connection, hello: HelloFrame): void {
    const session: ClientSession = {
      role: 'client',
      conn,
      client: hello.client,
      inflight: new Set(),
      subscriptions: [],
    };
    this.#states.set(conn, session);
    conn.send(encodeFrame({ t: 'welcome', v: PROTOCOL_VERSION, daemonVersion: TABCTL_VERSION }));
    this.#log.debug('client connected', { conn: conn.id, client: hello.client });
  }

  #acceptExtension(conn: Connection, hello: HelloFrame, challenge: string): void {
    let info: InstanceInfo;
    try {
      info = parseInstanceInfo(hello.instance);
    } catch (error) {
      this.#reject(conn, TabctlError.from(error), CloseCode.BadRequest);
      return;
    }
    const session: ExtensionSession = {
      role: 'extension',
      conn,
      info,
      connectedAt: Date.now(),
      pending: new Set(),
    };
    this.#states.set(conn, session);
    const replaced = this.#instances.add(session);
    if (replaced) {
      // Same instance reconnected before its old socket was reaped.
      this.#states.delete(replaced.conn);
      this.#router.extensionClosed(replaced);
      replaced.conn.close(CloseCode.Replaced, 'Replaced by a newer connection of the same instance');
    }
    conn.send(
      encodeFrame({
        t: 'welcome',
        v: PROTOCOL_VERSION,
        daemonVersion: TABCTL_VERSION,
        instanceId: info.instanceId,
        ...(isPairingNonce(hello.nonce) ? { proof: this.#auth.daemonProof(hello.nonce, challenge) } : {}),
      }),
    );
    this.#log.info('browser instance connected', {
      conn: conn.id,
      instanceId: info.instanceId,
      label: info.label,
      browser: info.browser,
      replaced: replaced !== undefined,
    });
    this.#events.publish('instance.connected', info.instanceId, info);
  }

  #detachExtension(session: ExtensionSession): void {
    this.#router.extensionClosed(session);
    if (!this.#instances.remove(session)) return;
    this.#log.info('browser instance disconnected', { instanceId: session.info.instanceId });
    this.#events.publish('instance.disconnected', session.info.instanceId, {
      instanceId: session.info.instanceId,
    });
  }

  #extensionMessage(session: ExtensionSession, text: string): void {
    if (text.startsWith(RES_START)) {
      this.#router.handleExtensionResponse(session, text);
      return;
    }
    const frame = decodeFrame(text);
    switch (frame?.t) {
      case 'evt':
        this.#events.publish(frame.event, session.info.instanceId, frame.data);
        return;
      case 'res':
        this.#router.handleExtensionResponse(session, text);
        return;
      case 'ping':
        session.conn.send(encodeFrame({ t: 'pong', ts: frame.ts }));
        return;
      case 'pong':
        return;
      default:
        this.#log.warn('unexpected frame from extension', {
          instanceId: session.info.instanceId,
          sample: text.slice(0, 200),
        });
    }
  }

  #clientMessage(session: ClientSession, text: string): void {
    const frame = decodeFrame(text);
    switch (frame?.t) {
      case 'req':
        this.#router.handleClientRequest(session, frame);
        return;
      case 'ping':
        session.conn.send(encodeFrame({ t: 'pong', ts: frame.ts }));
        return;
      case 'pong':
        return;
      default: {
        const id = this.#peekId(text);
        if (id !== undefined) {
          session.conn.send(
            encodeFrame({
              t: 'res',
              id,
              ok: false,
              error: new TabctlError('E_BAD_REQUEST', 'Malformed request frame').toWire(),
            }),
          );
        } else {
          this.#log.debug('ignored malformed client frame', { conn: session.conn.id });
        }
      }
    }
  }

  #reject(conn: Connection, error: TabctlError, code: number): void {
    const state = this.#states.get(conn);
    if (state && !isSession(state)) clearTimeout(state.timer);
    this.#states.delete(conn);
    conn.send(encodeFrame({ t: 'res', id: 'hello', ok: false, error: error.toWire() }));
    conn.close(code, error.code);
  }

  #peek(text: string): Record<string, unknown> | undefined {
    try {
      const value: unknown = JSON.parse(text);
      return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  }

  #peekVersion(text: string): unknown {
    const value = this.#peek(text);
    return value?.t === 'hello' ? value.v : undefined;
  }

  #peekId(text: string): string | undefined {
    const id = this.#peek(text)?.id;
    return typeof id === 'string' ? id : undefined;
  }
}
