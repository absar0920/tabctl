export {
  type AutostartOptions,
  connectOrStart,
  type DaemonProcess,
  type DaemonSpawner,
  ensureDaemon,
  resolveDaemonEntry,
  spawnDetached,
} from './autostart.js';
export { type Channel, type ChannelFactory, type ChannelHandlers, openWebSocketChannel } from './channel.js';
export {
  type BatchResult,
  type BatchStep,
  type BatchStepResult,
  type CallOptions,
  type ClientOptions,
  type SubscribeOptions,
  TabctlClient,
} from './client.js';
export {
  configPaths,
  type DaemonEndpoint,
  type DiscoveryOptions,
  discover,
  type EndpointSource,
  isPidFileDaemonRunning,
  parseDaemonUrl,
} from './discovery.js';
export { EventStream, eventMatches } from './events.js';
