import { AgentError } from './errors.js';
import type { StorageAreaName } from './protocol.js';

/** localStorage / sessionStorage of the page origin (shared between the page and the isolated world). */
function area(name: StorageAreaName): Storage {
  try {
    return name === 'local' ? localStorage : sessionStorage;
  } catch (error) {
    throw new AgentError(
      'E_PERMISSION',
      `${name}Storage is not available on this page: ${(error as Error).message}`,
      'Pages with an opaque origin (data:, sandboxed iframes, file: in some browsers) have no web storage.',
    );
  }
}

export function storageGet(name: StorageAreaName, key?: string) {
  const storage = area(name);
  if (key !== undefined) return { origin: location.origin, key, value: storage.getItem(key) };
  const entries: Record<string, string> = {};
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k !== null) entries[k] = storage.getItem(k) ?? '';
  }
  return { origin: location.origin, entries };
}

export function storageSet(name: StorageAreaName, key: string, value: string) {
  try {
    area(name).setItem(key, value);
  } catch (error) {
    throw new AgentError(
      'E_SCRIPT_ERROR',
      `Could not store ${JSON.stringify(key)}: ${(error as Error).message}`,
    );
  }
  return { origin: location.origin, key };
}

export function storageClear(name: StorageAreaName, key?: string) {
  const storage = area(name);
  if (key !== undefined) {
    const existed = storage.getItem(key) !== null;
    storage.removeItem(key);
    return { origin: location.origin, removed: existed ? 1 : 0 };
  }
  const removed = storage.length;
  storage.clear();
  return { origin: location.origin, removed };
}
