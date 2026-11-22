import { TabctlError } from '@tabctl/protocol';
import type { EventSink } from '../connection/connection.js';
import type { CdpSessions } from '../drivers/cdp-sessions.js';
import type { DriverKind } from '../drivers/driver.js';
import type { PageScripts } from '../drivers/scripts.js';
import type { DriverSelector } from '../drivers/selector.js';
import type { GroupProvider } from '../groups/provider.js';
import type { CdpDomains } from './cdp-domains.js';
import type {
  DocumentScriptOwner,
  DocumentScriptRecord,
  DocumentScriptStore,
} from './document-script-store.js';
import type { DocumentScripts } from './document-scripts.js';
import { HANDLE_DIALOG, type PendingDialog, type PendingDialogs } from './pending-dialogs.js';
import { RingBuffer } from './ring.js';

export type DialogAction = 'accept' | 'dismiss' | 'none';

export interface DialogRecord {
  type: string;
  message: string;
  defaultPrompt?: string;
  handled: 'accepted' | 'dismissed' | 'none';
  ts: number;
}

const HOOK_KEY = '__tabctlDialogs';
const SCRIPT_KEY = 'dialogs';
const CAPACITY = 100;

/**
 * Main-world dialog policy for browsers without the debugger: replaces alert/confirm/prompt so they
 * return at once (the page never blocks) and logs them. `none` restores the originals. Self-contained.
 */
function installDialogPolicy(key: string, action: string, promptText: string | null): void {
  type Log = { type: string; message: string; defaultPrompt?: string; handled: string; ts: number };
  const scope = window as unknown as Record<string, unknown> & {
    alert: (m?: unknown) => void;
    confirm: (m?: unknown) => boolean;
    prompt: (m?: unknown, d?: unknown) => string | null;
  };
  let state = scope[key] as
    | { log: Log[]; originals: Pick<typeof scope, 'alert' | 'confirm' | 'prompt'> }
    | undefined;
  if (!state) {
    state = { log: [], originals: { alert: scope.alert, confirm: scope.confirm, prompt: scope.prompt } };
    Object.defineProperty(scope, key, { value: state, configurable: true, enumerable: false });
  }
  const { log, originals } = state;
  if (action === 'none') {
    Object.assign(scope, originals);
    return;
  }
  const handled = action === 'accept' ? 'accepted' : 'dismissed';
  const record = (type: string, message: unknown, defaultPrompt?: unknown) => {
    log.push({
      type,
      message: String(message ?? ''),
      handled,
      ts: Date.now(),
      ...(defaultPrompt !== undefined ? { defaultPrompt: String(defaultPrompt) } : {}),
    });
    if (log.length > 100) log.shift();
  };
  scope.alert = (m) => record('alert', m);
  scope.confirm = (m) => {
    record('confirm', m);
    return action === 'accept';
  };
  scope.prompt = (m, d) => {
    record('prompt', m, d ?? '');
    return action === 'accept' ? (promptText ?? (d === undefined ? '' : String(d))) : null;
  };
}

function drainDialogs(key: string): unknown[] {
  const state = (window as unknown as Record<string, { log: unknown[] } | undefined>)[key];
  return state ? state.log.splice(0) : [];
}

interface TabDialogs {
  action: DialogAction;
  promptText?: string;
  driver?: DriverKind;
  stop?: () => Promise<void>;
  seen: RingBuffer<DialogRecord>;
  /** The log entry of the dialog that is open now (its `handled` is filled in when it closes). */
  open?: DialogRecord;
}

/**
 * JavaScript dialog handling per tab (SPEC dialog.*). With the debugger, every attached session reports
 * `Page.javascriptDialogOpening` (the Page domain is a baseline domain): a CDP policy answers it with
 * `handleJavaScriptDialog` (also covers beforeunload); without a policy the dialog stays open, is
 * recorded in {@link PendingDialogs} (page commands then fail with E_DIALOG_OPEN) and is closed on demand
 * by `dialog.accept`/`dialog.dismiss`. Without the debugger, policies are main-world overrides
 * re-installed on every navigation (persisted in {@link DocumentScriptStore}, so a policy survives a
 * background restart).
 */
export class DialogService implements DocumentScriptOwner {
  readonly scriptKind = 'dialog' as const;
  readonly #tabs = new Map<number, TabDialogs>();
  /** Tabs whose CDP dialog events are subscribed (the subscriptions outlive re-attaching). */
  readonly #tracked = new Map<number, () => void>();

