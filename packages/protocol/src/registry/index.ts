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

/**
 * The slots that `count` CLI positionals fill, in order (SPEC §8 "Arguments"); the last slot repeats
 * when it is a variadic array. Slots already given as flags (`filled`) are skipped while the
 * positionals fit the others (`type --locator e3 hi`; otherwise binding one twice is reported). When
 * fewer positionals are given than there are open slots, optional slots that come before a required one
 * are left out first, so `tabctl type hello` binds `text` (usage `[locator] <text>`) while
 * `tabctl type e3 hello` and `tabctl type e3 --text hi` bind `locator`. A trailing optional slot
 * (`tab open [url]`) is unaffected.
 */
export function positionalSlots(
  command: CommandSpec,
  count: number,
  filled: ReadonlySet<string> = new Set(),
): string[] {
  const props = command.params.properties;
  const isArray = (slot: string): boolean => {
    const type = props[slot]?.type;
    return type === 'array' || (Array.isArray(type) && type.includes('array'));
  };
  const all = command.cli.positionals;
  const unfilled = all.filter((slot) => !filled.has(slot) || isArray(slot));
  const variadic = unfilled.length > 0 && isArray(unfilled[unfilled.length - 1] as string);
  const open = count <= unfilled.length || variadic ? unfilled : [...all];
  const required = new Set(command.params.required ?? []);
  let drop = open.length - count;
  if (drop <= 0) return open;
  let lastRequired = -1;
  open.forEach((slot, i) => {
    if (required.has(slot)) lastRequired = i;
  });
  return open.filter((slot, i) => {
    if (drop > 0 && i < lastRequired && !required.has(slot)) {
      drop--;
      return false;
    }
    return true;
  });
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
