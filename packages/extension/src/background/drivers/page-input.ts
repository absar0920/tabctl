/**
 * Functions injected into pages by the ScriptingDriver. Each one is serialized by
 * `scripting.executeScript`, so it must be self-contained: no imports, no closures over module scope.
 * They return `{ ok, value | error }` instead of throwing, because browsers report injected exceptions
 * inconsistently.
 */

export type PageOutcome<T = unknown> =
  | { ok: true; value: T }
  | {
      ok: false;
      error: string;
      stack?: string | null;
      /** The world's Content-Security-Policy forbids evaluating strings (page CSP, or Firefox's MV3 content-script CSP). */
      evalBlocked?: boolean;
    };

/**
 * Evaluates `expression` with `args` in scope and serializes the result with the given serializer
 * source (`toJsonSafe`, passed as text because injected functions cannot close over imports).
 */
export function pageEvaluate(
  expression: string,
  args: unknown[],
  awaitPromise: boolean,
  serializerSource: string,
  maxBytes: number,
): unknown {
  const fail = (error: unknown) => ({
    ok: false,
    error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    stack: error instanceof Error ? (error.stack ?? null) : null,
  });
  /** `a.b["c"][0]` → ['a', 'b', 'c', '0']; undefined for anything that is not a plain property path. */
  const propertyPath = (source: string): string[] | undefined => {
    let rest = source.trim().replace(/;$/, '').trim();
    const root = /^[A-Za-z_$][\w$]*/.exec(rest);
    if (!root) return undefined;
    const keys = [root[0]];
    rest = rest.slice(root[0].length);
    const segment = /^\s*(?:\??\.\s*([A-Za-z_$][\w$]*)|(?:\?\.)?\[\s*(?:(\d+)|'([^'\\]*)'|"([^"\\]*)")\s*\])/;
    while (rest.length > 0) {
      const match = segment.exec(rest);
      if (!match) return undefined;
      keys.push(match[1] ?? match[2] ?? match[3] ?? match[4] ?? '');
      rest = rest.slice(match[0].length);
    }
    // Leading `window.` / `globalThis.` / `self.` name the global object itself.
    while (keys.length > 1 && ['window', 'globalThis', 'self'].includes(keys[0] as string)) keys.shift();
    return keys;
  };
  // Chromium throws EvalError; Firefox "call to Function() blocked by CSP" / "call to eval() blocked by CSP".
  const evalBlocked = (error: unknown) =>
    error instanceof EvalError ||
    (error instanceof Error && /blocked by CSP|Content Security Policy|unsafe-eval/i.test(error.message));
  let serialize: (value: unknown, max: number) => { json: string; type: string };
  let run: (args: unknown[]) => unknown;
  try {
    serialize = new Function(`return (${serializerSource});`)();
    try {
      run = new Function('args', `return (${expression}\n);`) as (args: unknown[]) => unknown;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // Not an expression but statements (`fetch(u); 1`): indirect eval yields the completion value,
      // like the devtools console and CDP Runtime.evaluate (global scope, no `args`).
      // biome-ignore lint/security/noGlobalEval: evaluating the caller's code is the point of js.eval
      const indirectEval = globalThis.eval; // called through a variable: global scope
      run = () => indirectEval(expression);
    }
  } catch (error) {
    if (!evalBlocked(error)) return fail(error);
    // The CSP forbids evaluating strings. A plain property path (`ytInitialData.contents`,
    // `document.title`, `a["b"][0]`) needs no evaluation: walk it from the global object instead.
    const path = propertyPath(expression);
    if (!path) return { ...fail(error), evalBlocked: true };
    run = () => {
      let value: unknown = globalThis;
      for (const key of path) {
        if (value === null || value === undefined) return undefined;
        value = (value as Record<string, unknown>)[key];
      }
      return value;
    };
    serialize = (value, max) => {
      const seen = new WeakSet<object>();
      const json =
        JSON.stringify(value, (_key, v: unknown) => {
          if (typeof v === 'bigint') return v.toString();
          if (typeof v === 'function') return `[Function ${(v as { name?: string }).name || 'anonymous'}]`;
          if (typeof Node !== 'undefined' && v instanceof Node) return `[${v.nodeName}]`;
          if (typeof v === 'object' && v !== null) {
            if (seen.has(v)) return '[Circular]';
            seen.add(v);
          }
          return v;
        }) ?? 'null';
      if (json.length > max) {
        throw new Error(
          `Result is too large (${json.length} bytes > ${max}). Read a deeper path, e.g. ${expression.trim()}.someField.`,
        );
      }
      const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
      return { json, type };
    };
  }
  const finish = (value: unknown) => {
    try {
      return { ok: true, value: serialize(value, maxBytes) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };
  try {
    const value = run(args);
    if (awaitPromise && value && typeof (value as PromiseLike<unknown>).then === 'function') {
      return Promise.resolve(value).then(finish, fail);
    }
    return finish(value);
  } catch (error) {
    return error instanceof Error && evalBlocked(error) ? { ...fail(error), evalBlocked: true } : fail(error);
  }
}

export interface SyntheticMouse {
  action: 'move' | 'down' | 'up' | 'click' | 'wheel';
  x: number;
  y: number;
  button: number;
  clickCount: number;
  modifiers: number;
  deltaX: number;
  deltaY: number;
}

/** Dispatches pointer/mouse events at viewport coordinates on the element under the point. */
export function pageMouse(input: SyntheticMouse): PageOutcome<string> {
  const target = document.elementFromPoint(input.x, input.y) ?? document.body ?? document.documentElement;
  if (!target) return { ok: false, error: 'The page has no document element.' };
  const m = input.modifiers;
  const buttonsMask = [1, 4, 2][input.button] ?? 1;
  const init = (detail: number, pressed: boolean): PointerEventInit => ({
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: input.x,
    clientY: input.y,
    screenX: input.x,
    screenY: input.y,
    button: input.button,
    buttons: pressed ? buttonsMask : 0,
    detail,
    altKey: (m & 1) !== 0,
    ctrlKey: (m & 2) !== 0,
    metaKey: (m & 4) !== 0,
    shiftKey: (m & 8) !== 0,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
  });
  const fire = (type: string, detail = 0, pressed = false) => {
    const Ctor = type.startsWith('pointer') ? PointerEvent : MouseEvent;
    return target.dispatchEvent(new Ctor(type, init(detail, pressed)));
  };
  const down = (detail: number) => {
    fire('pointerdown', detail, true);
    if (fire('mousedown', detail, true) && target instanceof HTMLElement)
      target.focus({ preventScroll: true });
  };
  const up = (detail: number) => {
    fire('pointerup', detail);
    fire('mouseup', detail);
  };
  switch (input.action) {
    case 'move':
      fire('pointermove');
      fire('mousemove');
      break;
    case 'down':
      down(input.clickCount);
      break;
    case 'up':
      up(input.clickCount);
      break;
    case 'wheel':
      target.dispatchEvent(
        new WheelEvent('wheel', { ...init(0, false), deltaX: input.deltaX, deltaY: input.deltaY }),
      );
      window.scrollBy(input.deltaX, input.deltaY);
      break;
    case 'click':
      fire('pointermove');
      fire('mousemove');
      for (let i = 1; i <= input.clickCount; i++) {
        down(i);
        up(i);
        if (input.button === 2) fire('contextmenu', i);
        else if (input.button === 0) fire('click', i);
        else fire('auxclick', i);
        if (i === 2 && input.button === 0) fire('dblclick', 2);
      }
      break;
  }
  return { ok: true, value: target.tagName.toLowerCase() };
}

export interface SyntheticKey {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
  location?: number;
  modifiers: number;
}

/**
 * Synthetic keyboard input on the focused element (through shadow roots and same-origin iframes). With
 * `key`, dispatches keydown/keypress/keyup and applies the default action the browser would not run for
 * untrusted events (insert text, Backspace, Delete, Enter submits forms, Tab moves focus). With `text`
 * only, inserts the text. Uses tag names instead of `instanceof` because iframe nodes come from another
 * realm.
 */
export function pageKeyboard(op: { key?: SyntheticKey; text?: string }): PageOutcome<null> {
  let target: Element = document.activeElement ?? document.body;
  for (;;) {
    const shadowActive = target.shadowRoot?.activeElement;
    if (shadowActive) {
      target = shadowActive;
      continue;
    }
    if (target.tagName === 'IFRAME' || target.tagName === 'FRAME') {
      let inner: Element | null = null;
      try {
        const doc = (target as HTMLIFrameElement).contentDocument;
        if (doc?.activeElement && doc.activeElement !== doc.body) inner = doc.activeElement;
      } catch {
        inner = null;
      }
      if (inner) {
        target = inner;
        continue;
      }
    }
    break;
  }
  const doc = target.ownerDocument;
  const tag = target.tagName;
  const isField = (el: Element): el is HTMLInputElement | HTMLTextAreaElement =>
    (el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' &&
        /^(text|search|url|tel|email|password|number|)$/i.test((el as HTMLInputElement).type))) &&
    !(el as HTMLInputElement).readOnly &&
    !(el as HTMLInputElement).disabled;
  const isEditableHost = (el: Element) => (el as HTMLElement).isContentEditable === true;
  const inputEvent = (el: Element, inputType: string, data: string | null) =>
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType, data }));
  const insert = (text: string) => {
    if (isField(target)) {
      const el = target;
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? el.value.length;
      const before = new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        composed: true,
        inputType: 'insertText',
        data: text,
      });
      if (!el.dispatchEvent(before)) return;
      try {
        el.setRangeText(text, start, end, 'end');
      } catch {
        el.value += text; // type=number/email have no selection API
      }
      inputEvent(el, 'insertText', text);
    } else if (isEditableHost(target)) {
      doc.execCommand('insertText', false, text);
    }
  };
  const remove = (forward: boolean) => {
    if (isField(target)) {
      const el = target;
      let start = el.selectionStart ?? el.value.length;
      let end = el.selectionEnd ?? el.value.length;
      if (start === end) {
        if (forward) end = Math.min(el.value.length, end + 1);
        else start = Math.max(0, start - 1);
      }
      try {
        el.setRangeText('', start, end, 'end');
      } catch {
        el.value = el.value.slice(0, -1);
      }
      inputEvent(el, forward ? 'deleteContentForward' : 'deleteContentBackward', null);
    } else if (isEditableHost(target)) {
      doc.execCommand(forward ? 'forwardDelete' : 'delete');
    }
  };
  const moveFocus = (backward: boolean) => {
    const all = [
      ...doc.querySelectorAll<HTMLElement>(
        'a[href],button,input,select,textarea,[tabindex],[contenteditable=""],[contenteditable="true"]',
      ),
    ].filter(
      (el) => el.tabIndex >= 0 && !(el as HTMLInputElement).disabled && el.getClientRects().length > 0,
    );
    const i = all.indexOf(target as HTMLElement);
    const next = all[(i + (backward ? -1 : 1) + all.length) % all.length];
    next?.focus();
  };

  if (op.key === undefined) {
    if (op.text) insert(op.text);
    return { ok: true, value: null };
  }
  const k = op.key;
  const init: KeyboardEventInit & { keyCode: number; which: number } = {
    key: k.key,
    code: k.code,
    keyCode: k.keyCode,
    which: k.keyCode,
    location: k.location ?? 0,
    bubbles: true,
    cancelable: true,
    composed: true,
    altKey: (k.modifiers & 1) !== 0,
    ctrlKey: (k.modifiers & 2) !== 0,
    metaKey: (k.modifiers & 4) !== 0,
    shiftKey: (k.modifiers & 8) !== 0,
  };
  const proceed = target.dispatchEvent(new KeyboardEvent('keydown', init));
  if (proceed) {
    if (k.text && k.key !== 'Enter') {
      if (target.dispatchEvent(new KeyboardEvent('keypress', { ...init, charCode: k.text.charCodeAt(0) })))
        insert(k.text);
    } else if (k.key === 'Backspace') remove(false);
    else if (k.key === 'Delete') remove(true);
    else if (k.key === 'Tab') moveFocus(init.shiftKey === true);
    else if (k.key === 'Enter') {
      target.dispatchEvent(new KeyboardEvent('keypress', { ...init, charCode: 13 }));
      if (tag === 'TEXTAREA' || isEditableHost(target)) {
        insert('\n');
      } else if (tag === 'INPUT' && (target as HTMLInputElement).form) {
        (target as HTMLInputElement).form?.requestSubmit();
      } else if (tag === 'A' || tag === 'BUTTON') {
        (target as HTMLElement).click();
      }
    } else if (
      k.key === ' ' &&
      (tag === 'BUTTON' ||
        (tag === 'INPUT' && /^(checkbox|radio|button|submit)$/.test((target as HTMLInputElement).type)))
    ) {
      (target as HTMLElement).click();
    } else if (k.key.toLowerCase() === 'a' && (init.ctrlKey || init.metaKey) && isField(target)) {
      target.select();
    }
  }
  target.dispatchEvent(new KeyboardEvent('keyup', init));
  return { ok: true, value: null };
}