  constructor(
    private readonly drivers: DriverSelector,
    private readonly sessions: CdpSessions | undefined,
    private readonly domains: CdpDomains | undefined,
    private readonly scripts: PageScripts,
    private readonly documents: DocumentScripts,
    private readonly sink: EventSink,
    groups: GroupProvider,
    private readonly pending: PendingDialogs,
    private readonly store: DocumentScriptStore,
  ) {
    groups.onEvent((event) => {
      if (event.type !== 'tab.removed') return;
      void this.#tabs.get(event.tabId)?.stop?.();
      this.#tabs.delete(event.tabId);
      this.#tracked.get(event.tabId)?.();
      this.#tracked.delete(event.tabId);
      pending.close(event.tabId);
    });
    sessions?.onAttach(({ tabId }) => this.#track(tabId));
    sessions?.onDetach(({ tabId }) => {
      // An open dialog can no longer be answered over our session: it is the user's now.
      pending.close(tabId);
      const state = this.#tabs.get(tabId);
      if (state) delete state.open;
      if (state?.driver === 'cdp') {
        state.action = 'none';
        delete state.driver;
        delete state.stop;
      }
    });
  }

  /** The dialog open in the tab (only seen with the debugger attached), or undefined. */
  pendingDialog(tabId: number): PendingDialog | undefined {
    return this.pending.get(tabId);
  }

  /** `dialog.accept` / `dialog.dismiss`: closes the dialog that is open now. */
  async respond(tabId: number, accept: boolean, promptText?: string) {
    const dialog = this.pending.get(tabId);
    const sessions = this.sessions;
    if (!dialog || !sessions) {
      if (!this.drivers.cdpAvailable()) {
        throw new TabctlError(
          'E_UNSUPPORTED',
          'Open dialogs can only be closed on demand with the debugger.',
          {
            hint: 'Set `tabctl dialog policy accept|dismiss` before the action that opens the dialog.',
          },
        );
      }
      throw new TabctlError('E_BAD_REQUEST', `No JavaScript dialog is open in tab ${tabId}.`, {
        hint: 'Dialogs a policy handled are closed already; see `tabctl dialog list`.',
      });
    }
    const params: Record<string, unknown> = { accept };
    if (accept && dialog.type === 'prompt') params.promptText = promptText ?? dialog.defaultPrompt ?? '';
    await sessions.send(tabId, HANDLE_DIALOG, params);
    this.#closed(tabId, accept);
    const handled = accept ? ('accepted' as const) : ('dismissed' as const);
    return { handled, type: dialog.type, message: dialog.message };
  }

  async setPolicy(tabId: number, action: DialogAction, promptText?: string) {
    // A dialog already blocking the page is handled by the new policy right away.
    if (action !== 'none' && this.pending.get(tabId))
      await this.respond(tabId, action === 'accept', promptText);
    const state = this.#state(tabId);
    await state.stop?.();
    delete state.stop;
    delete state.driver;
    state.action = action;
    if (promptText === undefined) delete state.promptText;
    else state.promptText = promptText;
    if (action !== 'none') {
      const driver = this.drivers.select('preferred', tabId).kind;
      state.stop =
        driver === 'cdp' ? await this.#startCdp(tabId) : await this.#startHook(tabId, action, promptText);
      state.driver = driver;
    }
    return {
      action,
      ...(promptText !== undefined ? { promptText } : {}),
      ...(state.driver ? { driver: state.driver } : {}),
    };
  }

  /**
   * Drops every dialog policy (pause): dialogs are the user's again, nothing is auto-accepted. The
   * dialog log is kept.
   */
  async releaseAll(): Promise<void> {
    await Promise.all(
      [...this.#tabs.values()].map(async (state) => {
        const stop = state.stop;
        state.action = 'none';
        delete state.stop;
        delete state.driver;
        delete state.promptText;
        await stop?.().catch(() => undefined);
      }),
    );
  }

  async list(tabId: number, clear: boolean) {
    const state = this.#state(tabId);
    if (state.driver === 'scripting') await this.#drain(tabId, state);
    const dialogs = state.seen.toArray().map((d) => ({ ...d }));
    if (clear) state.seen.clear();
    return { dialogs, pending: this.pending.get(tabId) ?? null };
  }

