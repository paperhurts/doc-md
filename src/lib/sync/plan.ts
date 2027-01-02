/**
 * The pure rules of sync: which paths take part, what to do with each one
 * (the base / local / remote table from docs/MOBILE.md), and how conflict
 * copies are named. No I/O here, so every rule can be tested on its own.
 */
import { noteExt } from "../services/paths";
import { timestampName, uniqueFileName } from "../services/noteNames";
import type { Manifest, RelPath, Sha } from "./types";

/** Files larger than this are left alone on both sides. */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

/**
 * How many folders deep the vault scan reads (`MAX_DEPTH` in
 * src-tauri/src/sync/files.rs, and the file tree's own limit). A file below
 * that would be written by a pull and never seen by a scan again, which the
 * next pass would read as "deleted here": such paths take no part at all.
 */
export const MAX_FOLDER_DEPTH = 20;

/** Folder and file names the file tree never shows; sync follows the same rule. */
const SKIPPED_NAMES = new Set(["node_modules", "target"]);

/** True for paths sync never touches: dot-files, dot-folders, `node_modules`, `target`. */
export function isIgnoredPath(path: RelPath): boolean {
  return path.split("/").some((part) => part.startsWith(".") || SKIPPED_NAMES.has(part));
}

/** True for notes: the files that are merged line by line and pushed as text. */
export function isNotePath(path: RelPath): boolean {
  return noteExt(path) !== "";
}

const CONTROL_OR_BACKSLASH = /[\u0000-\u001f\u007f\\]/;
const WINDOWS_ILLEGAL = /[<>:"|?*]/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Why this device cannot hold a file at `path`, or null when it can. A path
 * with a problem is left out of the pass entirely: never written, and never
 * deleted from the repo.
 */
export function pathProblem(path: RelPath, windowsPaths: boolean): string | null {
  if (!path || path.startsWith("/")) return "not a path inside the vault";
  const parts = path.split("/");
  if (parts.length > MAX_FOLDER_DEPTH + 1) return `nested more than ${MAX_FOLDER_DEPTH} folders deep`;
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") return "not a path inside the vault";
    if (CONTROL_OR_BACKSLASH.test(part)) return "the name has a backslash or a control character";
    if (!windowsPaths) continue;
    if (WINDOWS_ILLEGAL.test(part)) return "the name has a character Windows does not allow";
    if (WINDOWS_RESERVED.test(part)) return "the name is reserved on Windows";
    if (/[. ]$/.test(part)) return "the name ends in a dot or a space";
  }
  return null;
}

/**
 * On a file system where `Note.md` and `note.md` are one file, two names that
 * differ only by case (or by Unicode composition) cannot both exist. That
 * goes for folders too: `Inbox/b.md` cannot be written beside `inbox/a.md`,
 * it would land *in* `inbox`, under a path the repository does not have.
 *
 * Returns the paths to leave out. For each file or folder name spelled more
 * than one way, the spelling this device has is kept (or, when it has none
 * of them, the first), and every path that uses another spelling is left out.
 */
export function caseClashes(paths: Iterable<RelPath>, isLocal: (path: RelPath) => boolean): RelPath[] {
  const all = [...paths];
  // Every file and folder prefix, grouped by the name the file system sees
  const spellings = new Map<string, Map<string, boolean>>();
  const prefixes = (path: RelPath): string[] => {
    const parts = path.split("/");
    return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
  };
  for (const path of all) {
    const local = isLocal(path);
    for (const prefix of prefixes(path)) {
      const key = looseKey(prefix);
      const group = spellings.get(key) ?? new Map<string, boolean>();
      group.set(prefix, (group.get(prefix) ?? false) || local);
      spellings.set(key, group);
    }
  }

  const rejected = new Set<string>();
  for (const group of spellings.values()) {
    if (group.size < 2) continue;
    const sorted = [...group.keys()].sort();
    const here = sorted.filter((spelling) => group.get(spelling));
    const keep = new Set(here.length ? here : [sorted[0]]);
    for (const spelling of sorted) if (!keep.has(spelling)) rejected.add(spelling);
  }
  if (rejected.size === 0) return [];
  return all.filter((path) => prefixes(path).some((prefix) => rejected.has(prefix)));
}

// --------------------------------------------------------------- one spelling

/** The same for two names that may be one on some disk. */
export const looseKey = (path: RelPath): string => path.normalize("NFC").toLowerCase();

/** `a/b/c.md`: `a`, `a/b`, `a/b/c.md`. */
export function* upTo(path: RelPath): Generator<RelPath> {
  for (let end = path.indexOf("/"); end !== -1; end = path.indexOf("/", end + 1)) yield path.slice(0, end);
  yield path;
}

/**
 * The folders on the way to `path` and its own name, each with a key for its
 * place: `Inbox/a.md` is `Inbox/` at `inbox/`, and `a.md` at `inbox/a.md`.
 * A path that ends in "/" is that of a folder.
 */
