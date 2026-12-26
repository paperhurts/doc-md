/**
 * Path helpers for vault files.
 *
 * Every path in the app is absolute and uses the separator of the vault it
 * lives in: `\` on Windows (and in the mock vault, `C:\demo-vault`), `/` on
 * macOS and iOS. These helpers keep new paths on the vault's own separator —
 * the mock file tree compares parent folders exactly, so a mixed-separator
 * path would vanish from it.
 */

/**
 * Strip the Windows extended-length prefix that Rust's canonicalize adds:
 * `\\?\C:\…`, and `\\?\UNC\server\…` for `\\server\…` (#222).
 */
export function stripUnc(path: string): string {
  return path.replace(/^\\\\\?\\UNC\\/, "\\\\").replace(/^\\\\\?\\/, "");
}

/** Without a separator at the end, which the path of a whole drive has (`Z:\`, #224). */
const trimEnd = (path: string) => path.replace(/[\\/]+$/, "");

/**
 * A form of a path for comparing two spellings of the same file: no UNC
 * prefix, forward slashes, none at the end. Never use the result as a real path.
 */
export function pathKey(path: string): string {
  return trimEnd(stripUnc(path)).replace(/\\/g, "/");
}

/** The `pathKey` of `path`, and of every folder it is in, from the inside out. */
export function keysUp(path: string): string[] {
  const keys: string[] = [];
  for (let key = pathKey(path); key; key = key.slice(0, Math.max(0, key.lastIndexOf("/")))) keys.push(key);
  return keys;
}

/** The path in `roots` (`pathKey`s) that is `path`, or a folder it is in; null if there is none. */
export function rootAmong(roots: ReadonlySet<string>, path: string): string | null {
  return keysUp(path).find((key) => roots.has(key)) ?? null;
}

/** The separator a path was built with. */
export function sepOf(path: string): "\\" | "/" {
  // "Z:" is what `dirname` leaves of a file at the top of a drive
  return path.includes("\\") || /^[a-z]:$/i.test(path) ? "\\" : "/";
}

function lastSep(path: string): number {
  return Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
}

/** Last segment of a path (the file or folder name). */
export function basename(path: string): string {
  return path.slice(lastSep(path) + 1);
}

/** Everything before the last segment ("" when there is none). */
export function dirname(path: string): string {
  const i = lastSep(path);
  return i === -1 ? "" : path.slice(0, i);
}

/** Join segments onto `dir` using `dir`'s separator. */
export function joinPath(dir: string, ...parts: string[]): string {
  const sep = sepOf(dir);
  return [trimEnd(dir), ...parts].join(sep);
}

/** ".md", ".markdown", or "" for anything else. */
export function noteExt(name: string): string {
  const m = /\.(md|markdown)$/.exec(name);
  return m ? m[0] : "";
}

/** File name without its markdown extension. */
export function noteStem(path: string): string {
  const name = basename(path);
  return name.slice(0, name.length - noteExt(name).length);
}

/**
 * Vault-relative form of an absolute path, always `/`-separated, or null when
 * the path is not inside the vault. Relative paths survive the vault moving,
 * which on iOS happens at every app update.
 */
export function toRelative(vaultPath: string, absPath: string): string | null {
  const root = pathKey(vaultPath);
  const abs = pathKey(absPath);
  if (!abs.startsWith(`${root}/`)) return null;
  return abs.slice(root.length + 1);
}

/** Absolute path for a `/`-separated vault-relative path. */
export function toAbsolute(vaultPath: string, relPath: string): string {
  return joinPath(vaultPath, ...relPath.split("/"));
}
