import { describe, expect, it } from 'vitest';
import { keyDefinition, parseChord } from '../src/background/drivers/keys.js';

describe('key chords', () => {
  it('parses named keys, letters, digits and punctuation', () => {
    expect(keyDefinition('Enter')).toEqual({ key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' });
    expect(keyDefinition('esc')).toMatchObject({ key: 'Escape', keyCode: 27 });
    expect(keyDefinition('arrowdown')).toMatchObject({ key: 'ArrowDown', code: 'ArrowDown' });
    expect(keyDefinition('a')).toEqual({ key: 'a', code: 'KeyA', keyCode: 65, text: 'a' });
    expect(keyDefinition('7')).toEqual({ key: '7', code: 'Digit7', keyCode: 55, text: '7' });
    expect(keyDefinition('!')).toMatchObject({ code: 'Digit1', keyCode: 49, text: '!' });
    expect(keyDefinition('/')).toMatchObject({ code: 'Slash', keyCode: 191 });
    expect(keyDefinition('F12')).toEqual({ key: 'F12', code: 'F12', keyCode: 123 });
    expect(keyDefinition('é')).toEqual({ key: 'é', code: '', keyCode: 0, text: 'é' });
    expect(() => keyDefinition('Nope')).toThrow(expect.objectContaining({ code: 'E_INVALID_PARAMS' }));
  });

  it('parses modifiers and drops text for shortcuts', () => {
    expect(parseChord('Control+A')).toMatchObject({
      modifiers: ['Control'],
      modifierBits: 2,
      key: { key: 'A', code: 'KeyA' },
    });
    expect(parseChord('Control+a').key.text).toBeUndefined();
    expect(parseChord('Shift+a').key).toMatchObject({ key: 'A', text: 'A' });
    expect(parseChord('cmd+shift+Tab')).toMatchObject({ modifiers: ['Meta', 'Shift'], modifierBits: 12 });
    expect(parseChord('+').key.key).toBe('+');
    expect(parseChord('Control++')).toMatchObject({ modifiers: ['Control'], key: { key: '+' } });
    expect(() => parseChord('Hyper+a')).toThrow(/modifier/);
    expect(() => parseChord('')).toThrow(expect.objectContaining({ code: 'E_INVALID_PARAMS' }));
  });
});
