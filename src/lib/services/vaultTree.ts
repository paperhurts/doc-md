/**
 * Read-only walks over the vault file tree (`VaultEntry[]` from `list_files`).
 */
import type { VaultEntry } from "../types";
import { legalPath } from "./noteNames";
import { noteExt, pathKey, toAbsolute } from "./paths";

/** The picture in front of a name, in the file list and in Recently deleted. */
export function entryIcon(name: string, isFolder: boolean, open = false): string {
  if (isFolder) return open ? "📂" : "📁";
  if (noteExt(name)) return "📝";
  return isPicture(name) ? "🖼️" : "📄";
}

/** True for the name or path of a picture. */
export function isPicture(name: string): boolean {
  return /\.(png|jpe?g|gif|svg|webp|heic|bmp|avif)$/i.test(name);
}

/** The tree entry for a path, or null. Tolerates a UNC prefix or mixed separators on either side. */
export function findEntry(tree: VaultEntry[], path: string): VaultEntry | null {
  const key = pathKey(path);
  const walk = (entries: VaultEntry[]): VaultEntry | null => {
    for (const entry of entries) {
      if (pathKey(entry.path) === key) return entry;
      if (entry.is_dir && entry.children) {
        const hit = walk(entry.children);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(tree);
}

/**
 * Names of the files and folders directly inside `dir` (the vault root or a
 * folder in the tree). Empty when the folder is not in the tree yet.
 */
export function childNames(tree: VaultEntry[], vaultPath: string, dir: string): string[] {
  const children =
    pathKey(dir) === pathKey(vaultPath) ? tree : (findEntry(tree, dir)?.children ?? []);
  return children.map((e) => e.name);
}

/** True when two names are one name to a disk that ignores capitals and how accents are written. */
function sameOnDisk(a: string, b: string): boolean {
  return a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();
}

/**
 * A vault-relative, `/`-separated folder path, spelled the way the folders
 * that already exist are spelled on disk. Where capitals do not tell names
 * apart (macOS, Windows), `keep/x.md` would land inside an existing `Keep`,
 * and the backend refuses a path that is spelled differently from the disk;
 * links written into notes must use the real spelling too, or they break on
 * a device that does tell capitals apart. The part of the path that does not
 * exist yet gets the names that a new folder may have: in one called
 * `target` or `.journal`, no list would show a note (#233). A "." is no
 * folder: with it, the note would have a second path (#206).
 */
export function folderAsOnDisk(tree: VaultEntry[], relDir: string): string {
  let level: VaultEntry[] | null = tree;
  return relDir
    .split("/")
    .filter((part) => part && part !== ".")
    .flatMap((part) => {
      const folders: VaultEntry[] = level?.filter((e) => e.is_dir) ?? [];
      const onDisk = (name: string) =>
        folders.find((e) => e.name === name) ?? folders.find((e) => sameOnDisk(e.name, name));
      const [legal] = legalPath(part);
      const hit = onDisk(part) ?? (legal && onDisk(legal));
      if (!hit && !legal) return [];
      level = hit ? (hit.children ?? []) : null;
      return hit ? hit.name : legal;
    })
    .join("/");
}

/**
 * The folder that notes really go to, if it is not the one `typed` in
 * Settings: doc-md uses none that it would hide, or that a disk cannot hold
 * (#233). Otherwise null. Capitals are no difference worth telling (#264).
 */
export function usedInstead(tree: VaultEntry[], typed: string): string | null {
  const asked = typed.trim().split(/[/\\]/).filter((part) => part && part !== ".").join("/");
  const used = folderAsOnDisk(tree, asked);
  return sameOnDisk(used, asked) ? null : used;
}

/**
 * A folder that somebody typed (a setting, or in front of a note's name), as
 * an absolute path spelled the way the disk spells it. Any other spelling
 * opens the same file as a second note, which neither sync nor a change by
 * another program finds (#206).
 */
export function dirAsOnDisk(tree: VaultEntry[], vaultPath: string, typed: string): string {
  const relDir = folderAsOnDisk(tree, typed.replace(/\\/g, "/"));
  return relDir ? toAbsolute(vaultPath, relDir) : vaultPath;
}

/** A markdown file in the vault tree. */
export interface NoteFile {
  path: string;
  name: string;
  /** Last-modified time in ms since the epoch; 0 when unknown. */
  modified: number;
}

/** Every markdown note in a vault tree, depth-first. */
export function collectNotes(tree: VaultEntry[]): NoteFile[] {
  const out: NoteFile[] = [];
  const walk = (entries: VaultEntry[]) => {
    for (const entry of entries) {
      if (entry.is_dir) walk(entry.children ?? []);
      else if (noteExt(entry.name)) {
        out.push({ path: entry.path, name: entry.name, modified: entry.modified ?? 0 });
      }
    }
  };
  walk(tree);
  return out;
}

/** Every file in a vault tree (notes and everything else), depth-first, as absolute paths. */
export function collectFiles(tree: VaultEntry[]): string[] {
  const out: string[] = [];
  const walk = (entries: VaultEntry[]) => {
    for (const entry of entries) {
      if (entry.is_dir) walk(entry.children ?? []);
      else out.push(entry.path);
    }
  };
  walk(tree);
  return out;
}

/** A folder in the vault tree, flattened for a list. */
export interface FolderInfo {
  path: string;
  name: string;
  /** 0 for folders directly in the vault. */
  depth: number;
  /** Markdown notes in this folder and the folders below it. */
  notes: number;
}

/** Every folder that holds at least one note (at any depth), in tree order. */
export function collectFolders(tree: VaultEntry[]): FolderInfo[] {
  const out: FolderInfo[] = [];
  const walk = (entries: VaultEntry[], depth: number) => {
    for (const entry of entries) {
      if (!entry.is_dir) continue;
      const notes = collectNotes(entry.children ?? []).length;
      if (notes === 0) continue;
      out.push({ path: entry.path, name: entry.name, depth, notes });
      walk(entry.children ?? [], depth + 1);
    }
  };
  walk(tree, 0);
  return out;
}

/**
 * The attachment folder from Settings as a vault-relative, `/`-separated
 * path, spelled the way the disk spells it (`folderAsOnDisk`). Settings holds
 * what someone typed: either slash, perhaps none at all ("attachments" then).
 *
 * Use this for every file saved there. On the phone capitals count, so a
 * picture saved to `attachments/` in a vault that has `Attachments/` would
 * start a second folder, and the two are one folder on a Mac or a PC.
 */
export function attachmentDirAsOnDisk(tree: VaultEntry[], setting: string): string {
  const parts = setting.split(/[/\\]/).map((part) => part.trim());
  return folderAsOnDisk(tree, parts.join("/")) || folderAsOnDisk(tree, "attachments");
}
