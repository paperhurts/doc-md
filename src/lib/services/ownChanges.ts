/**
 * Where doc-md notes down what it does to the files itself: what the user
 * deletes, renames and moves in the app (#188). Sync reads it when files are
 * missing; why, and what it makes of it, is in `sync/ownChanges.ts`.
 *
 * An entry goes when a pass that began after it has ended well, when the vault
 * is connected, and when it is found not to sync. What is put back from
 * Recently deleted is taken off the list: it was not deleted after all.
 *
 * What is not on the list costs a question, and what is on it wrongly may cost
 * notes. So whatever cannot be found out here is left out.
 */
import type { OwnChange } from "../sync/ownChanges";
import { looseKey, MAX_FILE_BYTES, upTo } from "../sync/plan";
import type { RelPath, Sha } from "../sync/types";
import { syncHash, syncLoadState, syncScan } from "./syncBackend";
import { vaultList } from "./vaultList";

/** `isOpen`: a delete that is not over yet, or that the app ended in the middle of. */
type Noted = OwnChange & { id: number; isOpen?: true };

const isNoted = (item: unknown): item is Noted => {
  const { id, kind, files } = (item ?? {}) as Partial<Noted>;
  if (typeof id !== "number" || !Array.isArray(files) || (kind !== "deleted" && kind !== "moved")) return false;
  return (files as unknown[]).every((file) => {
    if (!Array.isArray(file) || file.length !== 3) return false;
    const [name, text, last] = file;
    return typeof name === "string" && typeof text === "string" && (typeof last === "string" || (kind === "deleted" && last === null));
  });
};

const list = vaultList("doc-md-own-changes", isNoted);

/**
 * What the backend calls each vault, from the last time that sync asked. It
 * asks when all notes have been read, which takes a while in a large vault,
 * and the user can delete and move notes before that. Should it be out of
 * date, the backend refuses it: it answers only for the vault that is open.
 */
const vaultIds = vaultList("doc-md-vault-ids", (item): item is string => typeof item === "string");

/** If it cannot be kept, there is none: an old one may say of notes that were put back that they were deleted. */
function keep(vaultPath: string, entries: Noted[]): void {
  if (!list.set(vaultPath, entries)) list.set(vaultPath, []);
}

let lastId = 0;
/** Deletes that are not over yet. After a restart there are none: the app finishes them before anything else. */
const underWay = new Set<number>();

function add(vaultPath: string, change: OwnChange, isOpen?: true): number {
  const before = list.get(vaultPath);
  lastId = Math.max(lastId, ...before.map(({ id }) => id)) + 1; // a run of the app before this one has given some
  keep(vaultPath, [...before, { id: lastId, ...(isOpen && { isOpen }), ...change }]);
  return lastId;
}

/** A file in one of the `paths` that were asked for: `below` is the rest of its path, "" if it is that one itself. */
type Text = { path: RelPath; below: string; text: Sha };

/**
 * For each of `paths` the files that are there, the one itself or those in the
 * folder, and the text that each has at this moment. Looked up on the disk: the
 * list on the screen may still show what another program has just taken away.
 * What was not found has none, nor has a link (what it leads to stays), nor
 * what cannot be read. And nothing has any in a vault that has never synced.
 */
async function textsAt(vaultPath: string, paths: RelPath[]): Promise<Text[][]> {
  try {
    const [vaultId] = vaultIds.get(vaultPath);
    if (!vaultId || paths.length === 0 || (await syncLoadState(vaultId)) === null) return paths.map(() => []);
    const { files } = await syncScan(vaultId);
    // `Note.md` and `note.md` may both be there, and only one of them is meant
    const names = new Set(files.flatMap(({ path }) => [...upTo(path)]));
    const exact = new Map(paths.map((path, i) => [path, i]));
    const loose = new Map(paths.flatMap((path, i) => (names.has(path) ? [] : [[looseKey(path), i]])));
    const indexOf = (name: string) => exact.get(name) ?? loose.get(looseKey(name));
    const wanted = files.flatMap(({ path, size }) => {
      const root = [...upTo(path)].find((part) => indexOf(part) !== undefined);
      return root === undefined || size > MAX_FILE_BYTES ? [] : [{ path, root }];
    });
    const texts = await syncHash(
      wanted.map(({ path }) => path),
      vaultId,
    );
    const out: Text[][] = paths.map(() => []);
    for (const { path, root } of wanted) {
      const text = texts[path];
      if (text) out[indexOf(root)!].push({ path, below: path.slice(root.length), text });
    }
    return out;
  } catch (e) {
    console.warn("[sync] what was deleted or moved could not be noted down; sync may ask about it:", e);
    return paths.map(() => []);
  }
}

