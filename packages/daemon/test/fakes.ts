import { decodeFrame, type Frame, type InstanceInfo } from '@tabctl/protocol';
import { MemoryConfigStore } from '../src/config-store.js';
import type { ClientSession, Connection, ExtensionSession } from '../src/connection.js';
import { JsonLogger, MemoryLogSink } from '../src/logger.js';

let nextId = 1000;

export class FakeConnection implements Connection {
  readonly id = ++nextId;
  readonly remote = 'fake';
  readonly sent: string[] = [];
  closed: { code: number; reason: string } | undefined;
  bufferedAmount = 0;

  send(text: string): void {
    if (!this.closed) this.sent.push(text);
  }

  close(code: number, reason: string): void {
    this.closed ??= { code, reason };
  }

  frames(): Frame[] {
    return this.sent.map((s) => decodeFrame(s) as Frame);
  }

  last(): Frame | undefined {
    return this.frames().at(-1);
  }
}

export const info = (id: string, overrides: Partial<InstanceInfo> = {}): InstanceInfo => ({
  instanceId: id,
  label: id,
  browser: { name: 'chrome', version: '1', engine: 'chromium' },
  extensionVersion: '0.1.0',
  capabilities: ['debugger', 'tabGroups', 'scripting'],
  ...overrides,
});

export const extSession = (id: string, overrides: Partial<InstanceInfo> = {}): ExtensionSession => ({
  role: 'extension',
  conn: new FakeConnection(),
  info: info(id, overrides),
  connectedAt: Date.now(),
  pending: new Set(),
});

export const clientSession = (): ClientSession => ({
  role: 'client',
  conn: new FakeConnection(),
  client: undefined,
  inflight: new Set(),
  subscriptions: [],
});

export const fake = (conn: Connection): FakeConnection => conn as FakeConnection;

export const memoryLogger = () => {
  const sink = new MemoryLogSink();
  return { sink, log: new JsonLogger('debug', [sink]) };
};

export const memoryConfig = (initial = {}) => new MemoryConfigStore(initial);
