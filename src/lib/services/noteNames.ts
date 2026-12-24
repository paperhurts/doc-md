import { noteExt } from "./paths";

/**
 * File-name rules for notes created or renamed in the app.
 *
 * On the phone the title field IS the file name, and the vault syncs to
 * Windows, so a title has to be a legal file name everywhere and must never
 * silently replace another note.
 */

/** Characters Windows forbids in file names. */
const ILLEGAL = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
/** The same right before a file's ending: "what?.md" is "what.md", not "what .md". */
const ILLEGAL_BEFORE_ENDING = /[\\/:*?"<>|\u0000-\u001f\u007f]+(?=\.\w{1,8}\s*$)/;
/** The ones that break `[[wikilinks]]`. */
const BREAKS_LINKS = /[[\]#^]/g;
/**
 * Device names Windows reserves. It reserves them with any extension too:
 * "aux.notes.md" is still the AUX device, so the match stops at the first dot.
 */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?=\.|$)/i;
/** Most file systems cap a name at 255 bytes; leave room for ".md" and a " 12" suffix. */
const MAX_BYTES = 200;

const encoder = new TextEncoder();

/**
 * Turn what the user typed into a usable file-name stem. Returns "" when
 * nothing usable is left (the caller then keeps or generates a name).
 */
export function sanitizeTitle(raw: string): string {
  return legalName(raw.replace(BREAKS_LINKS, " "));
}

/**
 * What was typed as the name of a file or folder, as a name that every system
 * accepts; "" when nothing usable is left. On Windows an illegal one is not
 * always refused: `Meeting: plan.md` is written where nobody finds it (#202).
 */
function legalName(raw: string): string {
  let name = raw
    .replace(ILLEGAL_BEFORE_ENDING, "")
    .replace(ILLEGAL, " ")
    .replace(/\s+/g, " ")
    .trim()
    // A leading dot hides the file from the tree; Windows drops trailing dots and spaces
    .replace(/^[. ]+/, "")
    .replace(/[. ]+$/, "");
  name = name.replace(RESERVED, "$&_");
  if (encoder.encode(name).length > MAX_BYTES) {
    // The ending says what kind of file it is
    const ending = /\.\w{1,8}$/.exec(name)?.[0] ?? "";
    const chars = [...name.slice(0, name.length - ending.length)];
    while (encoder.encode(chars.join("") + ending).length > MAX_BYTES) chars.pop();
    name = chars.join("").trim() + ending;
  }
  return name;
}

/** Build folders, which the file list and sync leave out (`is_skipped_name` in Rust). */
const NOT_LISTED = /^(node_modules|target)$/;

/**
 * The same for a name that may lead into folders ("Work/Plan"): the parts of
 * the path, none if nothing usable is left. It cannot lead out of the folder
 * it starts in, nor to where no list shows it (#217). `ending` is for a file
 * that is typed without one.
 */
export function legalPath(raw: string, ending = ""): string[] {
  const parts = raw.split(/[\\/]/).map(legalName).filter(Boolean);
  const last = parts.pop();
  if (last === undefined) return [];
  return [...parts, noteExt(last) ? last : last + ending].map((name) => name.replace(NOT_LISTED, "$&_"));
}

/** Stem for an untitled note: `YYYY-MM-DD HHmm` in local time. */
export function timestampName(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}${pad(now.getMinutes())}`
  );
}

/** True for stems made by `timestampName` (and their ` 2` duplicates): the note is untitled. */
export function isTimestampName(stem: string): boolean {
  return /^\d{4}-\d{2}-\d{2} \d{4}( \d+)?$/.test(stem);
}

/**
 * A file name `<stem><ext>` that collides with none of `siblings` (file names
 * in the same folder), adding ` 2`, ` 3`… as needed. Comparison ignores case,
 * because Windows and default macOS volumes do. Pass the note's current file
 * name as `self` when renaming, so a note never collides with itself.
 */
export function uniqueFileName(
  stem: string,
  ext: string,
  siblings: Iterable<string>,
  self?: string,
): string {
  const selfKey = self?.toLowerCase();
  const taken = new Set<string>();
  for (const name of siblings) {
    const key = name.toLowerCase();
    if (key !== selfKey) taken.add(key);
  }
  let candidate = `${stem}${ext}`;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) {
    candidate = `${stem} ${n}${ext}`;
  }
  return candidate;
}
