/**
 * A list for each vault, kept in localStorage so that it outlives a restart:
 * what sync has to know, and neither the files nor its own records can tell it.
 */
import { vaultKey } from "./session";

export interface VaultList<T> {
  get(vaultPath: string): T[];
  /** False if it could not be saved: then the list is as it was. */
  set(vaultPath: string, items: T[]): boolean;
}

/** `isItem` keeps out what cannot be an entry: the storage may be damaged. */
export function vaultList<T>(storageKey: string, isItem: (item: unknown) => item is T): VaultList<T> {
  function readAll(): Record<string, unknown> {
    try {
      const parsed = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {}; // corrupted entry: start fresh
    }
  }

  return {
    get(vaultPath) {
      const items = readAll()[vaultKey(vaultPath)];
      return Array.isArray(items) ? items.filter(isItem) : [];
    },
    set(vaultPath, items) {
      const { [vaultKey(vaultPath)]: _, ...others } = readAll();
      const all = items.length > 0 ? { ...others, [vaultKey(vaultPath)]: items } : others;
      try {
        localStorage.setItem(storageKey, JSON.stringify(all));
        return true;
      } catch (e) {
        console.error(`[sync] ${storageKey} could not be saved:`, e);
        return false;
      }
    },
  };
}
