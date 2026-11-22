import type { JsonSchema } from '../../schema.js';
import { defineCommand } from '../define.js';
import { ACTION_TIMEOUT, LOCATOR, optionalLocator, WAIT_TIMEOUT } from '../params.js';

const MODIFIERS: JsonSchema = {
  type: 'array',
  items: { type: 'string', enum: ['Alt', 'Control', 'Meta', 'Shift'] },
  description: 'Modifier keys held during the click.',
};

const FORCE: JsonSchema = {
  type: 'boolean',
  default: false,
  description:
    'Skip actionability checks (visible, enabled, stable, not covered). Use only when checks misfire.',
};

/**
 * Element actions: `ref` is the element acted on, `count` how many elements the locator matched (the
 * first visible one is used; above 1 `warning` says so).
 */
const ACTION_RESULT = '{ok: true, locator, ref, count, driver, warning?}';
/** Clicks: `navigated` is true when the click navigated the page away while it was being sent. */
const CLICK_RESULT = '{ok: true, locator, ref, count, driver, navigated?, warning?}';
const CHECK_RESULT = '{ok: true, locator, ref, count, changed, driver, warning?}';

/**
 * An element action with `{locator, timeoutMs}`; `force` adds the FORCE param, for every action whose
 * auto-wait hit-tests the element (its "covered" error hint suggests --force).
 */
const elementAction = (
  method: string,
  summary: string,
  description: string,
  alias: string | undefined,
  example: string,
  options: { force?: boolean; result?: string } = {},
) =>
  defineCommand({
    method,
    summary,
    description,
    params: options.force
      ? { locator: LOCATOR, force: FORCE, timeoutMs: ACTION_TIMEOUT }
      : { locator: LOCATOR, timeoutMs: ACTION_TIMEOUT },
    required: ['locator'],
    result: options.result ?? ACTION_RESULT,
    cli: { aliases: alias ? [[alias]] : [], positionals: ['locator'] },
    examples: [example],
  });

