import { CLI_COMMANDS } from './cli.js';
import { captureCommands } from './commands/capture.js';
import { daemonCommands, metaCommands, scriptCommands } from './commands/daemon.js';
import {
  consoleCommands,
  cookieCommands,
  dialogCommands,
  downloadCommands,
  emulateCommands,
  networkCommands,
  storageCommands,
} from './commands/devtools.js';
import { elementCommands, inputCommands, waitCommands } from './commands/interaction.js';
import { pageCommands } from './commands/page.js';
import { jsCommands } from './commands/scripting.js';
import { groupCommands, tabCommands } from './commands/tabs.js';
import type { CliCommandSpec, CommandSpec } from './types.js';

/** Every wire command, grouped by namespace in documentation order. */
export const COMMANDS: readonly CommandSpec[] = [
  ...daemonCommands,
  ...groupCommands,
  ...tabCommands,
  ...pageCommands,
  ...elementCommands,
  ...inputCommands,
  ...waitCommands,
  ...jsCommands,
  ...scriptCommands,
  ...captureCommands,
  ...consoleCommands,
  ...networkCommands,
  ...cookieCommands,
  ...storageCommands,
  ...emulateCommands,
  ...dialogCommands,
  ...downloadCommands,
  ...metaCommands,
];

const BY_METHOD = new Map<string, CommandSpec>(COMMANDS.map((c) => [c.method, c]));

export function getCommand(method: string): CommandSpec | undefined {
  return BY_METHOD.get(method);
}

/** Namespace of a method (`tab` for `tab.open`, `batch` for `batch`). */
export const namespaceOf = (method: string): string => {
  const dot = method.indexOf('.');
  return dot === -1 ? method : method.slice(0, dot);
};

/** What leading CLI words resolve to: a wire command or a CLI-only command. */
export type CliTarget = { kind: 'wire'; command: CommandSpec } | { kind: 'cli'; command: CliCommandSpec };

interface TrieNode {
  target?: CliTarget;
  children: Map<string, TrieNode>;
}

const trie: TrieNode = { children: new Map() };
const insert = (words: readonly string[], target: CliTarget): void => {
  let node = trie;
  for (const word of words) {
    let next = node.children.get(word);
    if (!next) {
      next = { children: new Map() };
      node.children.set(word, next);
    }
    node = next;
  }
  node.target = target;
};
for (const command of COMMANDS) {
  for (const words of [command.cli.path, ...command.cli.aliases]) insert(words, { kind: 'wire', command });
}
for (const command of CLI_COMMANDS) insert(command.path, { kind: 'cli', command });

/**
 * Finds the command addressed by leading CLI words (longest match over paths and aliases).
 * `consumed` is the number of words that named the command; the rest are positionals.
 */
export function resolveCli(words: readonly string[]): (CliTarget & { consumed: number }) | undefined {
  let node = trie;
  let found: (CliTarget & { consumed: number }) | undefined;
  for (let i = 0; i < words.length; i++) {
    const next = node.children.get(words[i] as string);
    if (!next) break;
    node = next;
    if (node.target) found = { ...node.target, consumed: i + 1 };
  }
  return found;
}

/** Sub-command words available after a prefix (for help and shell completion). */
export function cliChildren(prefix: readonly string[]): string[] {
  let node: TrieNode | undefined = trie;
  for (const word of prefix) {
    node = node.children.get(word);
    if (!node) return [];
  }
  return [...node.children.keys()].sort();
}
