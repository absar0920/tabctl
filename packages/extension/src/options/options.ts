import { GROUP_COLORS } from '@tabctl/protocol';
import { nativeBrowserApi } from '../background/browser/api.js';
import type { UiStatus } from '../shared/messages.js';
import { DEFAULT_SETTINGS, type DebuggerMode, isValidDaemonUrl, type Settings } from '../shared/settings.js';
import { StorageSettingsStore } from '../shared/settings-store.js';
import { byId, sendUi, UNVERIFIED } from '../shared/ui-client.js';

const api = nativeBrowserApi();
const store = new StorageSettingsStore(api.storage);

const field = {
  daemonUrl: byId<HTMLInputElement>('daemonUrl'),
  token: byId<HTMLInputElement>('token'),
  label: byId<HTMLInputElement>('label'),
  groupTitle: byId<HTMLInputElement>('groupTitle'),
  groupColor: byId<HTMLSelectElement>('groupColor'),
  autoCreateGroup: byId<HTMLInputElement>('autoCreateGroup'),
  debugger: byId<HTMLSelectElement>('debugger'),
  allowJsEvaluation: byId<HTMLInputElement>('allowJsEvaluation'),
};
const form = byId<HTMLFormElement>('form');
const saved = byId('saved');

for (const color of GROUP_COLORS) field.groupColor.append(new Option(color, color));

function fill(settings: Settings): void {
  field.daemonUrl.value = settings.daemonUrl;
  field.token.value = settings.token;
  field.label.value = settings.label;
  field.groupTitle.value = settings.groupTitle;
  field.groupColor.value = settings.groupColor;
  field.autoCreateGroup.checked = settings.autoCreateGroup;
  field.debugger.value = settings.debugger;
  field.allowJsEvaluation.checked = settings.allowJsEvaluation;
}

function read(): Partial<Settings> {
  return {
    daemonUrl: field.daemonUrl.value.trim(),
    token: field.token.value.trim(),
    label: field.label.value.trim(),
    groupTitle: field.groupTitle.value.trim(),
    groupColor: field.groupColor.value as Settings['groupColor'],
    autoCreateGroup: field.autoCreateGroup.checked,
    debugger: field.debugger.value as DebuggerMode,
    allowJsEvaluation: field.allowJsEvaluation.checked,
  };
}

function flash(message: string): void {
  saved.textContent = message;
  setTimeout(() => {
    if (saved.textContent === message) saved.textContent = '';
  }, 2500);
}

field.daemonUrl.addEventListener('input', () => {
  field.daemonUrl.setCustomValidity(
    isValidDaemonUrl(field.daemonUrl.value.trim()) ? '' : 'Use a ws:// or wss:// URL.',
  );
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;
  fill(await store.update(read()));
  flash('Saved.');
});

byId<HTMLButtonElement>('reset').addEventListener('click', async () => {
  fill(await store.update({ ...DEFAULT_SETTINGS }));
  flash('Defaults restored.');
});

async function refreshStatus(): Promise<void> {
  try {
    const status = await sendUi<UiStatus>(api, { type: 'status' });
    const c = status.connection;
    byId('dot').className = `dot ${c.state}`;
    byId('state').textContent =
      c.state === 'connected' ? `Connected (daemon ${c.daemonVersion ?? '?'})` : `Not connected (${c.state})`;
    byId('detail').textContent =
      c.lastError && c.state !== 'connected'
        ? `${c.url} · ${c.lastError}`
        : c.state === 'connected' && c.daemonVerified === false
          ? `${c.url} · ${UNVERIFIED}`
          : c.url;
    const rows: [string, string][] = [
      ['Instance id', status.instance.instanceId],
      ['Label', status.instance.label],
      ['Browser', `${status.instance.browser.name} ${status.instance.browser.version}`],
      ['Extension', status.instance.extensionVersion],
      ['Capabilities', status.instance.capabilities.join(', ')],
      ['Tab groups', status.nativeGroups ? 'native' : 'virtual (badge "AI")'],
    ];
    byId('instance').replaceChildren(
      ...rows.flatMap(([k, v]) => [
        Object.assign(document.createElement('dt'), { textContent: k }),
        Object.assign(document.createElement('dd'), { textContent: v }),
      ]),
    );
  } catch (error) {
    byId('state').textContent = `Background unavailable: ${(error as Error).message}`;
  }
}

void store.load().then(fill);
store.onChange(({ next }) => fill(next));
void refreshStatus();
setInterval(refreshStatus, 1500);