  #state(tabId: number): TabDialogs {
    let state = this.#tabs.get(tabId);
    if (!state) {
      state = { action: 'none', seen: new RingBuffer(CAPACITY) };
      this.#tabs.set(tabId, state);
    }
    return state;
  }

  #record(tabId: number, state: TabDialogs, record: DialogRecord): void {
    state.seen.push(record);
    this.sink.emit('dialog.opened', {
      tabId,
      type: record.type,
      message: record.message,
      handled: record.handled,
    });
  }

  /** Subscribes to the CDP dialog events of a tab once (on its first attach). */
  #track(tabId: number): void {
    const sessions = this.sessions;
    if (!sessions || this.#tracked.has(tabId)) return;
    const offs = [
      sessions.on(tabId, 'Page.javascriptDialogOpening', (raw) =>
        this.#opening(tabId, raw as { type: string; message: string; defaultPrompt?: string }),
      ),
      sessions.on(tabId, 'Page.javascriptDialogClosed', (raw) =>
        this.#closed(tabId, (raw as { result?: boolean } | undefined)?.result === true),
      ),
    ];
    this.#tracked.set(tabId, () => {
      for (const off of offs) off();
    });
  }

  #opening(tabId: number, p: { type: string; message: string; defaultPrompt?: string }): void {
    const state = this.#state(tabId);
    const auto = state.driver === 'cdp' && state.action !== 'none';
    const accept = state.action === 'accept';
    const record: DialogRecord = {
      type: p.type,
      message: p.message,
      handled: auto ? (accept ? 'accepted' : 'dismissed') : 'none',
      ts: Date.now(),
    };
    if (p.type === 'prompt') record.defaultPrompt = p.defaultPrompt ?? '';
    this.#record(tabId, state, record);
    if (auto) {
      const params: Record<string, unknown> = { accept };
      if (p.type === 'prompt' && accept) params.promptText = state.promptText ?? p.defaultPrompt ?? '';
      void this.sessions?.send(tabId, HANDLE_DIALOG, params).catch(() => undefined);
      return;
    }
    state.open = record;
    const dialog: PendingDialog = { type: record.type, message: record.message, ts: record.ts };
    if (record.defaultPrompt !== undefined) dialog.defaultPrompt = record.defaultPrompt;
    this.pending.open(tabId, dialog);
  }

  #closed(tabId: number, accepted: boolean): void {
    this.pending.close(tabId);
    const state = this.#tabs.get(tabId);
    if (state?.open) {
      state.open.handled = accepted ? 'accepted' : 'dismissed';
      delete state.open;
    }
  }

  /** CDP policy: dialogs are answered by {@link #opening}; the Page lease keeps the session attached. */
  async #startCdp(tabId: number): Promise<() => Promise<void>> {
    const domains = this.domains;
    if (!domains) throw new Error('CDP dialog handling without a debugger.');
    const release = await domains.enable(tabId, 'Page');
    this.#track(tabId);
    return release;
  }

  /** Re-registers a persisted main-world policy after a background restart. */
  async restore(record: DocumentScriptRecord): Promise<void> {
    const { action, promptText } = record.params as { action: DialogAction; promptText?: string };
    const state = this.#state(record.tabId);
    state.action = action;
    if (promptText !== undefined) state.promptText = promptText;
    state.stop = await this.#startHook(record.tabId, action, promptText, false);
    state.driver = 'scripting';
  }

  async #startHook(
    tabId: number,
    action: DialogAction,
    promptText?: string,
    now = true,
  ): Promise<() => Promise<void>> {
    const install = () =>
      this.scripts.run(tabId, installDialogPolicy, [HOOK_KEY, action, promptText ?? null], {
        world: 'MAIN',
        injectImmediately: true,
      });
    await this.documents.set(tabId, SCRIPT_KEY, install, now);
    await this.store.put({
      tabId,
      key: SCRIPT_KEY,
      kind: 'dialog',
      params: { action, ...(promptText !== undefined ? { promptText } : {}) },
    });
    return async () => {
      this.documents.delete(tabId, SCRIPT_KEY);
      await this.store.remove(tabId, SCRIPT_KEY);
      await this.#drain(tabId, this.#state(tabId), true);
      await this.scripts
        .run(tabId, installDialogPolicy, [HOOK_KEY, 'none', null], { world: 'MAIN', cleanup: true })
        .catch(() => undefined);
    };
  }

  async #drain(tabId: number, state: TabDialogs, cleanup = false): Promise<void> {
    const raw = (await this.scripts
      .run(tabId, drainDialogs, [HOOK_KEY], { world: 'MAIN', cleanup })
      .catch(() => [])) as DialogRecord[];
    for (const record of raw) this.#record(tabId, state, record);
  }
}
