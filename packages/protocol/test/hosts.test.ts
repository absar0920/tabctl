import { describe, expect, it } from 'vitest';
import {
  connectHostFor,
  insecureRemoteWarning,
  isLoopbackHost,
  isWildcardHost,
  remoteBindError,
  urlHost,
} from '../src/index.js';

describe('daemon hosts', () => {
  it('classifies loopback and wildcard addresses', () => {
    expect(['127.0.0.1', '127.9.8.7', 'localhost', '::1', '[::1]'].every(isLoopbackHost)).toBe(true);
    expect(['0.0.0.0', '::', '10.0.0.1', 'example.com'].some(isLoopbackHost)).toBe(false);
    expect(['0.0.0.0', '::', '[::]', ''].every(isWildcardHost)).toBe(true);
    expect(['127.0.0.1', '::1', '10.0.0.1'].some(isWildcardHost)).toBe(false);
  });

  it('dials wildcard binds through loopback and brackets IPv6 in URLs', () => {
    expect(connectHostFor('0.0.0.0')).toBe('127.0.0.1');
    expect(connectHostFor('::')).toBe('::1');
    expect(connectHostFor('[::]')).toBe('::1');
    expect(connectHostFor('10.0.0.1')).toBe('10.0.0.1');
    expect(urlHost('::1')).toBe('[::1]');
    expect(urlHost('[::1]')).toBe('[::1]');
    expect(urlHost('127.0.0.1')).toBe('127.0.0.1');
  });

  it('refuses cleartext remote binds unless insecureRemote', () => {
    expect(remoteBindError('127.0.0.1', false)).toBeUndefined();
    expect(remoteBindError('::1', false)).toBeUndefined();
    expect(remoteBindError('0.0.0.0', true)).toBeUndefined();
    const error = remoteBindError('0.0.0.0', false);
    expect(error).toMatchObject({ code: 'E_INVALID_PARAMS' });
    expect(error?.hint).toMatch(/SSH tunnel.*wss:\/\/.*--insecure-remote/);
    expect(insecureRemoteWarning('::', 47321)).toMatch(
      /^WARNING: tabctld listens on \[::\]:47321 without encryption/,
    );
  });
});
