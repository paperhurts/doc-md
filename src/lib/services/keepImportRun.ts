/**
 * The Google Keep import run (#74): read an unzipped `Takeout/Keep/` folder,
 * copy attachments into the vault, write one note per Keep note, and say
 * what happened.
 *
 * Pure TypeScript with every file operation behind `KeepImportHost`, like the
 * sync engine and its `SyncHost`: the app's host is `keepImportBackend.ts`
 * (Rust), the tests use an in-memory one.
 *
 * What the run guarantees, whatever the export contains:
 *
 * - **Nothing in the vault is ever replaced.** The host only creates files.
 *   A name that is taken by something else gets ` 2`, ` 3`….
 * - **A second run adds nothing that is already there.** A note or attachment
 *   that is in the vault with exactly the same content counts as "already
 *   there", so a run that was stopped or failed half-way is finished by
 *   running it again.
 * - **Every file is accounted for:** read = imported + already there +
 *   trashed + empty + failed + not reached.
 * - **Each note keeps its Keep edit time** as the file's modified time. The
 *   phone sorts by it, and sync carries it between devices.
 * - **No note text in the report.** Problems name the file and say what went
 *   wrong in fixed words.
 */
import {
  isEmptyKeepNote,
  isImageAttachment,
  keepStem,
  keepToMarkdown,
  parseKeepNote,
  type KeepNote,
} from "./keepImport";
import { sanitizeTitle } from "./noteNames";

/** A file directly inside the export folder. */
export interface SourceFile {
  name: string;
  size: number;
}

/**
 * How a create-only write ended: `written`, or the name was in use by a file
 * with the `same` bytes, or `taken` by anything else.
 */
export type PlaceResult = "written" | "same" | "taken";

/** What the export folder holds. */
export interface SourceListing {
  /** Every plain file directly in the folder. */
  files: SourceFile[];
  /** Entries that were not listed: links, and names that are not readable text. */
  leftOut: number;
}

/** File access for a run. Vault paths are vault-relative and `/`-separated. */
export interface KeepImportHost {
  list(): Promise<SourceListing>;
  /** The text of one `.json` file of the export. Rejects when it cannot be read. */
  readNote(name: string): Promise<string>;
  /** Copy one file of the export into the vault, if nothing is at `dest`. `modified`: ms, or null for now. */
  copyAttachment(name: string, dest: string, modified: number | null): Promise<PlaceResult>;
  /** Write a new note into the vault, if nothing is at `path`. */
  writeNote(path: string, text: string, modified: number | null): Promise<PlaceResult>;
}

/** One line of the report: an export file, and what is wrong with it. */
export interface ImportProblem {
  file: string;
  problem: string;
}

export interface ScannedNote {
  /** The `.json` file the note came from. */
  file: string;
  note: KeepNote;
}

/** What an export folder holds, before anything is written. */
export interface KeepScan {
  /** `.json` files looked at. */
  read: number;
  /** Notes to import, oldest first. */
  notes: ScannedNote[];
  /** Notes in Keep's trash, which are not imported. */
  trashed: number;
  /** Notes with nothing in them (`isEmptyKeepNote`), which are not imported either. */
  empty: number;
  /** Files that are not readable notes. */
  failures: ImportProblem[];
  /** Attachments the notes refer to… */
  attachments: number;
  /** …and how many of those are not in the folder. */
  missingAttachments: number;
  /** Entries of the folder that were not looked at (see `SourceListing`). */
  leftOut: number;
  /** Finds the export file for an attachment a note names. */
  locate: (filePath: string) => string | undefined;
}

export interface KeepReport {
  /** `.json` files looked at. */
  read: number;
  imported: number;
  /** Notes that were in the vault already, unchanged, from an earlier run. */
  alreadyThere: number;
  trashed: number;
  /** Notes with nothing in them, which were skipped. */
  empty: number;
  /** Pictures copied by this run. */
  images: number;
  /** Audio recordings and other attachments copied by this run. */
  otherFiles: number;
  /** Files that were not imported. */
  failures: ImportProblem[];
  /** Notes that were imported, with something missing. */
  warnings: ImportProblem[];
  /** Entries of the export folder that were not looked at (see `SourceListing`). */
  leftOut: number;
  /** Why the run ended early, or null when it ran to the end. */
  stopped: string | null;
  /** Notes the run did not get to. */
  remaining: number;
}