export const elementCommands = [
  defineCommand({
    method: 'el.click',
    summary: 'Click an element (auto-waits until it is visible, enabled and stable, scrolls it into view).',
    description:
      'Uses trusted input via the debugger when available, otherwise synthetic events. If the click navigates, follow up with tab.wait or wait.url (the result has navigated: true when the page navigated away while the click was sent). If the element is covered by an overlay, the error names the covering element.',
    params: {
      locator: LOCATOR,
      button: {
        type: 'string',
        enum: ['left', 'right', 'middle'],
        default: 'left',
        description: 'Mouse button (default left).',
      },
      clickCount: {
        type: 'integer',
        minimum: 1,
        maximum: 3,
        default: 1,
        description: 'Number of clicks (default 1).',
      },
      modifiers: MODIFIERS,
      force: FORCE,
      timeoutMs: ACTION_TIMEOUT,
    },
    required: ['locator'],
    result: CLICK_RESULT,
    cli: { aliases: [['click']], positionals: ['locator'] },
    examples: [
      'tabctl click e12k3f',
      'tabctl click "text=Sign in"',
      'tabctl click "role=link[name=\\"Docs\\"]" --modifiers Control',
    ],
  }),
  elementAction(
    'el.dblclick',
    'Double-click an element.',
    'Same actionability checks as el.click.',
    'dblclick',
    'tabctl dblclick e7k3f',
    { force: true, result: CLICK_RESULT },
  ),
  elementAction(
    'el.hover',
    'Move the mouse over an element (reveals hover menus and tooltips).',
    'Trusted hover requires the debugger; otherwise dispatches mouseover/mouseenter/mousemove.',
    'hover',
    'tabctl hover "css=nav .menu"',
    { force: true },
  ),
  defineCommand({
    method: 'el.type',
    summary: 'Type text key by key into an element (or the focused element).',
    description:
      'Appends to the current value and fires real key events, which some apps require. To replace a value quickly use el.fill. Use input.press for special keys like Enter. With a locator the element must accept text (input, textarea, contenteditable) and take focus. Without one, fails with E_ELEMENT_NOT_INTERACTABLE when nothing is focused; a focused element that does not accept text still gets the keys and the result carries a `warning`.',
    params: {
      locator: optionalLocator('Element to focus first (default: the focused element).'),
      text: { type: 'string', description: 'Text to type.' },
      delayMs: {
        type: 'integer',
        minimum: 0,
        default: 0,
        description: 'Delay between keystrokes in ms (default 0).',
      },
      clear: { type: 'boolean', default: false, description: 'Clear the field before typing.' },
      timeoutMs: ACTION_TIMEOUT,
    },
    required: ['text'],
    result:
      '{ok: true, locator: string | null, ref?, count?, driver, warning?} (ref and count only with a locator; warning: ambiguous locator, or the focused element does not accept text)',
    cli: { aliases: [['type']], positionals: ['locator', 'text'] },
    examples: ['tabctl type e3k3f "hello world"', 'tabctl type "search terms" --delay-ms 30'],
  }),
  defineCommand({
    method: 'el.fill',
    summary: 'Set the value of an input, textarea, select or contenteditable (fires input and change).',
    description:
      'Fast and reliable for forms: replaces the whole value in one step. Works with React/Vue controlled inputs. Use el.type when per-key events matter.',
    params: {
      locator: LOCATOR,
      value: { type: 'string', description: 'New value.' },
      timeoutMs: ACTION_TIMEOUT,
    },
    required: ['locator', 'value'],
    result: ACTION_RESULT,
    cli: { aliases: [['fill']], positionals: ['locator', 'value'] },
    examples: ['tabctl fill e3k3f alice@example.com', 'tabctl fill "css=#password" "s3cret"'],
  }),
  elementAction(
    'el.clear',
    'Clear the value of an input, textarea or contenteditable.',
    'Fires input and change events.',
    undefined,
    'tabctl el clear e3k3f',
  ),
  defineCommand({
    method: 'el.select',
    summary: 'Select option(s) in a <select> by value or visible label.',
    description:
      'Each entry matches an option value first, then its label. Multiple values need a multi-select.',
    params: {
      locator: LOCATOR,
      values: {
        type: 'array',
        minItems: 1,
        items: { type: 'string' },
        description: 'Option values or labels to select.',
      },
      timeoutMs: ACTION_TIMEOUT,
    },
    required: ['locator', 'values'],
    result: '{ok: true, locator, ref, count, selected: string[], driver, warning?}',
    cli: { aliases: [['select']], positionals: ['locator', 'values'] },
    examples: ['tabctl select e9k3f "United States"', 'tabctl select "css=#sizes" S M'],
  }),
  elementAction(
    'el.check',
    'Check a checkbox or radio button (no-op if already checked).',
    'Clicks the element (or its label) only when needed, then verifies the state.',
    'check',
    'tabctl check e14k3f',
    { force: true, result: CHECK_RESULT },
  ),
  elementAction(
    'el.uncheck',
    'Uncheck a checkbox (no-op if already unchecked).',
    'Clicks only when needed, then verifies the state.',
    'uncheck',
    'tabctl uncheck e14k3f',
    { force: true, result: CHECK_RESULT },
  ),
  elementAction(
    'el.focus',
    'Focus an element.',
    'Useful before input.press or el.type without a locator.',
    'focus',
    'tabctl focus e3k3f',
  ),
  defineCommand({
    method: 'el.scrollIntoView',
    summary: 'Scroll an element into view (centered).',
    description:
      'Interactions already scroll automatically; use this for screenshots or lazy-loaded content.',
    params: { locator: LOCATOR, timeoutMs: ACTION_TIMEOUT },
    required: ['locator'],
    result: ACTION_RESULT,
    cli: { positionals: ['locator'] },
    examples: ['tabctl el scroll-into-view e40k3f'],
  }),
  defineCommand({
    method: 'el.upload',
    summary: 'Set files on an <input type=file>.',
    description:
      'Paths must exist on the machine where the daemon and the browser run. Uses the debugger when it is available (Chromium); otherwise (Firefox, or the debugger off or blocked) the daemon reads the files and the page script sets them on the input, up to 32 MiB in total. Selects the files as the file picker would; submit the form separately.',
    params: {
      locator: LOCATOR,
      files: {
        type: 'array',
        minItems: 1,
        items: { type: 'string', minLength: 1 },
        description: 'Absolute file paths readable by the browser.',
      },
      timeoutMs: ACTION_TIMEOUT,
    },
    required: ['locator', 'files'],
    result: '{ok: true, locator, ref, count, files: number, driver, warning?}',
    cli: { aliases: [['upload']], positionals: ['locator', 'files'] },
    examples: ['tabctl upload "css=input[type=file]" /home/me/report.pdf'],
  }),
  defineCommand({
    method: 'el.drag',
    summary: 'Drag one element onto another.',
    description:
      'Uses trusted mouse events via the debugger when available, otherwise synthesizes HTML5 drag-and-drop events.',
    params: {
      from: { ...LOCATOR, description: `Element to drag. ${LOCATOR.description}` },
      to: { ...LOCATOR, description: `Drop target. ${LOCATOR.description}` },
      force: {
        ...FORCE,
        description:
          'Skip the actionability checks (visible, enabled, stable, not covered) of the dragged element.',
      },
      timeoutMs: ACTION_TIMEOUT,
    },
    required: ['from', 'to'],
    result: '{ok: true, from, to, fromRef, toRef, fromCount, toCount, driver, warning?}',
    cli: { aliases: [['drag']], positionals: ['from', 'to'] },
    examples: ['tabctl drag e5k3f e9k3f'],
  }),
  defineCommand({
    method: 'el.info',
    summary: 'Inspect an element: rect, visibility, enabled, attributes, computed role and name.',
    description: 'Does not wait for actionability. Fails with E_ELEMENT_NOT_FOUND when nothing matches.',
    readOnly: true,
    params: { locator: LOCATOR },
    required: ['locator'],
    result:
      '{ref, tag, role, name, text, value?, rect:{x,y,width,height}, visible, enabled, checked?, attrs, count}',
    cli: { aliases: [['inspect']], positionals: ['locator'] },
    examples: ['tabctl el info e12k3f', 'tabctl inspect "css=button.primary"'],
  }),
];

