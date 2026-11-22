import { MAX_UPLOAD_BYTES, parseLocator, TabctlError } from '@tabctl/protocol';
import type { ProbeResult } from '../../page/protocol.js';
import { isExtensionFrameBlock } from '../dispatch/errors.js';
import { defineHandlers, type HandlerContext, type HandlerModule } from '../dispatch/handler.js';
import type { CdpSessions } from '../drivers/cdp-sessions.js';
import type { Driver, MouseButton } from '../drivers/driver.js';
import { MODIFIER_BITS, type Modifier } from '../drivers/keys.js';
import type { DriverSelector } from '../drivers/selector.js';
import type { Actionability, ActionRequirements } from '../page/actionability.js';
import type { PageAgent } from '../page/agent.js';
import type { TabLocks } from '../tabs/locks.js';

interface ClickParams {
  locator: string;
  button: MouseButton;
  clickCount: number;
  modifiers?: Modifier[];
  force: boolean;
  timeoutMs: number;
}

interface LocatorParams {
  locator: string;
  timeoutMs: number;
}

/** Commands whose auto-wait hit-tests the element accept `force` (the "covered" hint names it). */
interface ForceParams extends LocatorParams {
  force?: boolean;
}

const modifierBits = (modifiers: readonly Modifier[] | undefined): number =>
  (modifiers ?? []).reduce((bits, m) => bits | MODIFIER_BITS[m], 0);

/** Attribute used to hand an element over to main-world code (CDP object lookup). */
const MARK_ATTR = 'data-tabctl-target';

/** Finds the marked element in the main world (document, open shadow roots, same-origin frames). */
const FIND_MARKED = `(() => {
  const selector = '[${MARK_ATTR}="' + __NONCE__ + '"]';
  const search = (root) => {
    const hit = root.querySelector(selector);
    if (hit) return hit;
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) { const h = search(el.shadowRoot); if (h) return h; }
      if (el.tagName === 'IFRAME') { try { const d = el.contentDocument; if (d) { const h = search(d); if (h) return h; } } catch {} }
    }
    return null;
  };
  return search(document);
})()`;

const DRAG_STEPS = 5;

/**
 * Warning for a locator that matched several elements: the action used the first visible one, which
 * may not be the one the agent meant (`text=Delete` in a table of rows).
 */
export function ambiguityWarning(locator: string, count: number): string | undefined {
  if (count <= 1) return undefined;
  return `${locator} matched ${count} elements; acted on the first visible one. Use a ref from \`tabctl map\` (or \`tabctl find\`) to pick a specific one.`;
}

/** Joins warnings (type: unfocused target; any: ambiguous locator) into the result's `warning`. */
const withWarnings = (...warnings: (string | undefined)[]): { warning?: string } => {
  const present = warnings.filter((w): w is string => w !== undefined);
  return present.length === 0 ? {} : { warning: present.join(' ') };
};

/**
 * `el.*` commands: locate + auto-wait through the page agent, then act with trusted CDP input when
 * the debugger is available, else synthetic events in the page. Every acting command runs under the
 * tab's action lock ({@link TabLocks}), so a concurrent one cannot scroll or move focus between the
 * locate step and the input; `el.info` only reads and stays concurrent.
 */
export class ElementHandlers implements HandlerModule {
  constructor(
    private readonly agent: PageAgent,
    private readonly actions: Actionability,
    private readonly drivers: DriverSelector,
    private readonly sessions: CdpSessions | undefined,
    private readonly locks: TabLocks,
  ) {}

  readonly handlers = defineHandlers({
    'el.click': (p: ClickParams, ctx: HandlerContext) =>
      this.#locked(ctx, () => this.#click(p, ctx, p.clickCount)),

    'el.dblclick': (p: ForceParams, ctx: HandlerContext) =>
      this.#locked(ctx, () => this.#click({ ...p, button: 'left', force: p.force ?? false }, ctx, 2)),

    'el.hover': (p: ForceParams, ctx: HandlerContext) =>
      this.#locked(ctx, async () => {
        const target = await this.#wait(ctx, p, { stable: true, hitTest: true, force: p.force === true });
        const driver = this.drivers.select('preferred', ctx.tabId);
        if (driver.kind === 'cdp') await driver.mouse(ctx.tabId, { action: 'move', ...target.point });
        else await this.agent.call(ctx.tabId, 'hover', { ref: target.ref });
        return this.#acted(p.locator, target, driver.kind);
      }),

    'el.type': (
      p: { locator?: string; text: string; delayMs: number; clear: boolean; timeoutMs: number },
      ctx: HandlerContext,
    ) => this.#locked(ctx, () => this.#type(p, ctx)),

