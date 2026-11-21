import type { Capability } from '../frames.js';
import type { JsonSchema, ObjectSchema } from '../schema.js';
import { TAB } from './params.js';
import type { CliFlag, CommandSpec, Executor, ParamMap } from './types.js';

export interface CommandDef {
  method: string;
  summary: string;
  description: string;
  params?: ParamMap;
  required?: readonly string[];
  result: string;
  /** Default: `extension`. */
  executor?: Executor;
  /** Default: true for extension commands, false for daemon commands. */
  tabScoped?: boolean;
  readOnly?: boolean;
  destructive?: boolean;
  streaming?: boolean;
  /** Default: true unless streaming. */
  tool?: boolean;
  cli?: {
    path?: readonly string[];
    aliases?: readonly (readonly string[])[];
    positionals?: readonly string[];
    flags?: readonly CliFlag[];
  };
  examples: readonly string[];
  requires?: readonly Capability[];
  evaluatesCode?: boolean;
}

export const kebab = (s: string): string => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** Builds a registry entry with defaults: CLI path from the method, `tab` param for tab-scoped commands. */
export function defineCommand(def: CommandDef): CommandSpec {
  const executor = def.executor ?? 'extension';
  const tabScoped = def.tabScoped ?? executor === 'extension';
  const streaming = def.streaming ?? false;
  const properties: Record<string, JsonSchema> = { ...def.params };
  if (tabScoped && !properties.tab) properties.tab = TAB;
  const params: ObjectSchema = { type: 'object', properties, additionalProperties: false };
  if (def.required && def.required.length > 0) params.required = def.required;
  const spec: CommandSpec = {
    method: def.method,
    summary: def.summary,
    description: def.description,
    params,
    result: def.result,
    executor,
    tabScoped,
    readOnly: def.readOnly ?? false,
    destructive: def.destructive ?? false,
    streaming,
    tool: def.tool ?? !streaming,
    cli: {
      path: def.cli?.path ?? def.method.split('.').map(kebab),
      aliases: def.cli?.aliases ?? [],
      positionals: def.cli?.positionals ?? [],
      flags: def.cli?.flags ?? [],
    },
    examples: def.examples,
  };
  if (def.requires) spec.requires = def.requires;
  if (def.evaluatesCode) spec.evaluatesCode = true;
  return spec;
}
