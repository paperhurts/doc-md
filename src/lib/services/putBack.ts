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
 * A path leaves the list when a pass has seen both sides agree on it and has
 * recorded that (`putBackSettled`): each path by itself, so one file that can
 * never be synced does not hold the others here. From then on, a delete on
 * another device counts again.
 */
import { looseKey } from "../sync/plan";
import { vaultList } from "./vaultList";

/**
 * Of `looseKey`s. Another device may rename the folder a file is in, in nothing
 * but capitals, and sync then does the same here before it looks at the files;
 * it is still the same file.
 */
const list = vaultList("doc-md-put-back", (item): item is string => typeof item === "string");

const get = (vaultPath: string): ReadonlySet<string> => new Set(list.get(vaultPath).map(looseKey));

export const putBack = {
  get,
  /** Vault-relative, `/`-separated, as sync names them. */
  add(vaultPath: string, paths: string[]): void {
    if (paths.length > 0) list.set(vaultPath, [...new Set([...get(vaultPath), ...paths.map(looseKey)])]);
  },
  /** Takes paths or `looseKey`s. */
  remove(vaultPath: string, paths: Iterable<string>): void {
    const gone = new Set([...paths].map(looseKey));
    if (gone.size > 0) list.set(vaultPath, [...get(vaultPath)].filter((path) => !gone.has(path)));
  },
};
