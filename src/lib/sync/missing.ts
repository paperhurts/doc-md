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
  /** How many files the last sync had, also those that the repository has no longer; without what was deleted in doc-md. */
  had: number;
  /** How many of them are not here, under any name. */
  lost: number;
  /** How many of them are here with the text they had, if under another name. */
  intact: number;
  /** The ones whose name is not here for a known reason: deleted in doc-md itself, moved, or renamed. */
  explained: Set<RelPath>;
}

/**
 * Count the synced files that are not here. `base` are those of the last sync
 * that this pass can do something about (not in iCloud only, not in a linked
 * folder, no name that this device cannot hold), `seen` every file that is
 * here, `here` the ones that sync handles.
 *
 * Names are compared loosely: a folder that got other capitals is not missing.
 * What the repository does not have any more was deleted elsewhere. It is
 * `lost`, but there is nothing to decide about it, so it is not in `missing`.
 * What was deleted in doc-md itself (`whereNow`) has been asked about already.
 */
export function countMissing(
  base: Manifest,
  seen: Iterable<RelPath>,
  here: Manifest,
  repo: Manifest,
  whereNow: (path: RelPath) => string | null,
): MissingCount {
  const there = new Set([...seen].map(looseKey));
  const texts = new Map([...here].map(([path, sha]) => [looseKey(path), sha]));
  const inRepo = new Set([...repo.keys()].map(looseKey));
  const before = new Map([...base].map(([path, sha]) => [looseKey(path), sha]));
  const question: MissingQuestion = { missing: [], of: 0, onlyHere: [], changed: [] };
  const count: MissingCount = { ...question, had: 0, lost: 0, intact: 0, explained: new Set() };

  /** The new names of files that were moved or renamed. Each accounts for one that is not here. */
  const taken = new Set<string>();
  const gone: { path: RelPath; sha: Sha; isInRepo: boolean }[] = [];
  for (const [path, sha] of base) {
    const key = looseKey(path);
    const now = there.has(key) ? key : whereNow(path);
    if (now === null) {
      count.explained.add(path);
      continue;
    }
    const isInRepo = inRepo.has(key);
    count.had++;
    if (isInRepo) count.of++;
    if (!there.has(now)) {
      gone.push({ path, sha, isInRepo });
      continue;
    }
    if (now !== key) {
      // By doc-md itself: it is the same file, whatever was written into it since
      count.explained.add(path);
      taken.add(now);
    }
    if (texts.get(now) === sha) count.intact++;
  }

  // In another program: known by its text, which has arrived under a new name.
  // Of thirty equal notes that were moved, one may be missing all the same
  const arrived = new Map<Sha, string[]>();
  for (const [key, sha] of texts) {
    if (before.get(key) === sha || taken.has(key)) continue;
    if (!arrived.has(sha)) arrived.set(sha, []);
    arrived.get(sha)?.push(key);
  }
  gone.sort((a, b) => Number(b.isInRepo) - Number(a.isInRepo));
  for (const { path, sha, isInRepo } of gone) {
    const to = arrived.get(sha)?.pop();
    if (to === undefined) {
      count.lost++;
      if (isInRepo) count.missing.push(path);
      continue;
    }
    taken.add(to);
    if (sha === EMPTY) continue;
    count.intact++;
    count.explained.add(path);
  }

  for (const [path, sha] of here) {
    const key = looseKey(path);
    if (taken.has(key) || before.get(key) === sha || repo.get(path) === sha) continue;
    (inRepo.has(key) ? count.changed : count.onlyHere).push(path);
  }
  return count;
}

/**
 * Are so many missing that it may not have been meant? In a small vault the
 * sign is that nothing is as it was: a file that only has the name of a synced
 * one (`README.md`) may be anybody's. In a large one it is not: a program that
 * tidies notes may have written every one of them anew.
 */
const tooMany = (missing: number, of: number, intact: number): boolean =>
  (missing >= 2 && intact === 0 && of < 2 * A_FEW) || (missing >= A_FEW && missing * 2 >= of) || missing > MANY;

/** What either answer sends from here. */
const sent = ({ onlyHere, changed }: MissingQuestion): string[] => [...onlyHere, ...changed].map(looseKey);

/**
 * Is this another folder, as far as anyone can tell? Nothing in it is as it
 * was, most of what there was is gone, and something else is here, which would
 * go to the repository. That is so also when nothing is `missing`, because
 * another device has renamed or deleted those files in the meantime.
 */
function isAnotherFolder(count: MissingCount, asked: boolean): boolean {
  if (count.intact > 0 || sent(count).length === 0) return false;
  return asked ? count.lost > 0 : tooMany(count.lost, count.had, 0);
}

/**
 * Does the user have to be asked before this pass goes on?
 *
 * Once `asked`, any missing file is a reason, however few are left: the right
 * folder may be coming back bit by bit. An `answer` is about what it was shown
 * with. So "delete" covers those files, and the rest is measured by itself. And
 * both answers send what is new or different here: if that has become a good
 * many others, it is another folder than the one they were about. (Not so a
 * note or two that were written while the question was open.)
 */
export function mustAsk(count: MissingCount, asked: boolean, answer?: MissingAnswer): boolean {
  const { missing, of, intact } = count;
  const isAnother = isAnotherFolder(count, asked);
  if (missing.length === 0 && !isAnother) return false;
  if (!answer) return asked || isAnother || tooMany(missing.length, of, intact);
  const shown = new Set(sent(answer.question));
  if (sent(count).filter((key) => !shown.has(key)).length >= A_FEW) return true;
  if (answer.kind === "restore") return false;
  const agreed = agreedTo(answer);
  const rest = missing.filter((path) => !agreed(path)).length;
  return tooMany(rest, of - (missing.length - rest), intact);
}

/** Answers whether the user has said that `path` is to be deleted everywhere. */
export function agreedTo(answer: MissingAnswer | undefined): (path: RelPath) => boolean {
  const paths = new Set(answer?.kind === "delete" ? answer.question.missing.map(looseKey) : []);
  return (path) => paths.has(looseKey(path));
}
