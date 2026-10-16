import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { daemonProofInput, extensionProofInput, isPairingNonce, TabctlError } from '@tabctl/protocol';

export type Role = 'client' | 'extension';

export interface Authenticator {
  /** Rejects connections by HTTP `Origin` before the WebSocket upgrade (SPEC §3). */
  checkOrigin(role: Role, origin: string | undefined): TabctlError | undefined;
  /** Validates the token a client presents in `hello`. */
  checkToken(role: Role, token: string | undefined): TabctlError | undefined;
  /** A fresh challenge nonce for an extension connection. */
  challenge(): string;
  /**
   * Validates an extension's `hello` against the challenge: a proof of the pairing token is required
   * unless pairing is optional, and a wrong one is always refused.
   */
  checkExtension(challenge: string, hello: { nonce?: string; proof?: string }): TabctlError | undefined;
  /** The daemon's proof for the extension's nonce (sent in `welcome`). */
  daemonProof(extensionNonce: string, challenge: string): string;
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
    if (role === 'extension') {
      // Extensions never send the token (a fake daemon would collect it): see checkExtension.
      return new TabctlError('E_UNAUTHORIZED', 'Extensions authenticate with a proof, not the token', {
        hint: 'Update the tabctl extension to the version of this daemon.',
      });
    }
    if (token !== undefined && this.#matches(token)) return undefined;
    return new TabctlError('E_UNAUTHORIZED', token === undefined ? 'Missing token' : 'Wrong token');
  }

  challenge(): string {
    return randomBytes(32).toString('hex');
  }

  checkExtension(challenge: string, hello: { nonce?: string; proof?: string }): TabctlError | undefined {
    if (hello.proof === undefined) {
      if (!this.#requireExtensionToken) return undefined;
      return new TabctlError('E_UNAUTHORIZED', 'This daemon requires the pairing token', {
        hint: 'Copy ~/.config/tabctl/token into the extension options page ("Pairing token"); `tabctl launch` does this by itself.',
      });
    }
    const expected =
      isPairingNonce(hello.nonce) && typeof hello.proof === 'string'
        ? this.#hmac(extensionProofInput(challenge, hello.nonce))
        : undefined;
    const given = Buffer.from(String(hello.proof), 'utf8');
    if (expected && given.length === expected.length && timingSafeEqual(given, expected)) return undefined;
    return new TabctlError('E_UNAUTHORIZED', 'Wrong pairing token', {
      hint: 'Copy ~/.config/tabctl/token into the extension options page ("Pairing token").',
    });
  }

  daemonProof(extensionNonce: string, challenge: string): string {
    return this.#hmac(daemonProofInput(extensionNonce, challenge)).toString('utf8');
  }

  /** HMAC-SHA256 with the token as key, as lowercase hex (bytes of the hex string). */
  #hmac(input: string): Buffer {
    return Buffer.from(createHmac('sha256', this.#token).update(input).digest('hex'), 'utf8');
  }

  #matches(token: string): boolean {
    const given = Buffer.from(token, 'utf8');
    return given.length === this.#token.length && timingSafeEqual(given, this.#token);
  }
}
