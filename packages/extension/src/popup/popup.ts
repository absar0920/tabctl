import { nativeBrowserApi } from '../background/browser/api.js';
import type { ConnectionStatus } from '../background/connection/connection.js';
import type { UiStatus } from '../shared/messages.js';
import { StorageSettingsStore } from '../shared/settings-store.js';
import { byId, sendUi, UNVERIFIED } from '../shared/ui-client.js';

const api = nativeBrowserApi();
const settings = new StorageSettingsStore(api.storage);
const REFRESH_MS = 1000;

/** Swatches for native group colors. */
const COLORS: Readonly<Record<string, string>> = {
  grey: '#9aa0a6',
  blue: '#1a73e8',
  red: '#d93025',
  yellow: '#f9ab00',
  green: '#188038',
  pink: '#d01884',
  purple: '#a142f4',
  cyan: '#007b83',
  orange: '#fa903e',
};

const el = {
  instance: byId('instance'),
  dot: byId('dot'),
  state: byId('state'),
  detail: byId('detail'),
  paused: byId('paused'),
  jsOff: byId('js-off'),
  tabState: byId('tab-state'),
  addTab: byId<HTMLButtonElement>('add-tab'),
  removeTab: byId<HTMLButtonElement>('remove-tab'),
  groups: byId<HTMLUListElement>('groups'),
  createFromTab: byId<HTMLButtonElement>('create-from-tab'),
  createNew: byId<HTMLButtonElement>('create-new'),
  release: byId<HTMLButtonElement>('release'),
  pause: byId<HTMLButtonElement>('pause'),
  reconnect: byId<HTMLButtonElement>('reconnect'),
  options: byId<HTMLButtonElement>('options'),
  error: byId('error'),
};

let activeTabId: number | undefined;
let last: UiStatus | undefined;

function describeConnection(c: ConnectionStatus): { label: string; detail: string } {
  switch (c.state) {
    case 'connected':
      return {
        label: 'Connected',
        detail: `${c.url} · daemon ${c.daemonVersion ?? '?'}${c.daemonVerified === false ? ` · ${UNVERIFIED}` : ''}`,
      };
    case 'connecting':
      return { label: 'Connecting…', detail: c.url };
    case 'waiting': {
      const secs = c.nextRetryAt ? Math.max(0, Math.ceil((c.nextRetryAt - Date.now()) / 1000)) : 0;
      const why = c.lastError ? ` · ${c.lastError}` : '';
      return { label: `Daemon not reachable, retrying in ${secs}s`, detail: `${c.url}${why}` };
    }
    case 'stopped':
      return { label: 'Stopped', detail: c.url };
    default:
      return { label: 'Starting…', detail: c.url };
  }
}

function render(status: UiStatus): void {
  last = status;
  const { instance, connection } = status;
  el.instance.textContent = `${instance.label} · ${instance.browser.name} ${instance.browser.version.split('.')[0] ?? ''}`;
  el.dot.className = `dot ${connection.state}`;
  const text = describeConnection(connection);
  el.state.textContent = text.label;
  el.detail.textContent = text.detail;
  el.paused.classList.toggle('hidden', !status.paused);
  el.pause.textContent = status.paused ? 'Resume agent control' : 'Pause agent control';

  const groupId = status.tab?.groupId ?? null;
  const controlled = groupId !== null;
  const group = status.groups.find((g) => g.groupId === groupId);
  el.tabState.textContent = controlled
    ? `Controlled by the agent (group "${group?.title ?? groupId}").`
    : 'Not controlled: the agent cannot touch this tab.';
  el.addTab.classList.toggle('hidden', controlled);
  el.removeTab.classList.toggle('hidden', !controlled);
  el.addTab.disabled = activeTabId === undefined;
  el.createFromTab.disabled = activeTabId === undefined;
  el.release.disabled = status.groups.length === 0;

  el.groups.replaceChildren(
    ...(status.groups.length === 0
      ? [
          Object.assign(document.createElement('li'), {
            className: 'muted',
            textContent: 'No agent groups yet.',
          }),
        ]
      : status.groups.map((g) => {
          const li = document.createElement('li');
          const swatch = document.createElement('span');
          swatch.className = 'swatch';
          swatch.style.background = COLORS[g.color] ?? COLORS.grey ?? '';
          const label = document.createElement('span');
          label.textContent = `${g.title || '(untitled)'} — ${g.tabCount} tab${g.tabCount === 1 ? '' : 's'}${g.native ? '' : ' (virtual)'}`;
          li.append(swatch, label);
          return li;
        })),
  );
}

async function refresh(): Promise<void> {
  try {
    render(
      await sendUi<UiStatus>(
        api,
        activeTabId === undefined ? { type: 'status' } : { type: 'status', tabId: activeTabId },
      ),
    );
  } catch (error) {
    showError(error);
  }
}

function showError(error: unknown): void {
  el.error.textContent = error instanceof Error ? error.message : String(error);
  el.error.classList.remove('hidden');
}

function action(button: HTMLButtonElement, run: () => Promise<unknown>): void {
  button.addEventListener('click', async () => {
    button.disabled = true;
    el.error.classList.add('hidden');
    try {
      await run();
    } catch (error) {
      showError(error);
    } finally {
      button.disabled = false;
      await refresh();
    }
  });
}

action(el.addTab, () =>
  activeTabId === undefined ? Promise.resolve() : sendUi(api, { type: 'addTab', tabId: activeTabId }),
);
action(el.removeTab, () =>
  activeTabId === undefined ? Promise.resolve() : sendUi(api, { type: 'removeTab', tabId: activeTabId }),
);
action(el.createFromTab, () =>
  activeTabId === undefined ? Promise.resolve() : sendUi(api, { type: 'createGroup', tabId: activeTabId }),
);
action(el.createNew, () => sendUi(api, { type: 'createGroup' }));
action(el.release, () => {
  const groupId = last?.tab?.groupId ?? undefined;
  return sendUi(
    api,
    groupId === undefined || groupId === null ? { type: 'releaseGroup' } : { type: 'releaseGroup', groupId },
  );
});
action(el.pause, () => sendUi(api, { type: 'setPaused', paused: !(last?.paused ?? false) }));
action(el.reconnect, () => sendUi(api, { type: 'reconnect' }));
el.options.addEventListener('click', () => {
  void api.runtime.openOptionsPage?.();
});

const showJsOff = (allowed: boolean) => el.jsOff.classList.toggle('hidden', allowed);
void settings.load().then((s) => showJsOff(s.allowJsEvaluation));
settings.onChange(({ next }) => showJsOff(next.allowJsEvaluation));

void (async () => {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  activeTabId = tab?.id;
  await refresh();
  setInterval(refresh, REFRESH_MS);
})();
