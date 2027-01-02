/**
 * What doc-md itself has done to the files since the last sync pass that ended
 * well (#188), in the order in which it was done.
 *
 * Why sync has to know: when many files are missing it stops and asks whether
 * they were deleted, because another folder at the vault's path looks the
 * same. What was deleted, renamed or moved in the app needs no such question.
 *
 * File by file, and each with the text it had. A name alone says nothing: the
 * `README.md` that the user deletes may be that of another folder, which is at
 * the vault's path by now, or one that was written after the synced one had
 * gone. Nobody has agreed to lose the synced one then. So an entry only counts
 * for a file that had the text which the last sync knows.
 */
import { looseKey } from "./plan";
import type { RelPath, Sha } from "./types";

/** `name` and `to` are `looseKey`s, `text` is a git blob SHA. */
export type OwnChange =
  /** `id`: what it is called in Recently deleted, if it is there. */
  | { kind: "deleted"; files: [name: string, text: Sha, id: string | null][] }
  | { kind: "moved"; files: [name: string, text: Sha, to: string][] };

/**
 * Answers where a file of the last sync went, as far as doc-md itself did
 * anything to it: the `looseKey` of its name by now, or null if it was deleted.
 * Whether it is still there is another matter: somebody else may have deleted
 * it, or the whole folder.
 */
export function whereNow(changes: readonly OwnChange[]): (path: RelPath, text: Sha) => string | null {
  const steps = changes.map(
    ({ kind, files }) => new Map(files.map(([name, text, to]) => [name, { text, to: kind === "moved" ? to : null }])),
  );
  return (path, text) => {
    let at = looseKey(path);
    for (const step of steps) {
      const change = step.get(at);
      if (change?.text !== text) continue;
      if (change.to === null) return null;
      at = change.to;
    }
    return at;
  };
}
