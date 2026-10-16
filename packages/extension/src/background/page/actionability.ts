import { type Locator, locatorToString, TabctlError } from '@tabctl/protocol';
import type { ProbeResult, Rect } from '../../page/protocol.js';
import { backoffInterval, sleep, unlessNavigating } from '../util/time.js';
import type { PageAgent } from './agent.js';

export interface ActionRequirements {
  timeoutMs: number;
  /** Must be enabled (default true). */
  enabled?: boolean;
  /** Must accept text (inputs, textareas, selects, contenteditable). */
  editable?: boolean;
  /** Same position in two consecutive probes (not animating). */
  stable?: boolean;
  /** The click point must hit the element (not an overlay). */
  hitTest?: boolean;
  /** Skip every check except "attached" (still scrolls into view). */
  force?: boolean;
  /** Hidden checkbox/radio → act on its visible label. */
  retargetLabel?: boolean;
}

/**
 * Auto-waiting (SPEC §6): polls the page agent until the element is attached, visible, enabled,
 * stable and receives pointer events, scrolling it into view. Polling runs in the service worker
 * because page timers are throttled in background tabs.
 */
export interface Actionability {
  wait(tabId: number, locator: Locator, requirements: ActionRequirements): Promise<ProbeResult>;
}

const sameRect = (a: Rect, b: Rect): boolean =>
  Math.abs(a.x - b.x) < 0.5 &&
  Math.abs(a.y - b.y) < 0.5 &&
  Math.abs(a.width - b.width) < 0.5 &&
  Math.abs(a.height - b.height) < 0.5;

/** Why a probed element is not actionable yet ('' when it is). */
export function actionProblem(
  probe: ProbeResult,
  req: ActionRequirements,
  previous: Rect | undefined,
): string {
  if (!probe.visible) return 'is not visible';
  if (req.enabled !== false && !probe.enabled) return 'is disabled';
  if (req.editable && !probe.editable) return 'is not editable';
  if (req.stable && (!previous || !sameRect(previous, probe.rect))) return 'is not stable (still moving)';
  if (req.hitTest && probe.covered) return `is covered by ${probe.covered}`;
  return '';
}

const HINTS: readonly [RegExp, string][] = [
  [/covered/, 'Close the overlay, cookie banner or dialog first (or pass --force to click anyway).'],
  [/not visible/, 'It may be inside a collapsed menu or hidden section: open it first, or scroll.'],
  [/disabled/, 'Wait until it is enabled (e.g. fill required fields first).'],
  [/not editable/, 'Target an <input>, <textarea>, <select> or contenteditable element.'],
];

export class ProbeActionability implements Actionability {
  constructor(private readonly agent: PageAgent) {}

  async wait(tabId: number, locator: Locator, req: ActionRequirements): Promise<ProbeResult> {
    const started = Date.now();
    let previous: Rect | undefined;
    let last: ProbeResult | null = null;
    let problem = '';
    for (let attempt = 0; ; attempt++) {
      last =
        (await unlessNavigating(() =>
          this.agent.call(tabId, 'probe', {
            locator,
            scroll: true,
            hitTest: req.hitTest === true && req.force !== true,
            ...(req.retargetLabel ? { retargetLabel: true } : {}),
          }),
        )) ?? null;
      if (last) {
        if (req.force) return last;
        problem = actionProblem(last, req, previous);
        if (!problem) return last;
        previous = last.rect;
      }
      const interval = backoffInterval(attempt);
      const elapsed = Date.now() - started;
      if (elapsed + interval > req.timeoutMs) throw this.#failure(locator, last, problem, elapsed);
      await sleep(interval);
    }
  }

  #failure(locator: Locator, last: ProbeResult | null, problem: string, waitedMs: number): TabctlError {
    const what = locatorToString(locator);
    if (!last) {
      return new TabctlError('E_ELEMENT_NOT_FOUND', `No element matches ${what} (waited ${waitedMs} ms).`, {
        hint: 'Run `tabctl map` (or `tabctl find <text>`) to see what is on the page.',
      });
    }
    const hint = HINTS.find(([re]) => re.test(problem))?.[1];
    return new TabctlError(
      'E_ELEMENT_NOT_INTERACTABLE',
      `Element ${what} (${last.ref}, <${last.tag}>) ${problem} (waited ${waitedMs} ms).`,
      { ...(hint ? { hint } : {}), data: { ref: last.ref, rect: last.rect, covered: last.covered } },
    );
  }
}
