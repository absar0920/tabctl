import type { EventSink } from '../connection/connection.js';
import type { CdpSessions } from '../drivers/cdp-sessions.js';
import type { DriverKind } from '../drivers/driver.js';
import type { PageScripts } from '../drivers/scripts.js';
import type { DriverSelector } from '../drivers/selector.js';
import type { GroupProvider } from '../groups/provider.js';
import type { CdpDomains } from './cdp-domains.js';
import type { DocumentScripts } from './document-scripts.js';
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
}

/**
 * JavaScript dialog handling per tab (SPEC dialog.*): CDP `Page.javascriptDialogOpening` +
 * `handleJavaScriptDialog` (also covers beforeunload) when the debugger is available, else main-world
 * overrides re-installed on every navigation.
 */
export class DialogService {
  readonly #tabs = new Map<number, TabDialogs>();

  constructor(
    private readonly drivers: DriverSelector,
    private readonly sessions: CdpSessions | undefined,
    private readonly domains: CdpDomains | undefined,
    private readonly scripts: PageScripts,
    private readonly documents: DocumentScripts,
    private readonly sink: EventSink,
    groups: GroupProvider,
  ) {
    groups.onEvent((event) => {
      if (event.type !== 'tab.removed') return;
      void this.#tabs.get(event.tabId)?.stop?.();
      this.#tabs.delete(event.tabId);
    });
    sessions?.onDetach(({ tabId }) => {
      const state = this.#tabs.get(tabId);
      if (state?.driver === 'cdp') {
        state.action = 'none';
        delete state.driver;
        delete state.stop;
      }
    });
  }

  async setPolicy(tabId: number, action: DialogAction, promptText?: string) {
    const state = this.#state(tabId);
    await state.stop?.();
    delete state.stop;
    delete state.driver;
    state.action = action;
    if (promptText === undefined) delete state.promptText;
    else state.promptText = promptText;
    if (action !== 'none') {
      const driver = this.drivers.select('preferred').kind;
      state.stop =
        driver === 'cdp'
          ? await this.#startCdp(tabId, state)
          : await this.#startHook(tabId, action, promptText);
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

  async list(tabId: number, clear: boolean): Promise<{ dialogs: DialogRecord[] }> {
    const state = this.#state(tabId);
    if (state.driver === 'scripting') await this.#drain(tabId, state);
    const dialogs = state.seen.toArray();
    if (clear) state.seen.clear();
    return { dialogs };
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

  async #startCdp(tabId: number, state: TabDialogs): Promise<() => Promise<void>> {
    const sessions = this.sessions;
    const domains = this.domains;
    if (!sessions || !domains) throw new Error('CDP dialog handling without a debugger.');
    const off = sessions.on(tabId, 'Page.javascriptDialogOpening', (raw) => {
      const p = raw as { type: string; message: string; defaultPrompt?: string };
      const accept = state.action === 'accept';
      const record: DialogRecord = {
        type: p.type,
        message: p.message,
        handled: state.action === 'none' ? 'none' : accept ? 'accepted' : 'dismissed',
        ts: Date.now(),
      };
      if (p.type === 'prompt') record.defaultPrompt = p.defaultPrompt ?? '';
      this.#record(tabId, state, record);
      if (state.action === 'none') return;
      const params: Record<string, unknown> = { accept };
      if (p.type === 'prompt' && accept) params.promptText = state.promptText ?? p.defaultPrompt ?? '';
      void sessions.send(tabId, 'Page.handleJavaScriptDialog', params).catch(() => undefined);
    });
    let release: () => Promise<void>;
    try {
      release = await domains.enable(tabId, 'Page');
    } catch (error) {
      off();
      throw error;
    }
    return async () => {
      off();
      await release();
    };
  }

  async #startHook(tabId: number, action: DialogAction, promptText?: string): Promise<() => Promise<void>> {
    const install = () =>
      this.scripts.run(tabId, installDialogPolicy, [HOOK_KEY, action, promptText ?? null], {
        world: 'MAIN',
        injectImmediately: true,
      });
    await this.documents.set(tabId, SCRIPT_KEY, install);
    return async () => {
      this.documents.delete(tabId, SCRIPT_KEY);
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
