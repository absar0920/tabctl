import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TabctlError } from '@tabctl/protocol';

export interface ScriptSummary {
  name: string;
  description?: string;
  bytes: number;
  updatedAt: string;
}

export interface Script {
  name: string;
  description?: string;
  code: string;
  path: string;
}

/** The on-disk script library (`<config>/scripts/<name>.js`). */
export interface ScriptLibrary {
  save(
    name: string,
    code: string,
    description?: string,
  ): Promise<{ name: string; path: string; bytes: number }>;
  list(): Promise<ScriptSummary[]>;
  get(name: string): Promise<Script>;
  delete(name: string): Promise<void>;
}

/** First line of a script file carrying its description. */
const HEADER = '// @description ';
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const EXT = '.js';

const parse = (text: string): { description?: string; code: string } => {
  if (!text.startsWith(HEADER)) return { code: text };
  const eol = text.indexOf('\n');
  const line = eol === -1 ? text : text.slice(0, eol);
  return { description: line.slice(HEADER.length).trim(), code: eol === -1 ? '' : text.slice(eol + 1) };
};

const notFound = (name: string) =>
  new TabctlError('E_INVALID_PARAMS', `No saved script named "${name}"`, {
    hint: 'List saved scripts with `tabctl script list`.',
  });

export class FileScriptLibrary implements ScriptLibrary {
  readonly #dir: string;

  constructor(dir: string) {
    this.#dir = dir;
  }

  async save(name: string, code: string, description?: string) {
    const path = this.#path(name);
    const oneLine = description?.replace(/\s+/g, ' ').trim();
    const text = oneLine ? `${HEADER}${oneLine}\n${code}` : code;
    await mkdir(this.#dir, { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, text, { mode: 0o600 });
    await rename(tmp, path);
    return { name, path, bytes: Buffer.byteLength(code) };
  }

  async list(): Promise<ScriptSummary[]> {
    let files: string[];
    try {
      files = await readdir(this.#dir);
    } catch {
      return [];
    }
    const names = files
      .filter((f) => f.endsWith(EXT) && NAME_RE.test(f.slice(0, -EXT.length)))
      .map((f) => f.slice(0, -EXT.length))
      .sort();
    const entries = await Promise.all(
      names.map(async (name): Promise<ScriptSummary | undefined> => {
        try {
          const path = join(this.#dir, name + EXT);
          const [text, info] = await Promise.all([readFile(path, 'utf8'), stat(path)]);
          const { description, code } = parse(text);
          const entry: ScriptSummary = {
            name,
            bytes: Buffer.byteLength(code),
            updatedAt: info.mtime.toISOString(),
          };
          if (description) entry.description = description;
          return entry;
        } catch {
          return undefined; // deleted concurrently
        }
      }),
    );
    return entries.filter((e) => e !== undefined);
  }

  async get(name: string): Promise<Script> {
    const path = this.#path(name);
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch {
      throw notFound(name);
    }
    const { description, code } = parse(text);
    return description ? { name, description, code, path } : { name, code, path };
  }

  async delete(name: string): Promise<void> {
    try {
      await unlink(this.#path(name));
    } catch {
      throw notFound(name);
    }
  }

  #path(name: string): string {
    // The registry schema already restricts names; re-check so the library is safe on its own.
    if (!NAME_RE.test(name)) throw new TabctlError('E_INVALID_PARAMS', `Invalid script name "${name}"`);
    return join(this.#dir, name + EXT);
  }
}
