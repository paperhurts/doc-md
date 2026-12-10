/**
 * Path helpers for vault files.
 *
 * Every path in the app is absolute and uses the separator of the vault it
 * lives in: `\` on Windows (and in the mock vault, `C:\demo-vault`), `/` on
 * macOS and iOS. These helpers keep new paths on the vault's own separator —
 * the mock file tree compares parent folders exactly, so a mixed-separator
 * path would vanish from it.
 */

/** The separator a path was built with. */
export function sepOf(path: string): "\\" | "/" {
  return path.includes("\\") ? "\\" : "/";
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
  return [dir, ...parts].join(sep);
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
  const root = vaultPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const abs = absPath.replace(/\\/g, "/");
  if (!abs.startsWith(`${root}/`)) return null;
  return abs.slice(root.length + 1);
}

/** Absolute path for a `/`-separated vault-relative path. */
export function toAbsolute(vaultPath: string, relPath: string): string {
  return joinPath(vaultPath, ...relPath.split("/"));
}
