import { parseArgs } from 'node:util';
import { insecureRemoteWarning, TABCTL_VERSION, TabctlError } from '@tabctl/protocol';
import { createDaemon } from './daemon.js';
import { isLogLevel, LOG_LEVELS } from './logger.js';
import { type DaemonOptions, isLoopback } from './options.js';

export const DAEMON_USAGE = `tabctld ${TABCTL_VERSION} - tabctl broker between CLI clients and browser extensions

Usage: tabctld [options]

  --host <ip>                 Interface to bind (default 127.0.0.1, env TABCTL_HOST)
  --port <n>                  Port (default 47321, 0 = random, env TABCTL_PORT)
  --config-dir <dir>          Config directory (default ~/.config/tabctl, env TABCTL_CONFIG_DIR)
  --log-level <level>         ${LOG_LEVELS.join('|')} (default info, env TABCTL_LOG_LEVEL)
  --foreground                Also log to stderr
  --require-extension-token   Extensions must present the pairing token
  --insecure-remote           Allow a non-loopback --host although traffic is unencrypted
                              (prefer an SSH tunnel or a TLS-terminating reverse proxy)
  -h, --help                  Show this help
  -V, --version               Show the version
`;

export type DaemonCommand = { kind: 'help' } | { kind: 'version' } | { kind: 'run'; options: DaemonOptions };

/** Parses `tabctld` arguments. Throws E_INVALID_PARAMS on bad input. */
export function parseDaemonArgs(argv: readonly string[]): DaemonCommand {
  let values: ReturnType<typeof parse>['values'];
  try {
    values = parse(argv).values;
  } catch (error) {
    throw new TabctlError('E_INVALID_PARAMS', (error as Error).message, { hint: 'See tabctld --help.' });
  }
  if (values.help) return { kind: 'help' };
  if (values.version) return { kind: 'version' };
  const options: DaemonOptions = { handleSignals: true };
  if (values.host !== undefined) options.host = values.host;
  if (values.port !== undefined) {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65_535) {
      throw new TabctlError('E_INVALID_PARAMS', `Invalid --port "${values.port}"`);
    }
    options.port = port;
  }
  if (values['config-dir'] !== undefined) options.configDir = values['config-dir'];
  if (values['log-level'] !== undefined) {
    if (!isLogLevel(values['log-level'])) {
      throw new TabctlError('E_INVALID_PARAMS', `Invalid --log-level "${values['log-level']}"`, {
        hint: `One of ${LOG_LEVELS.join(', ')}.`,
      });
    }
    options.logLevel = values['log-level'];
  }
  if (values.foreground) options.logToStderr = true;
  if (values['require-extension-token']) options.requireExtensionToken = true;
  if (values['insecure-remote']) options.insecureRemote = true;
  return { kind: 'run', options };
}

function parse(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: false,
    options: {
      host: { type: 'string' },
      port: { type: 'string' },
      'config-dir': { type: 'string' },
      'log-level': { type: 'string' },
      foreground: { type: 'boolean' },
      'require-extension-token': { type: 'boolean' },
      'insecure-remote': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'V' },
    },
  });
}

/** Entry point of the `tabctld` binary; resolves with the process exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  try {
    const command = parseDaemonArgs(argv);
    if (command.kind === 'help') {
      process.stdout.write(DAEMON_USAGE);
      return 0;
    }
    if (command.kind === 'version') {
      process.stdout.write(`${TABCTL_VERSION}\n`);
      return 0;
    }
    const daemon = await createDaemon(command.options);
    // Loud on purpose (also logged): a remote bind is cleartext.
    if (!isLoopback(daemon.host))
      process.stderr.write(`tabctld: ${insecureRemoteWarning(daemon.host, daemon.port)}\n`);
    if (command.options.logToStderr) {
      process.stderr.write(`tabctld listening on ${daemon.url} (pid ${process.pid})\n`);
    }
    await daemon.closed;
    return 0;
  } catch (error) {
    const e = TabctlError.from(error);
    process.stderr.write(`tabctld: ${e.message}${e.hint ? `\n  hint: ${e.hint}` : ''}\n`);
    return e.exitCode;
  }
}
