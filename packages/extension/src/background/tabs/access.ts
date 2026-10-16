import { TabctlError } from '@tabctl/protocol';
import type { ControlState } from '../control.js';
import type { PendingDialogs } from '../devtools/pending-dialogs.js';
import type { GroupProvider } from '../groups/provider.js';

/** The error every command (and every in-flight step) gets while the user's kill switch is on. */
export function pausedError(): TabctlError {
  return new TabctlError('E_PERMISSION', 'Agent control is paused in the tabctl extension.', {
    hint: 'The user must click "Resume" in the tabctl extension popup.',
  });
}

/**
 * Re-checked before every page-level step (each CDP command, each `scripting.executeScript`), not only
 * when a command is dispatched: a multi-step command (typing with a delay, a polling wait, auto-wait
 * then click) stops at its next step when the user pauses agent control or the tab leaves its agent
 * group meanwhile. Cleanup of the agent's own effects bypasses it explicitly.
 */
export interface TabAccess {
  /**
   * Throws E_PERMISSION while paused, E_TAB_NOT_CONTROLLED when the tab is not in an agent group, and
   * E_DIALOG_OPEN while a JavaScript dialog blocks the page (a script would hang until it closes).
   */
  assert(tabId: number): void;
  /** Like {@link assert} without the dialog check (closing the dialog, keeping a debugger session). */
  assertControlled(tabId: number): void;
}

export class AgentTabAccess implements TabAccess {
  constructor(
    private readonly groups: GroupProvider,
    private readonly control: ControlState,
    private readonly dialogs: PendingDialogs,
  ) {}

  assert(tabId: number): void {
    this.assertControlled(tabId);
    this.dialogs.assertNone(tabId);
  }

  assertControlled(tabId: number): void {
    if (this.control.isPaused()) throw pausedError();
    if (this.groups.groupOf(tabId) === undefined) {
      throw new TabctlError(
        'E_TAB_NOT_CONTROLLED',
        `Tab ${tabId} is not (or no longer) in an agent tab group.`,
      );
    }
  }
}
