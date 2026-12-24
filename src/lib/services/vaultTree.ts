/**
 * Read-only walks over the vault file tree (`VaultEntry[]` from `list_files`).
 */
import type { VaultEntry } from "../types";
import { noteExt, pathKey, stripUnc, toAbsolute } from "./paths";

/**
 * The tree with every path spelled the way the rest of the app spells it:
 * without the Windows extended-length prefix. The Rust side lists a vault
 * from its canonicalized root, so on Windows each entry arrives as
 * `\\?\C:\vault\a.md`, while open notes, saves and watcher events all say
 * `C:\vault\a.md`. Left as they came, the two spellings of one file never
 * compare equal (#144).
 */
export function plainPaths(entries: VaultEntry[]): VaultEntry[] {
  return entries.map((entry) => ({
    ...entry,
    path: stripUnc(entry.path),
    ...(entry.children && { children: plainPaths(entry.children) }),
  }));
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
 * exist yet is returned as given.
 */
export function folderAsOnDisk(tree: VaultEntry[], relDir: string): string {
  let level: VaultEntry[] | null = tree;
  return relDir
    .split("/")
    .filter(Boolean)
    .map((part) => {
      const folders: VaultEntry[] = level?.filter((e) => e.is_dir) ?? [];
      const hit = folders.find((e) => e.name === part) ?? folders.find((e) => sameOnDisk(e.name, part));
      level = hit ? (hit.children ?? []) : null;
      return hit ? hit.name : part;
    })
    .join("/");
}

/**
 * A folder that somebody typed (a setting, or in front of a note's name), as
 * an absolute path spelled the way the disk spells it. Any other spelling
 * opens the same file as a second note, which neither sync nor a change by
 * another program finds (#206).
 */
export function dirAsOnDisk(tree: VaultEntry[], vaultPath: string, typed: string): string {
  const relDir = folderAsOnDisk(tree, typed.trim().replace(/\\/g, "/"));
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
  const parts = setting
    .split(/[/\\]/)
    .map((part) => part.trim())
    .filter(Boolean);
  return folderAsOnDisk(tree, (parts.length > 0 ? parts : ["attachments"]).join("/"));
}
