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

/** The last name in a path. */
const nameIn = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export interface MissingCount extends MissingQuestion {
  /** How many of the files that the last sync `had` are not here, under any name. */
  lost: number;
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
 * (Unless the last sync had both spellings, as a phone can: then it is.)
 * What the repository does not have any more was deleted elsewhere. It is
 * `lost`, but there is nothing to decide about it, so it is not in `missing`.
 * What was deleted in doc-md itself (`whereNow`) has been asked about already.
 * `asked`: the question is open.
 */
export function countMissing(
  base: Manifest,
  seen: Iterable<RelPath>,
  here: Manifest,
  repo: Manifest,
  whereNow: (path: RelPath, text: Sha) => string | null,
  asked: boolean,
): MissingCount {
  const names = [...base.keys()].map(looseKey);
  const twins = names.length === new Set(names).size ? [] : names.filter((name, i) => names.indexOf(name) !== i);
  const keyOf = (path: RelPath) => (twins.includes(looseKey(path)) ? path : looseKey(path));
  const there = new Set([...seen].map(keyOf));
  const texts = new Map([...here].map(([path, sha]) => [keyOf(path), sha]));
  const inRepo = new Map([...repo].map(([path, sha]) => [keyOf(path), sha]));
  const before = new Map([...base].map(([path, sha]) => [keyOf(path), sha]));
  const question: MissingQuestion = { missing: [], of: 0, stay: 0, had: 0, intact: 0, onlyHere: [], changed: [] };
  const count: MissingCount = { ...question, lost: 0, explained: new Set() };

  /** The new names of files that were moved or renamed in doc-md. Each accounts for one that is not here. */
  const moved = new Set<string>();
  /** The new names of files that the repository has under the old one: nothing new comes to it with these, unless it has another file of that name. */
  const known = new Set<string>();
  const isMoved = (path: RelPath, to: string) => {
    count.explained.add(path);
    moved.add(to);
    if (inRepo.has(keyOf(path))) known.add(to);
  };
  const gone: { path: RelPath; sha: Sha; isInRepo: boolean; to?: string }[] = [];
  /** Moved by doc-md itself, and what has the new name has another text. */
  const doubtful: ((typeof gone)[number] & { now: string })[] = [];
  for (const [path, sha] of base) {
    const key = keyOf(path);
    const to = whereNow(path, sha);
    const now = there.has(key) || to === looseKey(path) ? key : to;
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
    const isIntact = texts.get(now) === sha;
    if (isIntact) count.intact++;
    if (now === key) continue;
    if (isIntact) isMoved(path, now);
    else doubtful.push({ path, sha, isInRepo, now });
  }
  // It may have been written in since, or be another folder's file of that
  // name. If no other file is missing, nobody else has been at work here (but
  // once asked, the folder has to show that it is the right one). Otherwise it
  // is missing as well: then its old text does not get lost
  if (gone.length > 0 || (asked && count.intact === 0)) gone.push(...doubtful);
  else for (const { path, now } of doubtful) isMoved(path, now);

  // In another program: known by its text, which has arrived under a new name.
  // Of thirty equal notes that were moved, one may be missing all the same
  const arrived = new Map<Sha, string[]>();
  for (const [key, sha] of texts) {
    if (before.get(key) === sha || moved.has(key)) continue;
    if (!arrived.has(sha)) arrived.set(sha, []);
    arrived.get(sha)?.push(key);
  }
  gone.sort((a, b) => Number(b.isInRepo) - Number(a.isInRepo));
  // Which one matters, for its name: so first those that still have theirs, in another folder
  for (const hasItsName of [true, false]) {
    for (const file of gone) {
      const same = file.to === undefined ? (arrived.get(file.sha) ?? []) : [];
      const i = hasItsName ? same.findIndex((key) => nameIn(key) === looseKey(nameIn(file.path))) : same.length - 1;
      if (i >= 0) [file.to] = same.splice(i, 1);
    }
  }
  for (const { path, sha, isInRepo, to } of gone) {
    if (to === undefined) {
      count.lost++;
      if (!isInRepo) continue;
      count.missing.push(path);
      if (inRepo.get(keyOf(path)) !== sha) count.stay++;
    } else if (sha !== EMPTY) {
      count.intact++;
      count.explained.add(path);
      if (isInRepo) known.add(to);
    }
  }

  for (const [path, sha] of here) {
    const key = keyOf(path);
    if (before.get(key) === sha || repo.get(path) === sha) continue;
    if (inRepo.has(key)) count.changed.push(path);
    else if (!known.has(key)) count.onlyHere.push(path);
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
 *
 * Once `asked`, it has to show that it is the right one: every file is there,
 * and not in name only. A third folder can have files of all those names.
 */
function isAnotherFolder(count: MissingCount, asked: boolean): boolean {
  const { had, lost, intact } = count;
  if (sent(count).length === 0) return false;
  if (asked) return lost > 0 || (had > 0 && intact === 0);
  return intact === 0 && tooMany(lost, had, 0);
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
