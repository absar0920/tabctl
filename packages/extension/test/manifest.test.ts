import { describe, expect, it } from 'vitest';
import { createManifest, GECKO_ID } from '../scripts/manifest.mjs';

const pkg = { version: '1.2.3', description: 'd' };

describe('manifest generator', () => {
  it('chrome: service worker, debugger and pageCapture', () => {
    const m = createManifest('chrome', pkg) as Record<string, unknown> & { permissions: string[] };
    expect(m).toMatchObject({
      manifest_version: 3,
      version: '1.2.3',
      background: { service_worker: 'background.js' },
    });
    expect(m.permissions).toEqual(
      expect.arrayContaining([
        'tabs',
        'tabGroups',
        'scripting',
        'storage',
        'debugger',
        'pageCapture',
        'contentSettings',
        'alarms',
        'webNavigation',
        'cookies',
        'downloads',
        'declarativeNetRequestWithHostAccess',
        'webRequest',
      ]),
    );
    expect(m.host_permissions).toEqual(['<all_urls>']);
    expect(m.browser_specific_settings).toBeUndefined();
  });

  it('firefox: background scripts, gecko id, no chromium-only permissions', () => {
    const m = createManifest('firefox', pkg) as Record<string, unknown> & { permissions: string[] };
    expect(m.background).toEqual({ scripts: ['background.js'] });
    expect(m.browser_specific_settings).toMatchObject({
      gecko: { id: GECKO_ID, strict_min_version: expect.any(String) },
    });
    expect(m.permissions).not.toContain('debugger');
    expect(m.permissions).not.toContain('pageCapture');
    expect(m.permissions).not.toContain('contentSettings');
    expect(m.permissions).toContain('tabGroups');
    expect(m.permissions).toContain('webRequest');
    // Desktop only: the extension needs the tabctl daemon on the same machine.
    expect(m.browser_specific_settings).not.toHaveProperty('gecko_android');
    // No `upgrade-insecure-requests` (Firefox's MV3 default): it would turn ws://127.0.0.1 into wss://.
    const csp = (m.content_security_policy as { extension_pages: string }).extension_pages;
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('upgrade-insecure-requests');
    expect(() => createManifest('safari' as never, pkg)).toThrow(/Unknown target/);
  });
});
