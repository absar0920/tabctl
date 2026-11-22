import { TabctlError } from '@tabctl/protocol';
import type { SettingsStore } from '../../shared/settings-store.js';
import type { Environment } from '../env/instance.js';
import type { CdpSessions } from './cdp-sessions.js';
import type { Driver } from './driver.js';

/**
 * How much a command gains from CDP:
 * - `required`: CDP only (PDF, accessibility tree, emulation, uploads) → E_UNSUPPORTED without it.
 * - `preferred`: works with both, better with CDP (trusted clicks, CSP-proof eval, full-page capture).
 * - `none`: portable work; CDP only when the user set the debugger option to `always`.
 */
export type CdpBenefit = 'required' | 'preferred' | 'none';

export interface DriverSelector {
  /**
   * The driver for a command. With `tabId`, a tab whose page currently refuses the debugger (a frame of
   * another extension, see {@link CdpSessions.isBlocked}) gets page scripts; `required` then fails.
   */
  select(benefit?: CdpBenefit, tabId?: number): Driver;
  /** True when the debugger exists in this browser and is not disabled in the options. */
  cdpAvailable(): boolean;
}

/** Applies the `debugger: auto|always|never` option (SPEC §5). */
export class OptionDriverSelector implements DriverSelector {
  constructor(
    private readonly settings: SettingsStore,
    private readonly env: Environment,
    private readonly scripting: Driver,
    private readonly cdp: Driver | undefined,
    private readonly sessions?: CdpSessions,
  ) {}

  cdpAvailable(): boolean {
    return this.cdp !== undefined && this.env.has('debugger') && this.settings.get().debugger !== 'never';
  }

  select(benefit: CdpBenefit = 'none', tabId?: number): Driver {
    const available = this.cdpAvailable();
    const blocked = available && tabId !== undefined && this.sessions?.isBlocked(tabId) === true;
    if (benefit === 'required') {
      if (blocked) {
        throw new TabctlError(
          'E_PERMISSION',
          `The page in tab ${tabId} contains a frame of another extension, so the browser refuses the debugger this command needs.`,
          {
            hint: 'Disable the other extension (password manager, wallet, ad blocker) on this site, or reload the tab and retry.',
          },
        );
      }
      if (available && this.cdp) return this.cdp;
      throw new TabctlError(
        'E_UNSUPPORTED',
        this.env.has('debugger')
          ? 'This command needs the debugger, which is disabled in the tabctl extension options.'
          : `This command needs the Chrome DevTools protocol, which ${this.env.browser.name} does not provide.`,
        {
          hint: this.env.has('debugger')
            ? 'Set "Debugger usage" to auto or always in the extension options.'
            : 'Use a Chromium-based browser (Chrome, Edge, Brave, Vivaldi, Opera) for this command.',
        },
      );
    }
    if (!available || !this.cdp || blocked) return this.scripting;
    const mode = this.settings.get().debugger;
    if (mode === 'always' || (mode === 'auto' && benefit === 'preferred')) return this.cdp;
    return this.scripting;
  }
}

/**
 * Raw CDP access for commands that only exist in the DevTools protocol (PDF, accessibility tree,
 * uploads): applies the same availability rules as `select('required')`.
 */
export function requireCdp(
  drivers: DriverSelector,
  sessions: CdpSessions | undefined,
  tabId?: number,
): CdpSessions {
  drivers.select('required', tabId);
  if (!sessions) throw new TabctlError('E_UNSUPPORTED', 'The debugger is unavailable in this browser.');
  return sessions;
}
