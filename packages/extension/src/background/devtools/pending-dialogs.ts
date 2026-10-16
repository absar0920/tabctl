import { TabctlError } from '@tabctl/protocol';
import { Emitter } from '../../shared/emitter.js';

/** A JavaScript dialog that is open in a tab and that no policy handled. */
export interface PendingDialog {
  type: string;
  message: string;
  defaultPrompt?: string;
  ts: number;
}

/** CDP method that closes a dialog: the only page command allowed while one is open. */
export const HANDLE_DIALOG = 'Page.handleJavaScriptDialog';

export function dialogOpenError(tabId: number, dialog: PendingDialog): TabctlError {
  const message = dialog.message.length > 200 ? `${dialog.message.slice(0, 200)}…` : dialog.message;
  return new TabctlError(
    'E_DIALOG_OPEN',
    `A ${dialog.type}() dialog is open in tab ${tabId}: "${message}".`,
    {
      hint: 'Close it with `tabctl dialog accept` or `tabctl dialog dismiss` (prompt: --prompt-text). To handle dialogs automatically, run `tabctl dialog policy accept|dismiss` first.',
      data: { tabId, dialog },
    },
  );
}

/**
 * Dialogs that are open right now, per tab (written by DialogService from CDP events). A native dialog
 * blocks the page: scripts and CDP commands sent to it hang until it closes. Readers turn that into a
 * prompt `E_DIALOG_OPEN` instead of a timeout: TabAccess refuses page steps, CdpSessions refuses commands
 * and fails those in flight, the dispatcher answers a running command at once. No dependencies, so all
 * of them can share it.
 */
export class PendingDialogs {
  readonly #byTab = new Map<number, PendingDialog>();
  readonly #opened = new Emitter<{ tabId: number; dialog: PendingDialog }>();

  get(tabId: number): PendingDialog | undefined {
    return this.#byTab.get(tabId);
  }

  open(tabId: number, dialog: PendingDialog): void {
    this.#byTab.set(tabId, dialog);
    this.#opened.emit({ tabId, dialog });
  }

  close(tabId: number): void {
    this.#byTab.delete(tabId);
  }

  /** Throws E_DIALOG_OPEN while a dialog blocks the tab. */
  assertNone(tabId: number): void {
    const dialog = this.#byTab.get(tabId);
    if (dialog) throw dialogOpenError(tabId, dialog);
  }

  onOpen(listener: (event: { tabId: number; dialog: PendingDialog }) => void): () => void {
    return this.#opened.on(listener);
  }
}