    'el.fill': (p: LocatorParams & { value: string }, ctx: HandlerContext) =>
      this.#locked(ctx, () => this.#fill(p, p.value, ctx)),

    'el.clear': (p: LocatorParams, ctx: HandlerContext) => this.#locked(ctx, () => this.#fill(p, '', ctx)),

    'el.select': (p: LocatorParams & { values: string[] }, ctx: HandlerContext) =>
      this.#locked(ctx, async () => {
        const target = await this.#wait(ctx, p, {});
        const { selected } = await this.agent.call(ctx.tabId, 'select', {
          ref: target.ref,
          values: p.values,
        });
        return this.#acted(p.locator, target, 'scripting', { selected });
      }),

    'el.check': (p: ForceParams, ctx: HandlerContext) =>
      this.#locked(ctx, () => this.#setChecked(p, true, ctx)),

    'el.uncheck': (p: ForceParams, ctx: HandlerContext) =>
      this.#locked(ctx, () => this.#setChecked(p, false, ctx)),

    'el.focus': (p: LocatorParams, ctx: HandlerContext) =>
      this.#locked(ctx, async () => {
        const target = await this.#wait(ctx, p, { enabled: false });
        await this.agent.call(ctx.tabId, 'focus', { ref: target.ref });
        return this.#acted(p.locator, target, 'scripting');
      }),

    'el.scrollIntoView': (p: LocatorParams, ctx: HandlerContext) =>
      this.#locked(ctx, async () => {
        const target = await this.#wait(ctx, p, { enabled: false });
        await this.agent.call(ctx.tabId, 'scrollIntoView', { ref: target.ref });
        return this.#acted(p.locator, target, 'scripting');
      }),

    'el.upload': (p: LocatorParams & { files: string[] }, ctx: HandlerContext) =>
      this.#locked(ctx, () => this.#upload(p, ctx)),

    'el.drag': (p: { from: string; to: string; force?: boolean; timeoutMs: number }, ctx: HandlerContext) =>
      this.#locked(ctx, () => this.#drag(p, ctx)),

    'el.info': (p: { locator: string }, ctx: HandlerContext) =>
      this.agent.call(ctx.tabId, 'elementInfo', { locator: parseLocator(p.locator) }),
  });

  /** Runs an acting command under the tab's action lock (waiting at most the request's budget). */
  #locked<T>(ctx: HandlerContext, action: () => Promise<T>): Promise<T> {
    return this.locks.run(ctx.tabId, action, { timeoutMs: ctx.remainingMs(), signal: ctx.signal });
  }

  /**
   * Types into the located element (which must accept text and take focus) or the focused element.
   * Without a locator nothing focused is an error (the keys would go nowhere); a focused element that
   * does not accept text still gets the keys (keyboard-driven widgets) and the result carries a warning.
   */
  async #type(
    p: { locator?: string; text: string; delayMs: number; clear: boolean; timeoutMs: number },
    ctx: HandlerContext,
  ) {
    let target: ProbeResult | undefined;
    if (p.locator !== undefined) {
      target = await this.#wait(ctx, { locator: p.locator, timeoutMs: p.timeoutMs }, { editable: true });
      await this.agent.call(ctx.tabId, 'focus', { ref: target.ref });
    }
    const focused = await this.agent.call(ctx.tabId, 'focused', target ? { ref: target.ref } : {});
    let warning: string | undefined;
    if (target) {
      if (focused?.isTarget !== true) {
        throw new TabctlError(
          'E_ELEMENT_NOT_INTERACTABLE',
          `${p.locator} (${target.ref}) did not take focus${focused ? `; focus is on ${focused.element}` : ''}.`,
          { hint: 'The page moves focus elsewhere: click the field first, or use `tabctl fill`.' },
        );
      }
      if (p.clear) await this.agent.call(ctx.tabId, 'fill', { ref: target.ref, value: '' });
    }
    if (!target) {
      if (!focused) {
        throw new TabctlError(
          'E_ELEMENT_NOT_INTERACTABLE',
          'No element is focused: the text would go nowhere.',
          {
            hint: 'Pass a locator (`tabctl type <locator> <text>`) or focus a field first (`tabctl focus <locator>`).',
          },
        );
      }
      if (!focused.editable) {
        warning = `The focused element ${focused.element} does not accept text; the keys were sent to it anyway.`;
      }
    }
    const driver = this.drivers.select('preferred', ctx.tabId);
    await driver.type(ctx.tabId, p.text, p.delayMs);
    if (target && p.locator !== undefined) return this.#acted(p.locator, target, driver.kind);
    return { ok: true, locator: null, driver: driver.kind, ...withWarnings(warning) };
  }

  async #upload(p: LocatorParams & { files: string[] }, ctx: HandlerContext) {
    // File inputs are usually visually hidden: only wait for the element to exist.
    const target = await this.#wait(ctx, p, { force: true });
    if (target.tag !== 'input') {
      throw new TabctlError(
        'E_ELEMENT_NOT_INTERACTABLE',
        `${p.locator} is a <${target.tag}>, not an <input type=file>.`,
      );
    }
    if (this.drivers.select('preferred', ctx.tabId).kind === 'cdp' && this.sessions) {
      try {
        await this.#uploadCdp(p, target, ctx, this.sessions);
        return this.#acted(p.locator, target, 'cdp', { files: p.files.length });
      } catch (error) {
        // The page refused the debugger (another extension's frame): set the files from the page.
        if (!isExtensionFrameBlock(error) || !ctx.files) throw error;
      }
    }
    if (!ctx.files) {
      throw new TabctlError(
        'E_UNSUPPORTED',
        `Without the debugger, tabctl uploads up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MiB of files at once; these are larger.`,
        {
          hint: 'Upload fewer or smaller files per call, or use a Chromium browser with the debugger enabled.',
        },
      );
    }
    const { files } = await this.agent.call(ctx.tabId, 'setFiles', {
      ref: target.ref,
      files: [...ctx.files],
    });
    return this.#acted(p.locator, target, 'scripting', { files });
  }

  /** `DOM.setFileInputFiles`: the browser reads the paths itself (trusted, any size). */
  async #uploadCdp(
    p: LocatorParams & { files: string[] },
    target: ProbeResult,
    ctx: HandlerContext,
    cdp: CdpSessions,
  ): Promise<void> {
    const nonce = crypto.randomUUID();
    await this.agent.call(ctx.tabId, 'mark', { ref: target.ref, attr: MARK_ATTR, nonce });
    try {
      const { result } = await cdp.send<{ result: { objectId?: string } }>(ctx.tabId, 'Runtime.evaluate', {
        expression: FIND_MARKED.replace('__NONCE__', JSON.stringify(nonce)),
        returnByValue: false,
      });
      if (!result.objectId)
        throw new TabctlError('E_ELEMENT_NOT_FOUND', `${p.locator} is not reachable from the page.`);
      await cdp.send(ctx.tabId, 'DOM.setFileInputFiles', { files: p.files, objectId: result.objectId });
      await cdp
        .send(ctx.tabId, 'Runtime.releaseObject', { objectId: result.objectId })
        .catch(() => undefined);
    } catch (error) {
      if (/not a file input|setFileInputFiles/i.test((error as Error).message ?? '')) {
        throw new TabctlError('E_ELEMENT_NOT_INTERACTABLE', `${p.locator} is not an <input type=file>.`, {
          cause: error,
        });
      }
      throw error;
    } finally {
      await this.agent.call(ctx.tabId, 'unmark', { ref: target.ref, attr: MARK_ATTR }).catch(() => undefined);
    }
  }

  async #drag(p: { from: string; to: string; force?: boolean; timeoutMs: number }, ctx: HandlerContext) {
    const source = await this.#wait(
      ctx,
      { locator: p.from, timeoutMs: p.timeoutMs },
      { stable: true, hitTest: true, force: p.force === true },
    );
    const target = await this.#wait(ctx, { locator: p.to, timeoutMs: p.timeoutMs }, { enabled: false });
    const result = (kind: Driver['kind']) => ({
      ok: true,
      from: p.from,
      to: p.to,
      fromRef: source.ref,
      toRef: target.ref,
      fromCount: source.count,
      toCount: target.count,
      driver: kind,
      ...withWarnings(ambiguityWarning(p.from, source.count), ambiguityWarning(p.to, target.count)),
    });
    if (source.draggable) {
      await this.agent.call(ctx.tabId, 'dragHtml5', { from: source.ref, to: target.ref });
      return result('scripting');
    }
    const driver = this.drivers.select('preferred', ctx.tabId);
    if (driver.kind !== 'cdp') {
      await this.agent.call(ctx.tabId, 'dragMouse', { from: source.ref, to: target.ref });
      return result(driver.kind);
    }
    const from = source.point;
    const to = target.point;
    await driver.mouse(ctx.tabId, { action: 'move', ...from });
    await driver.mouse(ctx.tabId, { action: 'down', ...from });
    for (let i = 1; i <= DRAG_STEPS; i++) {
      const t = i / DRAG_STEPS;
      await driver.mouse(ctx.tabId, {
        action: 'move',
        x: from.x + (to.x - from.x) * t,
        y: from.y + (to.y - from.y) * t,
      });
    }
    await driver.mouse(ctx.tabId, { action: 'up', ...to });
    return result(driver.kind);
  }

  #wait(
    ctx: HandlerContext,
    p: LocatorParams,
    requirements: Omit<ActionRequirements, 'timeoutMs'>,
  ): Promise<ProbeResult> {
    return this.actions.wait(ctx.tabId, parseLocator(p.locator), {
      ...requirements,
      timeoutMs: Math.min(p.timeoutMs, ctx.remainingMs()),
    });
  }

  /**
   * The result of an element action: `{ok, locator, ref, count, driver, …extra}`. `count` is how many
   * elements the locator matched; above 1 the result carries a `warning` (the first visible one was used).
   */
  #acted<E extends Record<string, unknown>>(
    locator: string,
    target: ProbeResult,
    driver: Driver['kind'],
    extra?: E,
    ref: string = target.ref,
  ) {
    return {
      ok: true as const,
      locator,
      ref,
      count: target.count,
      ...(extra ?? ({} as E)),
      driver,
      ...withWarnings(ambiguityWarning(locator, target.count)),
    };
  }

  async #click(p: Omit<ClickParams, 'clickCount'>, ctx: HandlerContext, clickCount: number) {
    const target = await this.#wait(ctx, p, { stable: true, hitTest: true, force: p.force });
    const { driver, navigated } = await this.#clickTarget(
      ctx.tabId,
      target,
      p.button,
      clickCount,
      modifierBits(p.modifiers),
    );
    return this.#acted(p.locator, target, driver.kind, navigated ? { navigated: true } : undefined);
  }

  async #clickTarget(
    tabId: number,
    target: ProbeResult,
    button: MouseButton,
    clickCount: number,
    modifiers: number,
  ): Promise<{ driver: Driver; navigated: boolean }> {
    const driver = this.drivers.select('preferred', tabId);
    if (driver.kind === 'cdp') {
      const { navigated } = await driver.mouse(tabId, {
        action: 'click',
        ...target.point,
        button,
        clickCount,
        modifiers,
      });
      return { driver, navigated };
    }
    await this.agent.call(tabId, 'click', { ref: target.ref, button, clickCount, modifiers });
    return { driver, navigated: false };
  }

  async #fill(p: LocatorParams, value: string, ctx: HandlerContext) {
    const target = await this.#wait(ctx, p, { editable: true });
    const driver = this.drivers.select('preferred', ctx.tabId);
    if (driver.kind === 'cdp' && (await this.agent.call(ctx.tabId, 'selectAll', { ref: target.ref }))) {
      // Trusted input (beforeinput/input with isTrusted) for text fields; verified below.
      if (value) await driver.insertText(ctx.tabId, value);
      else await driver.press(ctx.tabId, 'Delete');
      const now = await this.agent.call(ctx.tabId, 'value', { ref: target.ref });
      if (now === null || now === value) return this.#acted(p.locator, target, driver.kind);
      // Masked/typed fields (date, number formats) may reject typed text: set the value directly.
    }
    await this.agent.call(ctx.tabId, 'fill', { ref: target.ref, value });
    return this.#acted(p.locator, target, 'scripting');
  }

  async #setChecked(p: ForceParams, checked: boolean, ctx: HandlerContext) {
    const target = await this.#wait(ctx, p, {
      stable: true,
      hitTest: true,
      retargetLabel: true,
      force: p.force === true,
    });
    const before = await this.agent.call(ctx.tabId, 'checkState', { ref: target.targetRef });
    if (before.checked === checked)
      return this.#acted(p.locator, target, 'scripting', { changed: false }, target.targetRef);
    const { driver } = await this.#clickTarget(ctx.tabId, target, 'left', 1, 0);
    const after = await this.agent.call(ctx.tabId, 'checkState', { ref: target.targetRef });
    if (after.checked !== checked) {
      throw new TabctlError(
        'E_ELEMENT_NOT_INTERACTABLE',
        `Clicking ${p.locator} did not ${checked ? 'check' : 'uncheck'} it.`,
        {
          hint: checked
            ? 'The page may prevent it; inspect with `tabctl el info`.'
            : 'Radio buttons cannot be unchecked; check another option.',
        },
      );
    }
    return this.#acted(p.locator, target, driver.kind, { changed: true }, target.targetRef);
  }
}