export const inputCommands = [
  defineCommand({
    method: 'input.press',
    summary: 'Press keys or shortcuts (e.g. Enter, Tab, Escape, Control+A, Shift+Tab).',
    description:
      'Keys follow KeyboardEvent.key names; combine modifiers with +. Several keys are pressed in sequence. Goes to the focused element unless a locator is given.',
    params: {
      keys: {
        type: 'array',
        minItems: 1,
        items: { type: 'string', minLength: 1 },
        description: 'Keys to press in order, e.g. ["Control+A", "Backspace"].',
      },
      locator: optionalLocator('Focus this element first.'),
      delayMs: { type: 'integer', minimum: 0, default: 0, description: 'Delay between key presses in ms.' },
    },
    required: ['keys'],
    result: '{ok: true, driver}',
    cli: { aliases: [['press']], positionals: ['keys'] },
    examples: ['tabctl press Enter', 'tabctl press Control+A Backspace', 'tabctl press Tab --locator e3k3f'],
  }),
  defineCommand({
    method: 'input.scroll',
    summary: 'Scroll the page or an element by pixels, or to the top/bottom.',
    description:
      'x/y are deltas in CSS pixels (positive = right/down). `to` jumps to top or bottom. With a locator, scrolls that element. Without one it scrolls the page, or, when the page itself cannot scroll (app shells with an `overflow: auto` pane), the scroll container under the viewport center (else the largest visible one); `target` says which. If that is not the list you meant, pass --locator. `moved: false` means nothing scrolled; `atBottom` is only true for a target that can scroll. Useful to trigger lazy loading.',
    params: {
      x: { type: 'number', default: 0, description: 'Horizontal delta in px.' },
      y: { type: 'number', default: 0, description: 'Vertical delta in px.' },
      to: {
        type: 'string',
        enum: ['top', 'bottom'],
        description: 'Scroll to the top or bottom (overrides x/y).',
      },
      locator: optionalLocator(
        "Scroll inside this element (default: the page, or the app's inner scroll container).",
      ),
    },
    result: "{scroll:{x,y}, atBottom, moved, scrollable, target: 'page' | element}",
    cli: { aliases: [['scroll']] },
    examples: ['tabctl scroll --y 800', 'tabctl scroll --to bottom'],
  }),
  defineCommand({
    method: 'input.mouse',
    summary: 'Low-level mouse action at viewport coordinates (move, down, up, click).',
    description:
      'For canvases, maps and custom widgets where elements have no useful locator. Coordinates are CSS pixels relative to the viewport (see map --format json rects). Trusted events need the debugger.',
    params: {
      action: { type: 'string', enum: ['move', 'down', 'up', 'click'], description: 'Mouse action.' },
      x: { type: 'number', description: 'X coordinate in viewport CSS pixels.' },
      y: { type: 'number', description: 'Y coordinate in viewport CSS pixels.' },
      button: {
        type: 'string',
        enum: ['left', 'right', 'middle'],
        default: 'left',
        description: 'Mouse button (default left).',
      },
    },
    required: ['action', 'x', 'y'],
    result: '{ok: true, driver}',
    cli: { aliases: [['mouse']], positionals: ['action', 'x', 'y'] },
    examples: ['tabctl mouse click 200 340', 'tabctl input mouse move 10 10'],
  }),
];

