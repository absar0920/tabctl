import { describe, expect, it } from 'vitest';
import { compileUrlPattern } from '../src/background/tabs/url-pattern.js';

describe('compileUrlPattern', () => {
  it('supports substring, glob and regex', () => {
    expect(compileUrlPattern('dashboard')('https://x.test/dashboard?a')).toBe(true);
    expect(compileUrlPattern('*/dash*')('https://x.test/dashboard')).toBe(true);
    expect(compileUrlPattern('https://x.test/*')('https://y.test/a')).toBe(false);
    expect(compileUrlPattern('a.b*')('https://aXb.test')).toBe(false);
    expect(compileUrlPattern('/ord(er)?s\\/\\d+/i')('https://x.test/ORDERS/42')).toBe(true);
    expect(compileUrlPattern('/x/g')('x')).toBe(true);
    expect(compileUrlPattern('/x/g')('x')).toBe(true); // no lastIndex state
    expect(() => compileUrlPattern('/(/')).toThrow(expect.objectContaining({ code: 'E_INVALID_PARAMS' }));
  });
});
