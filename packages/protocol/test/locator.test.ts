import { describe, expect, it } from 'vitest';
import { ErrorCode, type Locator, locatorToString, parseLocator, TabctlError } from '../src/index.js';

describe('parseLocator', () => {
  it.each<[string, Locator]>([
    ['e12k3f', { kind: 'ref', ref: 'e12k3f' }],
    ['  e1a00  ', { kind: 'ref', ref: 'e1a00' }],
    ['ref=e7zz9', { kind: 'ref', ref: 'e7zz9' }],
    // Untagged refs parse as refs (and then fail as not found), never as CSS.
    ['e12', { kind: 'ref', ref: 'e12' }],
    ['css=div > a', { kind: 'css', selector: 'div > a' }],
    ['#login', { kind: 'css', selector: '#login' }],
    ['.btn.primary', { kind: 'css', selector: '.btn.primary' }],
    ['[data-test="x"]', { kind: 'css', selector: '[data-test="x"]' }],
    ['input[type=email]', { kind: 'css', selector: 'input[type=email]' }],
    ['button', { kind: 'css', selector: 'button' }],
    ['e12x', { kind: 'css', selector: 'e12x' }],
    ['e121ab', { kind: 'css', selector: 'e121ab' }], // a tag starts with a letter: not e12 + "1ab"
    ['e12k3fx', { kind: 'css', selector: 'e12k3fx' }],
    ['text=Sign in', { kind: 'text', text: 'Sign in', exact: false }],
    ['text="Sign in"', { kind: 'text', text: 'Sign in', exact: true }],
    ["text='It\\'s'", { kind: 'text', text: "It's", exact: true }],
    ['text=a=b', { kind: 'text', text: 'a=b', exact: false }],
    ['role=button', { kind: 'role', role: 'button', exact: false, attrs: {} }],
    ['role=button[name="Save"]', { kind: 'role', role: 'button', name: 'Save', exact: false, attrs: {} }],
    ["role=link[name='Docs's]", { kind: 'role', role: 'link', name: 'Docs', exact: true, attrs: {} }],
    ['role=button[name="Save"i]', { kind: 'role', role: 'button', name: 'Save', exact: false, attrs: {} }],
    [
      'role=heading[level=2][name="Intro"]',
      { kind: 'role', role: 'heading', name: 'Intro', exact: false, attrs: { level: 2 } },
    ],
    [
      'role=checkbox[checked=false][disabled]',
      { kind: 'role', role: 'checkbox', exact: false, attrs: { checked: false, disabled: true } },
    ],
    ['role=tab[ selected = true ]', { kind: 'role', role: 'tab', exact: false, attrs: { selected: true } }],
    ['role=option[value=small]', { kind: 'role', role: 'option', exact: false, attrs: { value: 'small' } }],
    ['role=menu-item', { kind: 'role', role: 'menu-item', exact: false, attrs: {} }],
    ['role=button[name="a]b"]', { kind: 'role', role: 'button', name: 'a]b', exact: false, attrs: {} }],
    ['xpath=//div[@id="a"]', { kind: 'xpath', expression: '//div[@id="a"]' }],
    ['//button[text()="Go"]', { kind: 'xpath', expression: '//button[text()="Go"]' }],
    ['(//li)[2]', { kind: 'xpath', expression: '(//li)[2]' }],
  ])('%s', (input, expected) => {
    expect(parseLocator(input)).toEqual(expected);
  });

  it.each([
    '',
    '   ',
    'css=',
    'text=',
    'xpath=',
    'ref=x1',
    'role=',
    'role=Button',
    'role=button[name="unterminated]',
    'role=button[name="x"',
    'role=button name',
    'role=button[=1]',
    'role=button[level=2',
    'text="unterminated',
    'text="a" b',
  ])('rejects %j with E_INVALID_PARAMS', (input) => {
    let error: unknown;
    try {
      parseLocator(input);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(TabctlError);
    expect((error as TabctlError).code).toBe(ErrorCode.InvalidParams);
    expect((error as TabctlError).hint).toMatch(/css=/);
  });
});

describe('locatorToString', () => {
  it.each([
    'e3',
    'css=#a .b',
    'text=hello',
    'text="exact match"',
    'role=button[name="Save"s]',
    'role=heading[name="Intro"][level=2]',
    'role=checkbox[checked=false][disabled]',
    'role=option[value="small"]',
    'xpath=//a',
  ])('round-trips %s', (input) => {
    const parsed = parseLocator(input);
    expect(locatorToString(parsed)).toBe(input);
    expect(parseLocator(locatorToString(parsed))).toEqual(parsed);
  });

  it('canonicalizes shorthand forms', () => {
    expect(locatorToString(parseLocator('#a'))).toBe('css=#a');
    expect(locatorToString(parseLocator('//a'))).toBe('xpath=//a');
    expect(locatorToString(parseLocator('ref=e1'))).toBe('e1');
  });
});
