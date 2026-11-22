import { TabctlError } from '@tabctl/protocol';
import { describe, expect, it } from 'vitest';
import { toTabctlError, toWireError } from '../src/background/dispatch/errors.js';

describe('browser error mapping', () => {
  it.each([
    ['No tab with id: 12.', 'E_TAB_NOT_FOUND'],
    ['Invalid tab ID: 12', 'E_TAB_NOT_FOUND'],
    ['No group with id: 3.', 'E_NO_GROUP'],
    ['Cannot access a chrome:// URL', 'E_PERMISSION'],
    ['Missing host permission for the tab', 'E_PERMISSION'],
    ['The extensions gallery cannot be scripted.', 'E_PERMISSION'],
    ['Another debugger is already attached to the tab with id: 4.', 'E_PERMISSION'],
    ['Tabs cannot be edited right now (user may be dragging a tab).', 'E_INTERNAL'],
    ['Frame with ID 0 was removed.', 'E_NAVIGATION'],
    ['Frame with ID 0 is showing error page', 'E_NAVIGATION'],
    ['Cannot access a chrome-extension:// URL of different extension', 'E_PERMISSION'],
    ['Illegal URL: data:text/html,<input type=file>', 'E_PERMISSION'],
    ['something else', 'E_INTERNAL'],
  ])('%s → %s', (message, code) => {
    expect(toTabctlError(new Error(message)).code).toBe(code);
  });

  it('explains the cases a generic hint would get wrong', () => {
    expect(
      toWireError(new Error('Cannot access a chrome-extension:// URL of different extension')).hint,
    ).toMatch(/frame of another extension/);
    expect(toWireError(new Error('Frame with ID 0 is showing error page')).hint).toMatch(/error page/);
    expect(toWireError(new Error('Illegal URL: data:,x')).hint).toMatch(/data:/);
  });

  it('keeps TabctlErrors and stringifies non-errors', () => {
    const e = new TabctlError('E_TIMEOUT', 'x');
    expect(toTabctlError(e)).toBe(e);
    expect(toWireError('plain')).toEqual({ code: 'E_INTERNAL', message: 'plain' });
    expect(toWireError(new Error('No tab with id: 1')).hint).toMatch(/tab list/);
  });
});
