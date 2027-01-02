/**
 * Where doc-md notes down what it does to the files itself: what the user
 * deletes, puts back, renames and moves in the app (#188). Sync reads it when
 * files are missing; why, and what it makes of it, is in `sync/ownChanges.ts`.
 *
 * An entry goes when a pass that began after it has ended well, when the vault
 * is connected, and when it is found not to sync.
 */
import type { OwnChange } from "../sync/ownChanges";
import { looseKey } from "../sync/plan";
import { vaultList } from "./vaultList";

type Noted = OwnChange & { id: number };

const isNoted = (item: unknown): item is Noted => {
  const { id, kind, paths } = (item ?? {}) as Partial<Noted>;
  if (typeof id !== "number" || !Array.isArray(paths)) return false;
  if (kind === "moved") return paths.every((pair) => Array.isArray(pair) && pair.length === 2);
  return (kind === "deleted" || kind === "putBack") && paths.every((path) => typeof path === "string");
};

const list = vaultList("doc-md-own-changes", isNoted);

let lastId = 0;
/** Deletes that are not over yet. After a restart there are none: the app finishes them before anything else. */
const underWay = new Set<number>();

function add(vaultPath: string, change: OwnChange): number | null {
  if (change.paths.length === 0) return null;
  lastId = Math.max(lastId + 1, Date.now()); // not one that a run of the app before this one has given
  list.set(vaultPath, [...list.get(vaultPath), { id: lastId, ...change }]);
  return lastId;
}

/** All paths are vault-relative and `/`-separated, as sync names them. */
export const ownChanges = {
  get: (vaultPath: string): readonly OwnChange[] => list.get(vaultPath),

  /**
   * Before files and folders are deleted: if the app ends in the middle, the
   * rest is deleted at the next start. To be called with what is really gone.
   */
  deleting(vaultPath: string, paths: string[]): (gone: string[]) => void {
    const id = add(vaultPath, { kind: "deleted", paths: paths.map(looseKey) });
    if (id === null) return () => {};
    underWay.add(id);
    return (gone) => {
      underWay.delete(id);
      const names = gone.map(looseKey);
      const after = list.get(vaultPath).flatMap((entry): Noted[] => {
        if (entry.id !== id) return [entry];
        return names.length > 0 ? [{ id, kind: "deleted", paths: names }] : [];
      });
      list.set(vaultPath, after);
    };
  },

  putBack(vaultPath: string, files: string[]): void {
    add(vaultPath, { kind: "putBack", paths: files.map(looseKey) });
  },

  moved(vaultPath: string, from: string, to: string): void {
    add(vaultPath, { kind: "moved", paths: [[looseKey(from), looseKey(to)]] });
  },

  /** The entries that a pass which starts now deals with. Not a delete that is still under way: it may see the files. */
  upToNow: (vaultPath: string): number[] =>
    list.get(vaultPath).flatMap(({ id }) => (underWay.has(id) ? [] : [id])),

  forget(vaultPath: string, ids: number[]): void {
    if (ids.length === 0) return;
    const gone = new Set(ids);
    list.set(vaultPath, list.get(vaultPath).filter(({ id }) => !gone.has(id)));
  },
};
