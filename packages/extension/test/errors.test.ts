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
    ['something else', 'E_INTERNAL'],
  ])('%s → %s', (message, code) => {
    expect(toTabctlError(new Error(message)).code).toBe(code);
  });

  it('keeps TabctlErrors and stringifies non-errors', () => {
    const e = new TabctlError('E_TIMEOUT', 'x');
    expect(toTabctlError(e)).toBe(e);
    expect(toWireError('plain')).toEqual({ code: 'E_INTERNAL', message: 'plain' });
    expect(toWireError(new Error('No tab with id: 1')).hint).toMatch(/tab list/);
  });
});
