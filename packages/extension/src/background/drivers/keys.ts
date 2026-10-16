import { TabctlError } from '@tabctl/protocol';

/** CDP modifier bit mask (Input.dispatchKeyEvent / dispatchMouseEvent `modifiers`). */
export const MODIFIER_BITS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 } as const;
export type Modifier = keyof typeof MODIFIER_BITS;

export interface KeyDefinition {
  /** DOM `KeyboardEvent.key`. */
  key: string;
  /** DOM `KeyboardEvent.code`. */
  code: string;
  /** Legacy `keyCode` (windowsVirtualKeyCode for CDP). */
  keyCode: number;
  /** Text the key inserts (printable keys and Enter), if any. */
  text?: string;
  /** DOM `KeyboardEvent.location` (1 = left, for modifiers). */
  location?: number;
}

export interface KeyChord {
  modifiers: Modifier[];
  /** CDP modifier bit mask of {@link modifiers}. */
  modifierBits: number;
  key: KeyDefinition;
}

const MODIFIER_ALIASES: Readonly<Record<string, Modifier>> = {
  alt: 'Alt',
  option: 'Alt',
  control: 'Control',
  ctrl: 'Control',
  meta: 'Meta',
  cmd: 'Meta',
  command: 'Meta',
  super: 'Meta',
  win: 'Meta',
  shift: 'Shift',
};

const NAMED: Readonly<Record<string, KeyDefinition>> = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  Insert: { key: 'Insert', code: 'Insert', keyCode: 45 },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  CapsLock: { key: 'CapsLock', code: 'CapsLock', keyCode: 20 },
  ContextMenu: { key: 'ContextMenu', code: 'ContextMenu', keyCode: 93 },
  Alt: { key: 'Alt', code: 'AltLeft', keyCode: 18, location: 1 },
  Control: { key: 'Control', code: 'ControlLeft', keyCode: 17, location: 1 },
  Meta: { key: 'Meta', code: 'MetaLeft', keyCode: 91, location: 1 },
  Shift: { key: 'Shift', code: 'ShiftLeft', keyCode: 16, location: 1 },
};

const NAMED_ALIASES: Readonly<Record<string, string>> = {
  return: 'Enter',
  esc: 'Escape',
  del: 'Delete',
  ins: 'Insert',
  ' ': 'Space',
  spacebar: 'Space',
  left: 'ArrowLeft',
  up: 'ArrowUp',
  right: 'ArrowRight',
  down: 'ArrowDown',
  pgup: 'PageUp',
  pgdn: 'PageDown',
};

const NAMED_LOWER = new Map(Object.keys(NAMED).map((k) => [k.toLowerCase(), k]));

/** US-layout punctuation: key → [code, keyCode]. */
const PUNCTUATION: Readonly<Record<string, readonly [string, number]>> = {
  '-': ['Minus', 189],
  _: ['Minus', 189],
  '=': ['Equal', 187],
  '+': ['Equal', 187],
  '[': ['BracketLeft', 219],
  '{': ['BracketLeft', 219],
  ']': ['BracketRight', 221],
  '}': ['BracketRight', 221],
  '\\': ['Backslash', 220],
  '|': ['Backslash', 220],
  ';': ['Semicolon', 186],
  ':': ['Semicolon', 186],
  "'": ['Quote', 222],
  '"': ['Quote', 222],
  ',': ['Comma', 188],
  '<': ['Comma', 188],
  '.': ['Period', 190],
  '>': ['Period', 190],
  '/': ['Slash', 191],
  '?': ['Slash', 191],
  '`': ['Backquote', 192],
  '~': ['Backquote', 192],
};
const SHIFTED_DIGITS = ')!@#$%^&*(';

/** Definition of a single key name (`Enter`, `a`, `F5`, `!`, ...). */
export function keyDefinition(name: string): KeyDefinition {
  const named = NAMED_LOWER.get(name.toLowerCase()) ?? NAMED_ALIASES[name.toLowerCase()];
  if (named) return { ...(NAMED[named] as KeyDefinition) };
  const fn = /^f([1-9]|1[0-9]|2[0-4])$/i.exec(name);
  if (fn) {
    const n = Number(fn[1]);
    return { key: `F${n}`, code: `F${n}`, keyCode: 111 + n };
  }
  if ([...name].length !== 1) {
    throw new TabctlError('E_INVALID_PARAMS', `Unknown key "${name}".`, {
      hint: 'Use a single character or a key name like Enter, Tab, Escape, ArrowDown, F5, Control+A.',
    });
  }
  if (/[a-z]/i.test(name)) {
    const upper = name.toUpperCase();
    return { key: name, code: `Key${upper}`, keyCode: upper.charCodeAt(0), text: name };
  }
  if (/[0-9]/.test(name)) return { key: name, code: `Digit${name}`, keyCode: name.charCodeAt(0), text: name };
  const shiftedDigit = SHIFTED_DIGITS.indexOf(name);
  if (shiftedDigit !== -1)
    return { key: name, code: `Digit${shiftedDigit}`, keyCode: 48 + shiftedDigit, text: name };
  const punct = PUNCTUATION[name];
  if (punct) return { key: name, code: punct[0], keyCode: punct[1], text: name };
  // Any other character (accents, emoji): no physical key, but still typeable as text.
  return { key: name, code: '', keyCode: 0, text: name };
}

/**
 * Parses a chord like `Control+Shift+K`, `Meta+a`, `Enter` or `+` (plus key itself). Modifier names are
 * case-insensitive (`ctrl`, `cmd`, `option` accepted).
 */
export function parseChord(input: string): KeyChord {
  const parts = input === '+' ? ['+'] : input.split('+');
  // `Control++` → ['Control', '', ''] means the plus key.
  if (parts.length > 1 && parts[parts.length - 1] === '' && parts[parts.length - 2] === '') {
    parts.splice(parts.length - 2, 2, '+');
  }
  const keyName = parts.pop() ?? '';
  if (!keyName) throw new TabctlError('E_INVALID_PARAMS', `Invalid key chord "${input}".`);
  const modifiers: Modifier[] = [];
  for (const part of parts) {
    const modifier = MODIFIER_ALIASES[part.toLowerCase()];
    if (!modifier) throw new TabctlError('E_INVALID_PARAMS', `Unknown modifier "${part}" in "${input}".`);
    if (!modifiers.includes(modifier)) modifiers.push(modifier);
  }
  const key = keyDefinition(keyName);
  if (key.text && modifiers.some((m) => m === 'Control' || m === 'Meta' || m === 'Alt')) delete key.text;
  if (key.text && modifiers.includes('Shift') && /^[a-z]$/.test(key.key)) {
    key.key = key.key.toUpperCase();
    key.text = key.key;
  }
  const modifierBits = modifiers.reduce((bits, m) => bits | MODIFIER_BITS[m], 0);
  return { modifiers, modifierBits, key };
}

/** One typing step: a key press for characters with a key definition, else raw text insertion. */
export type TypingStep = { key: KeyDefinition } | { text: string };

/** Splits text into typing steps (newline → Enter, tab → Tab; characters without a key → text). */
export function typingSteps(text: string): TypingStep[] {
  const steps: TypingStep[] = [];
  for (const char of text) {
    if (char === '\r') continue;
    if (char === '\n') steps.push({ key: keyDefinition('Enter') });
    else if (char === '\t') steps.push({ key: keyDefinition('Tab') });
    else {
      const key = keyDefinition(char);
      steps.push(key.keyCode === 0 ? { text: char } : { key });
    }
  }
  return steps;
}
