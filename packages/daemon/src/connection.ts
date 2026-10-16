import type { InstanceInfo } from '@tabctl/protocol';

/** Transport-neutral view of one WebSocket (fakes implement it in unit tests). */
export interface Connection {
  /** Process-unique id, for logs. */
  readonly id: number;
  /** Remote address, for logs. */
  readonly remote: string;
  /** Sends one text frame; a no-op once the connection is closing. */
  send(text: string): void;
  close(code: number, reason: string): void;
  /** Bytes queued for sending (backpressure signal for event fan-out). */
  readonly bufferedAmount: number;
}

/** WebSocket close codes used by tabctld (4xxx = application specific, mirrors HTTP status). */
export const CloseCode = {
  Normal: 1000,
  GoingAway: 1001,
  BadRequest: 4400,
  Unauthorized: 4401,
  HandshakeTimeout: 4408,
  Replaced: 4409,
} as const;

/** Something in flight for a client that must be abandoned when the client goes away. */
export interface Cancelable {
  cancel(): void;
}

export interface EventFilter {
  /** Event names, or prefixes ending in `.`; empty = all events. */
  readonly patterns: readonly string[];
  /** Only events from this instance. */
  readonly instanceId: string | undefined;
}

export interface ClientSession {
  readonly role: 'client';
  readonly conn: Connection;
  readonly client: { name: string; version: string } | undefined;
  readonly inflight: Set<Cancelable>;
  /** Active event subscriptions of this connection. */
  readonly subscriptions: EventFilter[];
}

export interface ExtensionSession {
  readonly role: 'extension';
  readonly conn: Connection;
  readonly info: InstanceInfo;
  readonly connectedAt: number;
  /** Daemon-side ids of requests forwarded to this instance and not answered yet. */
  readonly pending: Set<string>;
}

export type Session = ClientSession | ExtensionSession;