function namesOn(path: RelPath): { key: string; name: string }[] {
  let key = "";
  return (path.match(/[^/]*\/|[^/]+$/g) ?? []).map((name) => ({ name, key: (key += looseKey(name)) }));
}

/** For every place in `paths`, how the name there is spelled. */
function spellings(paths: Iterable<RelPath>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const path of paths) {
    for (const { key, name } of namesOn(path)) out.set(key, (out.get(key) ?? new Set()).add(name));
  }
  return out;
}

/**
 * How to spell every path, here and in the repository, so that a rename which
 * changes nothing but capitals is one, and not a note deleted and another one
 * made (#184, #230). A computer whose disk does not tell capitals apart cannot
 * hold both. The other devices follow the same rule, or a note written here in
 * `inbox`, which is `Inbox` by now, would be the first of a second folder.
 *
 * If the two sides spell a name differently that the last sync knew, one of
 * them has renamed it: this device, if the repository still has the old name.
 * Otherwise another one, and what the repository says goes. A name that the
 * last sync did not know, or that one side has in two spellings, is left as it
 * is: these are two notes, and a matter for `caseClashes`.
 *
 * `folders` are those here with something in them that sync leaves out, which
 * may be all there is. Without a note in it that is sent, such a folder cannot
 * be a second one: where capitals do not count, it takes the repository's name,
 * or the notes from there would find no way into it (#253).
 */
export function oneSpelling(
  base: Iterable<RelPath>,
  local: Iterable<RelPath>,
  remote: Iterable<RelPath>,
  caseInsensitive: boolean,
  folders: RelPath[] = [],
): (path: RelPath) => RelPath {
  const [before, withNotes, here, there] = [base, local, [...local, ...folders], remote].map(spellings);
  const only = (names: Set<string> | undefined) => (names?.size === 1 ? [...names][0] : undefined);
  const spell = ({ key, name }: { key: string; name: string }): string => {
    const [old, mine, theirs] = [before.get(key), only(here.get(key)), only(there.get(key))];
    if (mine === undefined || theirs === undefined) return name;
    if (!old) return caseInsensitive && !withNotes.has(key) ? theirs : name;
    // There were two, and one of them is gone
    if (old.size > 1 && !caseInsensitive) return name;
    return old.has(theirs) && !old.has(mine) ? mine : theirs;
  };
  return (path) => namesOn(path).map(spell).join("");
}

/**
 * The record of the last sync (`base`), in the new spelling. `local` are the
 * files here, as they were spelled before.
 *
 * Where capitals do not count, a disk that holds one of two spellings has never
 * held the other. If the record has it all the same (doc-md once took such
 * renames for new notes), it is dropped: "not here" would be read as "deleted
 * here".
 */
export function respellBase(
  base: Record<RelPath, Sha>,
  spell: (path: RelPath) => RelPath,
  local: Iterable<RelPath>,
  caseInsensitive: boolean,
): Record<RelPath, Sha> {
  if (!caseInsensitive) return Object.fromEntries(Object.entries(base).map(([path, sha]) => [spell(path), sha]));
  const paths = new Set(local);
  const here = new Map([...paths].map((path) => [looseKey(path), spell(path)]));
  const spelled = new Map<string, number>();
  for (const path of Object.keys(base)) spelled.set(looseKey(path), (spelled.get(looseKey(path)) ?? 0) + 1);

  const out: Record<RelPath, Sha> = {};
  for (const [path, sha] of Object.entries(base)) {
    const now = here.get(looseKey(path));
    const to = spell(path);
    if (paths.has(path)) out[to] = sha;
    else if (now === undefined ? spelled.get(looseKey(path)) === 1 : now === to) out[to] ??= sha;
  }
  return out;
}

// ------------------------------------------------------------------ the table

export type Action =
  /** Changed or new here: send it. */
  | { kind: "push"; path: RelPath; sha: Sha }
  /** Deleted here: delete it in the repo. */
  | { kind: "pushDelete"; path: RelPath }
  /** Changed or new in the repo: write it here. `localSha` is what is here now (null = nothing). */
  | { kind: "pull"; path: RelPath; sha: Sha; localSha: Sha | null }
  /** Deleted in the repo: delete it here. */
  | { kind: "pullDelete"; path: RelPath; localSha: Sha }
  /** Changed on both sides, differently: merge, or keep both. `base` is null when there was none. */
  | { kind: "merge"; path: RelPath; base: Sha | null; local: Sha; remote: Sha }
  /** Both sides already agree but the base does not know: nothing to transfer. */
  | { kind: "settle"; path: RelPath; sha: Sha | null };

/**
 * Decide what to do with every path, given what both sides had at the last
 * sync (`base`) and what each has now. Paths where nothing changed produce
 * no action. An edit always beats a delete: the edited file comes back. So
 * does a file the user put back after deleting it (`putBack`, `looseKey`s): the delete
 * that is missing it in the repo may well be our own, from a pass that was
 * cut off before it could update the base.
 */