export interface ImportOptions {
  /** Vault folder for the notes. */
  noteDir?: string;
  /** Vault folder for their attachments. */
  attachmentDir?: string;
  /** Called after each note with how many are done, of how many. */
  onProgress?: (done: number, total: number) => void;
  /** Asked before each note; true ends the run there. */
  shouldStop?: () => boolean;
}

export const KEEP_NOTE_DIR = "keep";
export const KEEP_ATTACHMENT_SUBDIR = "keep";

/** After this many notes in a row fail to write, something is wrong with the disk or the vault: stop. */
const MAX_FAILURES_IN_A_ROW = 5;
/** Numbered names tried for one file before giving up. */
const MAX_NAME_TRIES = 500;
const MAX_REASON_CHARS = 200;

const isJson = (name: string) => /\.json$/i.test(name);
/** The `._name` twins macOS writes beside files on disks that cannot hold its metadata: not notes. */
const isAppleDouble = (name: string) => name.startsWith("._");

/** `name` split at its extension ("" when it has none). */
function splitExt(name: string): [stem: string, ext: string] {
  const m = /^(.+)(\.[A-Za-z0-9]{1,5})$/.exec(name);
  return m ? [m[1], m[2]] : [name, ""];
}

/** A host's error as one short line. Host errors name paths and system errors, never note text. */
function reasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, " ").trim().slice(0, MAX_REASON_CHARS);
}

/**
 * Builds the lookup from the name a note gives an attachment to the file in
 * the folder. Takeout is known to write one extension in the JSON and another
 * on disk (`.jpeg` / `.jpg`), so when the exact name is absent, the one file
 * with the same name before the extension is taken.
 */
function attachmentLocator(files: SourceFile[]): (filePath: string) => string | undefined {
  const names = new Set(files.map((f) => f.name));
  const byStem = new Map<string, string[]>();
  for (const { name } of files) {
    if (isJson(name) || /\.html?$/i.test(name)) continue;
    const key = splitExt(name)[0].toLowerCase();
    byStem.set(key, [...(byStem.get(key) ?? []), name]);
  }
  return (filePath) => {
    if (names.has(filePath)) return filePath;
    const alike = byStem.get(splitExt(filePath)[0].toLowerCase()) ?? [];
    return alike.length === 1 ? alike[0] : undefined;
  };
}

/**
 * Read and parse every note in the export folder. Writes nothing: the result
 * is what the preview shows and what `runImport` works from.
 */
export async function scanExport(
  host: KeepImportHost,
  onProgress?: (done: number, total: number) => void,
): Promise<KeepScan> {
  const { files, leftOut } = await host.list();
  const locate = attachmentLocator(files);
  const jsonFiles = files
    .filter((f) => isJson(f.name) && !isAppleDouble(f.name))
    .sort((a, b) => a.name.localeCompare(b.name));

  const notes: ScannedNote[] = [];
  const failures: ImportProblem[] = [];
  let trashed = 0;
  let empty = 0;

  for (const [index, { name }] of jsonFiles.entries()) {
    let json: string | null = null;
    try {
      json = await host.readNote(name);
    } catch {
      failures.push({ file: name, problem: "could not be read" });
    }
    if (json !== null) {
      const parsed = parseKeepNote(json);
      if (parsed.kind === "note") {
        if (isEmptyKeepNote(parsed.note)) empty++;
        else notes.push({ file: name, note: parsed.note });
      } else if (parsed.kind === "trashed") trashed++;
      else failures.push({ file: name, problem: parsed.reason });
    }
    onProgress?.(index + 1, jsonFiles.length);
  }

  // Oldest first, so of two notes with one title the older keeps the plain name
  notes.sort((a, b) => a.note.created - b.note.created || a.file.localeCompare(b.file));

  const wanted = notes.flatMap((n) => n.note.attachments);
  return {
    read: jsonFiles.length,
    notes,
    trashed,
    empty,
    failures,
    attachments: wanted.length,
    missingAttachments: wanted.filter((a) => locate(a.filePath) === undefined).length,
    leftOut,
    locate,
  };
}

