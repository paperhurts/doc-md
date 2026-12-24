/**
 * The notes that were put back from Recently deleted and that no sync pass
 * has settled yet (#174).
 *
 * Why sync has to know: a pass that pushed the delete may have been cut off
 * before it could record that (the connection dropped, the app was closed).
 * Its records then still say "both sides have this note", the note is here
 * again, and the repository has none. That looks exactly like a note that
 * another device deleted, and sync would delete it here for good, out of
 * reach of Recently deleted. A note on this list is sent instead.
 *
 * Kept in localStorage, so it outlives a restart. A path leaves the list
 * when a pass has seen both sides agree on it and has recorded that
 * (`putBackSettled`): each path by itself, so one file that can never be
 * synced does not hold the others here.
 *
 * The list holds `looseKey`s. Another device may rename the folder a note was
 * put back into, in nothing but capitals, and sync then does the same here
 * before it looks at the notes; it is still the same note.
 */
import { looseKey } from "../sync/plan";
import { vaultKey } from "./session";

const STORAGE_KEY = "doc-md-put-back";

function readAll(): Record<string, string[]> {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {}; // corrupted entry: start fresh
  }
}

function write(vaultPath: string, paths: ReadonlySet<string>): void {
  const { [vaultKey(vaultPath)]: _, ...others } = readAll();
  const all = paths.size > 0 ? { ...others, [vaultKey(vaultPath)]: [...paths] } : others;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch (e) {
    console.error("[deleted] the notes that were put back could not be remembered:", e);
  }
}

/** Vault-relative, `/`-separated, as sync names them, and each as its `looseKey`. */
export function putBackPaths(vaultPath: string): ReadonlySet<string> {
  const paths = readAll()[vaultKey(vaultPath)];
  return new Set(Array.isArray(paths) ? paths.map(looseKey) : []);
}

export function rememberPutBack(vaultPath: string, paths: string[]): void {
  write(vaultPath, new Set([...putBackPaths(vaultPath), ...paths.map(looseKey)]));
}

/** Both sides agree on these (`looseKey`s) now: from here on, a delete on another device counts again. */
export function settlePutBack(vaultPath: string, paths: ReadonlySet<string>): void {
  if (paths.size === 0) return;
  write(vaultPath, new Set([...putBackPaths(vaultPath)].filter((path) => !paths.has(path))));
}
