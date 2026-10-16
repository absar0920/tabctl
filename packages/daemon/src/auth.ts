import { timingSafeEqual } from 'node:crypto';
import { TabctlError } from '@tabctl/protocol';

export type Role = 'client' | 'extension';

export interface Authenticator {
  /** Rejects connections by HTTP `Origin` before the WebSocket upgrade (SPEC §3). */
  checkOrigin(role: Role, origin: string | undefined): TabctlError | undefined;
  /** Validates the token presented in `hello`. */
  checkToken(role: Role, token: string | undefined): TabctlError | undefined;
}

const EXTENSION_ORIGIN = /^(chrome|moz|safari-web)-extension:\/\/[^/]+\/?$/i;

export const isExtensionOrigin = (origin: string): boolean => EXTENSION_ORIGIN.test(origin);

export class TokenAuthenticator implements Authenticator {
  readonly #token: Buffer;
  readonly #requireExtensionToken: boolean;

  constructor(token: string, requireExtensionToken: boolean) {
    this.#token = Buffer.from(token, 'utf8');
    this.#requireExtensionToken = requireExtensionToken;
  }

  checkOrigin(role: Role, origin: string | undefined): TabctlError | undefined {
    if (role === 'extension') {
      return origin !== undefined && isExtensionOrigin(origin)
        ? undefined
        : new TabctlError(
            'E_UNAUTHORIZED',
            `Extension connections must come from a browser extension origin`,
            {
              hint: 'Only the tabctl browser extension may connect to /ext.',
            },
          );
    }
    // CLI/SDK clients send no Origin. Any browser-sent origin (http, https, file -> "null") is a
    // web page trying to reach the daemon, unless it is an extension page.
    if (origin === undefined || isExtensionOrigin(origin)) return undefined;
    return new TabctlError('E_UNAUTHORIZED', `Connections from web origin ${origin} are not allowed`, {
      hint: 'Web pages may not talk to tabctld. Use the tabctl CLI or SDK.',
    });
  }

  checkToken(role: Role, token: string | undefined): TabctlError | undefined {
    if (role === 'extension' && !this.#requireExtensionToken) return undefined;
    if (token !== undefined && this.#matches(token)) return undefined;
    if (role === 'extension') {
      return new TabctlError('E_UNAUTHORIZED', 'Missing or wrong pairing token', {
        hint: 'Copy ~/.config/tabctl/token into the extension options page ("Pairing token").',
      });
    }
    return new TabctlError('E_UNAUTHORIZED', token === undefined ? 'Missing token' : 'Wrong token');
  }

  #matches(token: string): boolean {
    const given = Buffer.from(token, 'utf8');
    return given.length === this.#token.length && timingSafeEqual(given, this.#token);
  }
}
