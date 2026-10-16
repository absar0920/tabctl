import { ErrorCode, TabctlError } from './errors.js';

/**
 * Daemon bind/connect addresses (pure helpers shared by daemon, client and CLI).
 *
 * The daemon speaks plain `ws://`: the client token in `hello` and every page byte would cross the network
 * in clear text on a non-loopback bind, so such a bind needs an explicit opt-in (`insecureRemote`). The
 * supported remote paths keep the daemon on loopback: an SSH tunnel, or a TLS-terminating reverse proxy
 * that clients and extensions reach over `wss://`.
 */

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|localhost|::1|\[::1\])$/i;
const WILDCARD_V4 = /^0\.0\.0\.0$/;
const WILDCARD_V6 = /^(::|\[::\])$/;

/** 127.0.0.0/8, localhost or ::1. */
export const isLoopbackHost = (host: string): boolean => LOOPBACK.test(host);

/** "Every interface" (0.0.0.0, ::): reachable from this machine through loopback. */
export const isWildcardHost = (host: string): boolean =>
  host === '' || WILDCARD_V4.test(host) || WILDCARD_V6.test(host);

/** The address a process on this machine dials to reach a daemon bound to `host`. */
export function connectHostFor(host: string): string {
  if (host === '' || WILDCARD_V4.test(host)) return '127.0.0.1';
  if (WILDCARD_V6.test(host)) return '::1';
  return host;
}

/** `host` as written in a URL (IPv6 literals in brackets). */
export const urlHost = (host: string): string =>
  host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;

/** Example tunnel command for the refusal hint and the docs. */
export const SSH_TUNNEL_EXAMPLE = 'ssh -N -L 47321:127.0.0.1:47321 <server>';

/**
 * Why the daemon refuses to bind `host`, or undefined when it may: a non-loopback bind sends the client
 * token and all traffic unencrypted, so it needs `insecureRemote`.
 */
export function remoteBindError(host: string, insecureRemote: boolean): TabctlError | undefined {
  if (isLoopbackHost(host) || insecureRemote) return undefined;
  return new TabctlError(
    ErrorCode.InvalidParams,
    `Refusing to listen on ${host}: the daemon speaks unencrypted ws://, so the client token and all page data would cross the network in clear text`,
    {
      hint: `Keep the daemon on 127.0.0.1 and reach it through an SSH tunnel (${SSH_TUNNEL_EXAMPLE}) or a TLS-terminating reverse proxy (wss://). On a network you fully trust, pass --insecure-remote (config insecureRemote: true).`,
    },
  );
}

/** The warning printed and logged when a daemon listens on a non-loopback address anyway. */
export const insecureRemoteWarning = (host: string, port: number): string =>
  `WARNING: tabctld listens on ${urlHost(host)}:${port} without encryption (--insecure-remote). ` +
  'The client token and all page data cross the network in clear text; anyone on the path can read them and drive the browser. ' +
  `Prefer an SSH tunnel (${SSH_TUNNEL_EXAMPLE}) or a TLS-terminating reverse proxy (wss://).`;
