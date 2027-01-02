/**
 * What doc-md itself has done to the files since the last sync pass that ended
 * well (#188), in the order in which it was done.
 *
 * Why sync has to know: when many files are missing it stops and asks whether
 * they were deleted, because another folder at the vault's path looks the
 * same. What was deleted, renamed or moved in the app needs no such question.
 *
 * The order matters. A folder that was deleted, and whose name another one got
 * afterwards, says nothing about that other one; and a note that was deleted,
 * put back and deleted again is deleted.
 */
import { looseKey, upTo } from "./plan";
import type { RelPath } from "./types";

/** Each name is a `looseKey`. */
export type OwnChange =
  /**
   * File by file, also when a folder was deleted: those that were in it then.
   * The name of the folder would say the same of files that another program
   * had taken out of it before, and nobody has agreed to lose those.
   */
  | { kind: "deleted"; paths: string[] }
  | { kind: "putBack"; paths: string[] }
  /** The name of a folder stands for everything in it: whether a file is there is looked up. */
  | { kind: "moved"; paths: [from: string, to: string][] };

/**
 * Answers where a file of the last sync went, as far as doc-md itself did
 * anything to it: the `looseKey` of its name by now, or null if it was deleted.
 * Whether it is still there is another matter: somebody else may have deleted
 * it, or the whole folder.
 */
export function whereNow(changes: readonly OwnChange[]): (path: RelPath) => string | null {
  const steps = changes.map((change) => ({
    moves: new Map(change.kind === "moved" ? change.paths : []),
    deleted: new Set(change.kind === "deleted" ? change.paths : []),
    putBack: new Set(change.kind === "putBack" ? change.paths : []),
  }));
  return (path) => {
    let at = looseKey(path);
    let isDeleted = false;
    for (const { moves, deleted, putBack } of steps) {
      if (deleted.has(at)) isDeleted = true;
      if (putBack.has(at)) isDeleted = false;
      if (isDeleted || moves.size === 0) continue;
      // The longest first: a note that was moved out of a folder before that was
      const part = [...upTo(at)].reverse().find((name) => moves.has(name));
      if (part !== undefined) at = moves.get(part) + at.slice(part.length);
    }
    return isDeleted ? null : at;
  };
}
