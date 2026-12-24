/**
 * How a window saves a note without writing over somebody else's text (#115, #203).
 *
 * A note can be open in the main window and as a sticky note, sync pulls new
 * versions of it, and other programs write to it. A window that simply wrote
 * the whole text it holds would put old text back over what one of them did.
 * So a save says which text it was typed on top of (`lastSeen`), and the
 * backend writes only if the file still holds that. If not, the two are
 * brought together here.
 */
import { conflictCopyPath } from "../sync/plan";
import { merge3 } from "../sync/merge3";
import { basename, dirname, joinPath, noteExt, noteStem } from "./paths";
import { createFile, saveFile } from "./tauri";

/** A file that somebody else writes to again and again is given up on after this many tries. */
const MAX_TRIES = 5;

export type Reconciled =
  /** Somebody else changed other lines: this is both sets of changes. */
  | { kind: "merged"; text: string }
  /** Somebody else changed the same lines: `text` is what was typed, `other` is to be kept as a copy. */
  | { kind: "both"; text: string; other: string };

/**
 * Bring what was typed together with what somebody else wrote. `lastSeen` is
 * the text both started from: what the window last read from or wrote to disk.
 */
export function reconcile(lastSeen: string, typed: string, disk: string): Reconciled {
  const merged = merge3(lastSeen, typed, disk);
  if (merged.clean) return { kind: "merged", text: merged.text };
  return { kind: "both", text: typed, other: disk };
}

export interface SavedNote {
  /** What the note holds now: what was typed, perhaps with somebody else's changes. */
  text: string;
  /** Where somebody else's version is, if it could not be brought together with this one. */
  copy: string | null;
}

/**
 * Save `typed` in a note that held `lastSeen` when this window last looked. A
 * note that is gone comes back: what was typed wins over a delete. Rejects,
 * and nothing is written over, if what is there cannot be read (#204).
 */
export async function saveNote(path: string, lastSeen: string, typed: string): Promise<SavedNote> {
  let seen = lastSeen;
  const saved: SavedNote = { text: typed, copy: null };
  for (let i = 0; i < MAX_TRIES; i++) {
    const answer = await saveFile(path, saved.text, seen);
    if (answer.kind === "saved") return saved;
    if (answer.kind === "gone") {
      if (await createFile(path, saved.text)) return saved;
      continue;
    }
    const result = reconcile(lastSeen, typed, answer.text);
    if (result.kind === "both") {
      const name = conflictCopyPath(basename(path), "elsewhere", new Date(), []);
      saved.copy = await createFree(joinPath(dirname(path), name), () => result.other);
    }
    saved.text = result.text;
    seen = answer.text;
  }
  throw new Error("another program keeps changing it");
}

/**
 * Create a note at `path`, or at the first numbered variant of it that is
 * free. Resolves to where it is. Looking for the name and taking it are one
 * step in the backend, so nothing that is there is ever written over (#198).
 */
export async function createFree(path: string, contentFor: (path: string) => string): Promise<string> {
  const dir = dirname(path);
  const stem = noteStem(path);
  const ext = noteExt(path);
  let candidate = path;
  for (let n = 2; !(await createFile(candidate, contentFor(candidate))); n++) {
    candidate = joinPath(dir, `${stem} ${n}${ext}`);
  }
  return candidate;
}
