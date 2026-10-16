import { type DeviceName, TabctlError } from '@tabctl/protocol';
import type { EmulationService, MediaOverrides } from '../devtools/emulation.js';
import { defineHandlers, type HandlerContext, type HandlerModule } from '../dispatch/handler.js';
import type { DriverSelector } from '../drivers/selector.js';

/** `emulate.*` commands (CDP only; the dispatcher rejects them without the debugger). */
export class EmulateHandlers implements HandlerModule {
  constructor(
    private readonly drivers: DriverSelector,
    private readonly emulation: EmulationService | undefined,
  ) {}

  readonly handlers = defineHandlers({
    'emulate.viewport': (
      p: { width: number; height: number; deviceScaleFactor: number; mobile: boolean },
      ctx: HandlerContext,
    ) => this.#service().viewport(ctx.tabId, p),
    'emulate.userAgent': (p: { ua: string }, ctx: HandlerContext) =>
      this.#service().userAgent(ctx.tabId, p.ua),
    'emulate.device': (p: { name: DeviceName }, ctx: HandlerContext) =>
      this.#service().device(ctx.tabId, p.name),
    'emulate.media': (p: MediaOverrides, ctx: HandlerContext) => this.#service().media(ctx.tabId, p),
    'emulate.geolocation': (
      p: { latitude: number; longitude: number; accuracy: number },
      ctx: HandlerContext,
    ) => this.#service().geolocation(ctx.tabId, p),
    'emulate.timezone': (p: { timezoneId: string }, ctx: HandlerContext) =>
      this.#service().timezone(ctx.tabId, p.timezoneId),
    'emulate.offline': (p: { offline: boolean }, ctx: HandlerContext) =>
      this.#service().offline(ctx.tabId, p.offline),
    'emulate.reset': (_p: unknown, ctx: HandlerContext) => this.#service().reset(ctx.tabId),
  });

  #service(): EmulationService {
    this.drivers.select('required');
    if (!this.emulation) throw new TabctlError('E_UNSUPPORTED', 'Emulation needs the debugger (Chromium).');
    return this.emulation;
  }
}
