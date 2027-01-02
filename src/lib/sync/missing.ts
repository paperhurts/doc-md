/**
 * When a large part of the synced files is missing here, sync stops and asks
 * (#188). "Not here" means "deleted here" to a pass, and is then deleted
 * everywhere. But the same is found when another folder is at the vault's
 * path, when a drive is not connected, or when a cloud program has emptied
 * the folder. Nobody can tell these apart from a clean-up, except the user.
 *
 * Pure, like `plan.ts`: what is counted, and how much is too much. What a pass
 * does about it is in `engine.ts`.
 */
import { gitBlobSha } from "./gitBlob";
import { looseKey } from "./plan";
import type { Manifest, MissingAnswer, MissingQuestion, RelPath, Sha } from "./types";

/** Fewer missing files than this are no reason to ask, as long as anything else is here. */
const A_FEW = 5;
/** More than this are always one, in a vault of any size. */
const MANY = 100;
/** A file with nothing in it is in many a folder: under another name, it is no sign that this is the right one. */
const EMPTY = gitBlobSha("");

export interface MissingCount extends MissingQuestion {
  /** How many of the synced files are here with the text they had, if under another name. */
  intact: number;
}

/**
 * Count the synced files that are not here. `base` are those of the last sync
 * that can be looked at here (not in iCloud only, not in a linked folder),
 * `seen` every file that is here, `here` the ones that sync handles.
 *
 * Names are compared loosely: a folder that got other capitals is not missing.
 * What the repository does not have any more was deleted elsewhere, so it is
 * neither missing nor a part of the whole. Nor is what `meant` says was deleted
 * in doc-md itself: that has been asked about already.
 */
export function countMissing(
  base: Manifest,
  seen: Iterable<RelPath>,
  here: Manifest,
  repo: Manifest,
  meant: (path: RelPath) => boolean,
): MissingCount {
  const there = new Set([...seen].map(looseKey));
  const texts = new Map([...here].map(([path, sha]) => [looseKey(path), sha]));
  const inRepo = new Set([...repo.keys()].map(looseKey));
  const before = new Map([...base].map(([path, sha]) => [looseKey(path), sha]));

  const arrived = new Map<Sha, number>();
  for (const [key, sha] of texts) if (before.get(key) !== sha) arrived.set(sha, (arrived.get(sha) ?? 0) + 1);

  const count: MissingCount = { missing: [], of: 0, onlyHere: [], intact: 0 };
  for (const [path, sha] of base) {
    const key = looseKey(path);
    if (!inRepo.has(key)) continue;
    const isHere = there.has(key);
    if (!isHere && meant(path)) continue;
    count.of++;
    // Moved or renamed. Each new file accounts for one: of thirty equal notes that were moved, one may be missing
    const isMoved = !isHere && (arrived.get(sha) ?? 0) > 0;
    if (isMoved) arrived.set(sha, (arrived.get(sha) as number) - 1);
    if (!isHere && !isMoved) count.missing.push(path);
    else if (isMoved ? sha !== EMPTY : texts.get(key) === sha) count.intact++;
  }
  for (const [path, sha] of here) {
    if (before.get(looseKey(path)) !== sha && repo.get(path) !== sha) count.onlyHere.push(path);
  }
  return count;
}

/**
 * Are so many missing that it may not have been meant? In a small vault the
 * sign is that nothing is as it was: a file that only has the name of a synced
 * one (`README.md`) may be anybody's.
 */
const tooMany = (missing: number, { of, intact }: Pick<MissingCount, "of" | "intact">): boolean =>
  (missing >= 2 && intact === 0) || (missing >= A_FEW && missing * 2 >= of) || missing > MANY;

/**
 * Does the user have to be asked before this pass goes on?
 *
 * Once `asked`, any missing file is a reason, however few are left: the right
 * folder may be coming back bit by bit. An `answer` is about what it was shown
 * with. So "delete" covers those files, and the rest is measured by itself. And
 * both answers send what is only here: if that has become a good many others,
 * it is another folder than the one they were about. (Not so a note or two that
 * were written while the question was open.)
 */
export function mustAsk(count: MissingCount, asked: boolean, answer?: MissingAnswer): boolean {
  if (count.missing.length === 0) return false;
  if (!answer) return asked || tooMany(count.missing.length, count);
  const shown = new Set(answer.question.onlyHere.map(looseKey));
  if (count.onlyHere.filter((path) => !shown.has(looseKey(path))).length >= A_FEW) return true;
  if (answer.kind === "restore") return false;
  const agreed = agreedTo(answer);
  const rest = count.missing.filter((path) => !agreed(path)).length;
  return tooMany(rest, { of: count.of - (count.missing.length - rest), intact: count.intact });
}

/** Answers whether the user has said that `path` is to be deleted everywhere. */
export function agreedTo(answer: MissingAnswer | undefined): (path: RelPath) => boolean {
  const paths = new Set(answer?.kind === "delete" ? answer.question.missing.map(looseKey) : []);
  return (path) => paths.has(looseKey(path));
}
