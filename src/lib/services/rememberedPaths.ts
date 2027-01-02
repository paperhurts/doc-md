/**
 * Files that sync has to know something about, which neither the vault nor its
 * own records can tell it. Kept in localStorage, per vault, so that it outlives
 * a restart.
 *
 * The lists hold `looseKey`s. Another device may rename the folder a file is
 * in, in nothing but capitals, and sync then does the same here before it
 * looks at the files; it is still the same file.
 */
import { looseKey } from "../sync/plan";
import { vaultKey } from "./session";

export interface RememberedPaths {
  /** The paths on the list, each as its `looseKey`. */
  get(vaultPath: string): ReadonlySet<string>;
  /** Vault-relative, `/`-separated, as sync names them. */
  add(vaultPath: string, paths: string[]): void;
  /** Takes paths or `looseKey`s. */
  remove(vaultPath: string, paths: Iterable<string>): void;
}

export function rememberedPaths(storageKey: string): RememberedPaths {
  function readAll(): Record<string, string[]> {
    try {
      const parsed = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {}; // corrupted entry: start fresh
    }
  }

  function write(vaultPath: string, paths: ReadonlySet<string>): void {
    const { [vaultKey(vaultPath)]: _, ...others } = readAll();
    const all = paths.size > 0 ? { ...others, [vaultKey(vaultPath)]: [...paths] } : others;
    try {
      localStorage.setItem(storageKey, JSON.stringify(all));
    } catch (e) {
      console.error(`[sync] ${storageKey} could not be saved:`, e);
    }
  }

  function get(vaultPath: string): ReadonlySet<string> {
    const paths = readAll()[vaultKey(vaultPath)];
    return new Set(Array.isArray(paths) ? paths.map(looseKey) : []);
  }

  return {
    get,
    add(vaultPath, paths) {
      if (paths.length > 0) write(vaultPath, new Set([...get(vaultPath), ...paths.map(looseKey)]));
    },
    remove(vaultPath, paths) {
      const gone = new Set([...paths].map(looseKey));
      if (gone.size > 0) write(vaultPath, new Set([...get(vaultPath)].filter((path) => !gone.has(path))));
    },
  };
}