export const waitCommands = [
  defineCommand({
    method: 'wait.selector',
    summary: 'Wait for an element to be attached, visible, hidden or detached.',
    description:
      'Default state is visible. Use after actions that render content asynchronously. Fails with E_TIMEOUT.',
    readOnly: true,
    params: {
      locator: LOCATOR,
      state: {
        type: 'string',
        enum: ['attached', 'visible', 'hidden', 'detached'],
        default: 'visible',
        description: 'State to wait for (default visible).',
      },
      timeoutMs: WAIT_TIMEOUT,
    },
    required: ['locator'],
    result: '{ok: true, waitedMs}',
    cli: { aliases: [['wait-for']], positionals: ['locator'] },
    examples: ['tabctl wait selector "css=.results"', 'tabctl wait-for e5k3f --state hidden'],
  }),
  defineCommand({
    method: 'wait.text',
    summary: 'Wait until text appears on the page (or disappears with gone=true).',
    description: 'Case-insensitive substring match on visible text.',
    readOnly: true,
    params: {
      text: { type: 'string', minLength: 1, description: 'Text to wait for.' },
      gone: { type: 'boolean', default: false, description: 'Wait for the text to disappear instead.' },
      timeoutMs: WAIT_TIMEOUT,
    },
    required: ['text'],
    result: '{ok: true, waitedMs}',
    cli: { positionals: ['text'] },
    examples: ['tabctl wait text "Order confirmed"', 'tabctl wait text Loading --gone'],
  }),
  defineCommand({
    method: 'wait.url',
    summary: 'Wait until the tab URL matches a pattern.',
    description: 'Pattern: substring, glob with * (e.g. "*/checkout/*"), or /regex/flags.',
    readOnly: true,
    params: {
      pattern: { type: 'string', minLength: 1, description: 'Substring, glob, or /regex/.' },
      timeoutMs: WAIT_TIMEOUT,
    },
    required: ['pattern'],
    result: '{url, waitedMs}',
    cli: { positionals: ['pattern'] },
    examples: ['tabctl wait url "/dashboard"', 'tabctl wait url "/\\/orders\\/\\d+/"'],
  }),
  defineCommand({
    method: 'wait.idle',
    summary: 'Wait for network idle (no requests for idleMs).',
    description:
      'Good after client-side navigation or infinite scroll. Long-polling pages may never go idle.',
    readOnly: true,
    params: {
      idleMs: { type: 'integer', minimum: 0, default: 500, description: 'Quiet period in ms (default 500).' },
      timeoutMs: WAIT_TIMEOUT,
    },
    result: '{ok: true, waitedMs}',
    examples: ['tabctl wait idle', 'tabctl wait idle --idle-ms 1000'],
  }),
  defineCommand({
    method: 'wait.function',
    evaluatesCode: true,
    summary: 'Wait until a JavaScript expression evaluates truthy in the page.',
    description: 'The expression runs in the main world (page globals visible), polled every pollMs.',
    readOnly: true,
    params: {
      expression: {
        type: 'string',
        minLength: 1,
        description: 'JS expression, e.g. `window.appReady === true`.',
      },
      pollMs: {
        type: 'integer',
        minimum: 10,
        default: 100,
        description: 'Polling interval in ms (default 100).',
      },
      timeoutMs: WAIT_TIMEOUT,
    },
    required: ['expression'],
    result: '{value, waitedMs}',
    cli: { positionals: ['expression'] },
    examples: ['tabctl wait function "document.querySelectorAll(\'.row\').length > 10"'],
  }),
  defineCommand({
    method: 'wait.time',
    summary: 'Sleep for a fixed number of milliseconds.',
    description:
      'Last resort: prefer wait.selector, wait.text, wait.url or wait.idle, which return as soon as the page is ready. Useful inside batch steps.',
    executor: 'daemon',
    readOnly: true,
    params: { ms: { type: 'integer', minimum: 0, maximum: 600_000, description: 'Milliseconds to sleep.' } },
    required: ['ms'],
    result: '{waitedMs}',
    cli: { aliases: [['sleep']], positionals: ['ms'] },
    examples: ['tabctl wait time 1500', 'tabctl sleep 500'],
  }),
];
