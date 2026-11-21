import type { CallOptions } from '@tabctl/client';
import {
  type CommandSpec,
  ENV,
  formatIssues,
  isGroupName,
  MAX_GROUP_NAME_LENGTH,
  MAX_TIMEOUT_MS,
  TabctlError,
  usageOf,
  validate,
} from '@tabctl/protocol';
import type { GlobalOptions } from '../argv/parser.js';

/**
 * Validates CLI-supplied params against the command schema with coercion (`"5"` -> 5, scalar ->
 * array). Defaults are left to the daemon so requests stay small.
 */
export function validateParams(
  command: CommandSpec,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const res = validate<Record<string, unknown>>(command.params, params, {
    coerce: true,
    applyDefaults: false,
  });
  if (res.ok) return res.value;
  throw new TabctlError('E_INVALID_PARAMS', `${command.method}: ${formatIssues(res.errors)}`, {
    hint: `Usage: ${usageOf(command)}. See \`tabctl help ${command.cli.path.join(' ')}\`.`,
    data: { errors: res.errors },
  });
}

/**
 * Parses `--timeout` (milliseconds; `s`/`m` suffixes accepted). Must be at least 1 ms; values above
 * {@link MAX_TIMEOUT_MS} (≈ 24.8 days, "no limit" in practice) are clamped to it.
 */
export function parseTimeout(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m)?\s*$/.exec(text);
  if (!m) {
    throw new TabctlError('E_INVALID_PARAMS', `Invalid --timeout "${text}"`, {
      hint: 'Milliseconds, e.g. --timeout 60000 (or 60s, 2m).',
    });
  }
  const n = Number(m[1]);
  const factor = m[2] === 's' ? 1000 : m[2] === 'm' ? 60_000 : 1;
  const ms = Math.round(n * factor);
  if (ms < 1) {
    throw new TabctlError('E_INVALID_PARAMS', `Invalid --timeout "${text}": must be at least 1 ms`, {
      hint: `Milliseconds, e.g. --timeout 60000 (or 60s, 2m); at most ${MAX_TIMEOUT_MS} (larger values are clamped).`,
    });
  }
  return Math.min(ms, MAX_TIMEOUT_MS);
}

/** Call options from global flags: `--browser` (env TABCTL_BROWSER), `--group` (env TABCTL_GROUP) and `--timeout`. */
export function callOptionsFor(
  globals: GlobalOptions,
  env: Readonly<Record<string, string | undefined>>,
): CallOptions {
  const options: CallOptions = {};
  const target = globals.browser ?? (env[ENV.browser] || undefined);
  if (target !== undefined) options.target = target;
  const group = globals.group ?? (env[ENV.group]?.trim() || undefined);
  if (group !== undefined) {
    if (!isGroupName(group)) {
      throw new TabctlError('E_INVALID_PARAMS', `Invalid agent group name "${group}"`, {
        hint: `Use 1 to ${MAX_GROUP_NAME_LENGTH} characters on one line, e.g. --group shop.`,
      });
    }
    options.group = group;
  }
  const timeoutMs = parseTimeout(globals.timeout);
  if (timeoutMs !== undefined) options.timeoutMs = timeoutMs;
  return options;
}
