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
      const key = prefix.normalize("NFC").toLowerCase();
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
 * no action. An edit always beats a delete: the edited file comes back.
 */
export function plan(base: Manifest, local: Manifest, remote: Manifest): Action[] {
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