/** What became of a file or folder that was to be deleted: its `id` in Recently deleted, or null if it is not in there. */
export type Deleted = { stays: true } | { stays: false; id: string | null };

/** All paths are vault-relative and `/`-separated, as sync names them. */
export const ownChanges = {
  get: (vaultPath: string): readonly OwnChange[] => list.get(vaultPath),

  /** Sync has asked, and this is what the backend calls the vault. */
  vaultIs(vaultPath: string, vaultId: string): void {
    if (vaultId && vaultIds.get(vaultPath)[0] !== vaultId) vaultIds.set(vaultPath, [vaultId]);
  },

  /**
   * Before files and folders are deleted: if the app ends in the middle, the
   * rest is deleted at the next start. The answer is to be called with what
   * became of each of `paths`.
   */
  async deleting(vaultPath: string, paths: RelPath[]): Promise<(ended: Deleted[]) => void> {
    const texts = await textsAt(vaultPath, paths);
    const files = (ended: Deleted[]) =>
      texts.flatMap((inIt, i) => {
        const end = ended[i];
        return end.stays ? [] : inIt.map(({ path, text }): [string, Sha, string | null] => [looseKey(path), text, end.id]);
      });
    const all = files(paths.map(() => ({ stays: false, id: null })));
    if (all.length === 0) return () => {};
    const id = add(vaultPath, { kind: "deleted", files: all }, true);
    underWay.add(id);
    return (ended) => {
      underWay.delete(id);
      const gone = files(ended);
      const after = list.get(vaultPath).flatMap((entry): Noted[] => {
        if (entry.id !== id) return [entry];
        return gone.length > 0 ? [{ id, kind: "deleted", files: gone }] : [];
      });
      keep(vaultPath, after);
    };
  },

  /**
   * What had these `ids` in Recently deleted is in the vault again, under its
   * name or another one. So is, maybe, what the app ended in the middle of
   * deleting: nobody has noted down what its id was.
   */
  putBack(vaultPath: string, ids: string[]): void {
    const back = new Set(ids);
    const after = list.get(vaultPath).flatMap((entry): Noted[] => {
      if (entry.kind !== "deleted") return [entry];
      const files = entry.isOpen ? [] : entry.files.filter(([, , id]) => id === null || !back.has(id));
      return files.length > 0 ? [{ ...entry, files }] : [];
    });
    keep(vaultPath, after);
  },

  /** Before files and folders are renamed or moved. The answer is to be called with the ones that were. */
  async moving(vaultPath: string, paths: RelPath[]): Promise<(moves: [from: RelPath, to: RelPath][]) => void> {
    const texts = new Map((await textsAt(vaultPath, paths)).map((inIt, i) => [paths[i], inIt]));
    return (moves) => {
      const files = moves.flatMap(([from, to]) =>
        (texts.get(from) ?? []).map(({ path, below, text }): [string, Sha, string] => [
          looseKey(path),
          text,
          looseKey(to + below),
        ]),
      );
      if (files.length > 0) add(vaultPath, { kind: "moved", files });
    };
  },

  /** The entries that a pass which starts now deals with. Not a delete that is still under way: it may see the files. */
  upToNow: (vaultPath: string): number[] =>
    list.get(vaultPath).flatMap(({ id }) => (underWay.has(id) ? [] : [id])),

  /** These entries are dealt with, except what they say about the files at `left`. */
  forget(vaultPath: string, ids: number[], left: RelPath[] = []): void {
    if (ids.length === 0) return;
    const done = new Set(ids);
    const names = new Set(left.map(looseKey));
    const after = list.get(vaultPath).flatMap((entry): Noted[] => {
      if (!done.has(entry.id)) return [entry];
      if (entry.kind === "deleted") {
        const files = entry.files.filter(([name]) => names.has(name));
        return files.length > 0 ? [{ ...entry, files }] : [];
      }
      const files = entry.files.filter(([name]) => names.has(name));
      for (const [, , to] of files) names.add(to); // what was done to them there counts, too
      return files.length > 0 ? [{ ...entry, files }] : [];
    });
    keep(vaultPath, after);
  },
};