/**
 * Create a file under the first free name: `<stem><ext>`, then `<stem> 2<ext>`…
 * Resolves to the name used and whether the file was created or was there
 * already with the same content.
 *
 * `claimed` holds the paths this run has already matched to a note. A file
 * that is "the same" but belongs to another note of this run is not this
 * note's file: Keep can hold two notes that are alike in every way, and both
 * are kept, in this run and in every later one.
 */
async function placeUnderFreeName(
  dir: string,
  stem: string,
  ext: string,
  place: (path: string) => Promise<PlaceResult>,
  claimed?: Set<string>,
): Promise<{ path: string; created: boolean }> {
  for (let n = 1; n <= MAX_NAME_TRIES; n++) {
    const path = `${dir}/${stem}${n === 1 ? "" : ` ${n}`}${ext}`;
    const result = await place(path);
    if (result === "taken" || (result === "same" && claimed?.has(path))) continue;
    claimed?.add(path);
    return { path, created: result === "written" };
  }
  throw new Error("no free file name");
}

/**
 * Import the notes of a scan. Never throws for a problem with one note: it
 * goes into the report and the run carries on, unless writes fail several
 * times in a row.
 */
export async function runImport(
  host: KeepImportHost,
  scan: KeepScan,
  options: ImportOptions = {},
): Promise<KeepReport> {
  const noteDir = options.noteDir ?? KEEP_NOTE_DIR;
  const attachmentDir = options.attachmentDir ?? `attachments/${KEEP_ATTACHMENT_SUBDIR}`;

  const report: KeepReport = {
    read: scan.read,
    imported: 0,
    alreadyThere: 0,
    trashed: scan.trashed,
    empty: scan.empty,
    images: 0,
    otherFiles: 0,
    failures: [...scan.failures],
    warnings: [],
    leftOut: scan.leftOut,
    stopped: null,
    remaining: 0,
  };

  let done = 0;
  let failuresInARow = 0;
  const claimedNotes = new Set<string>();

  for (const { file, note } of scan.notes) {
    if (options.shouldStop?.()) {
      report.stopped = "stopped";
      break;
    }
    if (failuresInARow >= MAX_FAILURES_IN_A_ROW) {
      report.stopped = `${MAX_FAILURES_IN_A_ROW} notes in a row could not be written`;
      break;
    }

    const modified = note.edited || null;
    const copied = new Map<string, string>();
    let failure: string | null = null;
    /** True when the disk or the vault refused something, as opposed to this one note being odd. */
    let hostFailed = false;

    for (const attachment of note.attachments) {
      if (copied.has(attachment.filePath)) continue;
      const source = scan.locate(attachment.filePath);
      if (source === undefined) {
        // The note is still worth having; it is imported without the file
        report.warnings.push({ file, problem: `attachment missing from the export: ${attachment.filePath}` });
        continue;
      }
      const [stem, ext] = splitExt(source);
      try {
        const placed = await placeUnderFreeName(attachmentDir, sanitizeTitle(stem) || "attachment", ext, (path) =>
          host.copyAttachment(source, path, modified),
        );
        copied.set(attachment.filePath, placed.path);
        if (placed.created) {
          if (isImageAttachment(attachment)) report.images++;
          else report.otherFiles++;
        }
      } catch (e) {
        // Not imported without it: a later run, once the cause is gone,
        // brings the note in whole instead of leaving two versions of it
        failure = `an attachment could not be copied (${reasonOf(e)})`;
        hostFailed = true;
        break;
      }
    }

    let converted: { stem: string; text: string } | null = null;
    if (failure === null) {
      try {
        converted = { stem: keepStem(note), text: keepToMarkdown(note, copied) };
      } catch {
        // The converter's own error could quote the note: a fixed phrase instead
        failure = "could not be converted";
      }
    }

    if (converted !== null) {
      const { stem, text } = converted;
      try {
        const placed = await placeUnderFreeName(
          noteDir,
          stem,
          ".md",
          (path) => host.writeNote(path, text, modified),
          claimedNotes,
        );
        if (placed.created) report.imported++;
        else report.alreadyThere++;
      } catch (e) {
        failure = `could not be written (${reasonOf(e)})`;
        hostFailed = true;
      }
    }

    if (failure !== null) report.failures.push({ file, problem: failure });
    if (hostFailed) failuresInARow++;
    else if (failure === null) failuresInARow = 0;
    done++;
    options.onProgress?.(done, scan.notes.length);
  }

  report.remaining = scan.notes.length - done;
  return report;
}
