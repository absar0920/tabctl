/**
 * Manifest generator: one shared MV3 manifest, with per-browser differences only.
 * - chrome (Chromium family: Chrome, Edge, Brave, Vivaldi, Opera): background service worker, debugger & pageCapture.
 * - firefox: background scripts (event page), gecko id, no debugger/pageCapture (not available).
 */

export const TARGETS = /** @type {const} */ (['chrome', 'firefox']);
export const GECKO_ID = 'tabctl@tabctl.dev';
export const FIREFOX_MIN_VERSION = '140.0';
export const FIREFOX_ANDROID_MIN_VERSION = '142.0';
export const CHROME_MIN_VERSION = '120';

const COMMON_PERMISSIONS = [
  'tabs',
  'tabGroups',
  'scripting',
  'storage',
  'cookies',
  'downloads',
  'declarativeNetRequestWithHostAccess',
  'webNavigation',
  'webRequest',
  'alarms',
];
const CHROME_ONLY_PERMISSIONS = ['debugger', 'pageCapture', 'contentSettings'];

const ICONS = {
  16: 'icons/icon-16.png',
  32: 'icons/icon-32.png',
  48: 'icons/icon-48.png',
  128: 'icons/icon-128.png',
};

/**
 * @param {'chrome' | 'firefox'} target
 * @param {{ version: string, description: string }} pkg
 */
export function createManifest(target, pkg) {
  if (!TARGETS.includes(target)) throw new Error(`Unknown target "${target}"`);
  const manifest = {
    manifest_version: 3,
    name: 'tabctl',
    short_name: 'tabctl',
    version: pkg.version,
    description: pkg.description,
    icons: ICONS,
    action: { default_title: 'tabctl', default_popup: 'popup/popup.html', default_icon: ICONS },
    options_ui: { page: 'options/options.html', open_in_tab: true },
    permissions:
      target === 'chrome' ? [...COMMON_PERMISSIONS, ...CHROME_ONLY_PERMISSIONS] : [...COMMON_PERMISSIONS],
    host_permissions: ['<all_urls>'],
  };
  if (target === 'chrome') {
    return {
      ...manifest,
      minimum_chrome_version: CHROME_MIN_VERSION,
      background: { service_worker: 'background.js' },
    };
  }
  return {
    ...manifest,
    background: { scripts: ['background.js'] },
    // Firefox's MV3 default CSP for extension pages adds `upgrade-insecure-requests`, which turns the
    // daemon's ws://127.0.0.1 URL into wss:// (a TLS handshake the daemon cannot answer).
    content_security_policy: { extension_pages: "script-src 'self'; object-src 'self'" },
    browser_specific_settings: {
      gecko: {
        id: GECKO_ID,
        strict_min_version: FIREFOX_MIN_VERSION,
        data_collection_permissions: { required: ['none'] },
      },
      // data_collection_permissions needs Firefox for Android 142+.
      gecko_android: { strict_min_version: FIREFOX_ANDROID_MIN_VERSION },
    },
  };
}
