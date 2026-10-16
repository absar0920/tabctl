import type { Container } from '@tabctl/di';
import { nativeBrowserApi } from './browser/api.js';
import { createBackgroundContainer, startBackground } from './container.js';
import { collectSignals, detectBrowser, detectCapabilities } from './env/detect.js';
import { StaticEnvironment } from './env/instance.js';
import { TOKENS } from './tokens.js';
import { isEnvelope } from './ui/bridge.js';

/**
 * Background entry point (service worker on Chromium, background script on Firefox).
 * MV3 only delivers wake-up events to listeners registered synchronously during the first run of the
 * script, so the listeners are attached here and forward to services once startup has finished.
 */
const api = nativeBrowserApi();

async function boot(): Promise<Container> {
  const signals = await collectSignals(api, navigator);
  const environment = new StaticEnvironment(
    detectBrowser(signals),
    detectCapabilities(api),
    api.runtime.getManifest().version,
  );
  const container = createBackgroundContainer({ api, environment });
  await startBackground(container);
  return container;
}

const ready = boot();
ready.catch((error: unknown) => console.error('[tabctl] startup failed', error));

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isEnvelope(message)) return undefined;
  ready.then(
    (c) => c.resolve(TOKENS.ui).receive(message, sender, sendResponse),
    (error: unknown) => sendResponse({ ok: false, error: `tabctl failed to start: ${String(error)}` }),
  );
  return true;
});
api.alarms?.onAlarm.addListener((alarm) => {
  void ready.then((c) => c.resolve(TOKENS.watchdog).handleAlarm(alarm));
});
// Having these listeners makes the browser start the worker at browser start-up and after install.
api.runtime.onStartup.addListener(() => undefined);
api.runtime.onInstalled.addListener(() => undefined);