export function plan(
  base: Manifest,
  local: Manifest,
  remote: Manifest,
  putBack: ReadonlySet<string> = new Set(),
): Action[] {
  const paths = new Set<RelPath>([...base.keys(), ...local.keys(), ...remote.keys()]);
  const actions: Action[] = [];

  for (const path of [...paths].sort()) {
    const b = base.get(path);
    const l = local.get(path);
    const r = remote.get(path);

    if (l === r) {
      // Same on both sides (or gone from both)
      if (b !== l) actions.push({ kind: "settle", path, sha: l ?? null });
    } else if (l === b) {
      // Only the repo changed
      if (r !== undefined) actions.push({ kind: "pull", path, sha: r, localSha: l ?? null });
      else if (putBack.has(looseKey(path))) actions.push({ kind: "push", path, sha: l as Sha });
      else actions.push({ kind: "pullDelete", path, localSha: l as Sha });
    } else if (r === b) {
      // Only this device changed
      if (l !== undefined) actions.push({ kind: "push", path, sha: l });
      else actions.push({ kind: "pushDelete", path });
    } else if (l === undefined) {
      // Deleted here, edited there: the edit wins
      actions.push({ kind: "pull", path, sha: r as Sha, localSha: null });
    } else if (r === undefined) {
      // Edited here, deleted there: the edit wins
      actions.push({ kind: "push", path, sha: l });
    } else {
      actions.push({ kind: "merge", path, base: b ?? null, local: l, remote: r });
    }
  }
  return actions;
}

// ------------------------------------------------------------ conflict copies

/** Device names end up in file names: keep them short and legal everywhere. */
function cleanDevice(device: string | null): string {
  const cleaned = (device ?? "")
    .replace(/[\\/:*?"<>|[\]#^()\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
    .trim();
  return cleaned || "another device";
}

function splitName(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? { stem: name.slice(0, dot), ext: name.slice(dot) } : { stem: name, ext: "" };
}

function splitPath(path: RelPath): { dir: string; name: string } {
  const slash = path.lastIndexOf("/");
  return slash === -1
    ? { dir: "", name: path }
    : { dir: path.slice(0, slash), name: path.slice(slash + 1) };
}

/**
 * No file system in use takes a longer name than 255 bytes. A copy's name stays
 * this far below, which leaves room for its number.
 */
const MAX_COPY_NAME = 250;

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;

/**
 * Where to save the other device's version of `path`:
 * `Groceries (conflict from Mac 2026-12-11 2256).md`, next to the note,
 * numbered if that name is taken. `taken` lists every path already in use on
 * either side. Of a very long name, the end is left out (#203).
 */
export function conflictCopyPath(
  path: RelPath,
  device: string | null,
  when: Date,
  taken: Iterable<RelPath>,
): RelPath {
  const { dir, name } = splitPath(path);
  const { stem, ext } = splitName(name);
  const siblings: string[] = [];
  for (const other of taken) {
    const split = splitPath(other);
    if (split.dir === dir) siblings.push(split.name);
  }
  const mark = ` (conflict from ${cleanDevice(device)} ${timestampName(when)})`;
  const start = [...stem];
  while (bytes(start.join("") + mark + ext) > MAX_COPY_NAME && start.length > 1) start.pop();
  const copyName = uniqueFileName(start.join("") + mark, ext, siblings);
  return dir ? `${dir}/${copyName}` : copyName;
}

const CONFLICT_NAME = /^(.+) \(conflict from [^()/]+\)(?: \d+)?(\.[^./]+)?$/;

/** The note a conflict copy belongs to (`inbox/Groceries.md`), or null for any other path. */
export function conflictSource(path: RelPath): RelPath | null {
  const { dir, name } = splitPath(path);
  const m = CONFLICT_NAME.exec(name);
  if (!m) return null;
  const source = `${m[1]}${m[2] ?? ""}`;
  return dir ? `${dir}/${source}` : source;
}

/** True if `copy` is a conflict copy of `path`, also when `path` was too long to be in its name whole. */
export function isCopyOf(copy: RelPath, path: RelPath): boolean {
  const source = conflictSource(copy);
  if (source === null || source === path) return source === path;
  const [cut, whole] = [source, path].map((p) => ({ ...splitPath(p), ...splitName(splitPath(p).name) }));
  // A character takes four bytes at most: a name this long, or longer, was cut
  const wasCut = bytes(splitPath(copy).name) > MAX_COPY_NAME - 4;
  return wasCut && cut.dir === whole.dir && cut.ext === whole.ext && whole.stem.startsWith(cut.stem);
}

/** True for a file that sync wrote to hold the other side of a conflict. */
export function isConflictCopy(path: RelPath): boolean {
  return conflictSource(path) !== null;
}
