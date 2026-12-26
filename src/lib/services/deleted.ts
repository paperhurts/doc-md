/**
 * Recently deleted, in words (#174): what the question before a delete, the
 * notice after it and the list say. Pure, so the sentences are unit-tested.
 * The notes themselves are kept by the backend (`src-tauri/src/deleted.rs`).
 */
import type { DeletedKind, DeletedNote, VaultEntry } from "../types";
import { buildCard, type NoteCard } from "./noteCards";
import { basename, noteExt } from "./paths";
import { countFiles } from "./treeSelection";

/** How long a deleted note is kept. The backend decides it; a test compares the two. */
export const KEPT_DAYS = 30;

const DAY = 86_400_000;

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** "Deleted today", "Deleted yesterday" or "Deleted 3 days ago", by the calendar. */
export function deletedWhen(deletedAt: number, now: Date = new Date()): string {
  const days = Math.round((startOfDay(now) - startOfDay(new Date(deletedAt))) / DAY);
  if (days <= 0) return "Deleted today";
  if (days === 1) return "Deleted yesterday";
  return `Deleted ${days} days ago`;
}

/** What a note is called where only one line fits: its title, or its first line. */
export function noteLabel(card: Pick<NoteCard, "title" | "lines" | "image">): string {
  return card.title || card.lines[0]?.text || (card.image ? "Photo" : "Empty note");
}

/** One row of the list: what the note is called, a line of it, and its folder ("" for none). */
export function describeDeleted(note: DeletedNote): { title: string; line: string; folder: string } {
  const card = buildCard(note.path, note.text);
  const slash = note.path.lastIndexOf("/");
  return {
    title: noteLabel(card),
    // Without a title the first line is the name already
    line: card.lines[card.title ? 0 : 1]?.text ?? "",
    folder: slash === -1 ? "" : note.path.slice(0, slash),
  };
}

/** What several entries are called together: what they all are, or "item" for a mixture. */
export type Noun = DeletedKind | "item";

export function nounFor(kinds: Iterable<DeletedKind>): Noun {
  const [first, ...others] = new Set(kinds);
  return first && others.length === 0 ? first : "item";
}

/** "1 note", "12 files". */
export const counted = (n: number, noun: Noun = "note") => (n === 1 ? `1 ${noun}` : `${n} ${noun}s`);

/** One row of the computer's list, where a file goes by its name: a line of a note, or what is in a folder. */
export function describeItem(item: DeletedNote): { title: string; line: string; folder: string } {
  const inFolder = item.files === 0 ? "Empty folder" : counted(item.files, "file");
  const slash = item.path.lastIndexOf("/");
  return {
    title: basename(item.path),
    line:
      item.kind === "note" ? (buildCard(item.path, item.text).lines[0]?.text ?? "")
      : item.kind === "folder" ? inFolder
      : "",
    folder: slash === -1 ? "" : item.path.slice(0, slash),
  };
}

/** A note without a title is called by its first line, which can be a whole paragraph. */
const MAX_LABEL = 60;
const short = (label: string) =>
  label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL).trimEnd()}…` : label;

/** The question before a delete. `labels` has one entry per note. */
export function deleteQuestion(labels: string[]): string {
  return labels.length === 1
    ? `Delete "${short(labels[0])}"? It stays in Recently deleted for ${KEPT_DAYS} days.`
    : `Delete ${counted(labels.length)}? They stay in Recently deleted for ${KEPT_DAYS} days.`;
}

export const kindOf = (entry: VaultEntry): DeletedKind =>
  entry.is_dir ? "folder" : noteExt(entry.name) ? "note" : "file";

/** `"Plan.md"`, `the folder "Work"`, or `5 items`. */
export function nameEntries(entries: VaultEntry[]): string {
  if (entries.length !== 1) return counted(entries.length, nounFor(entries.map(kindOf)));
  return entries[0].is_dir ? `the folder "${entries[0].name}"` : `"${entries[0].name}"`;
}

/**
 * The question before a delete in the computer's file list. With a folder
 * among them it says how many files go in all.
 */
export function deleteEntriesQuestion(entries: VaultEntry[]): string {
  const files = countFiles(entries);
  const one = entries.length === 1;
  let what = nameEntries(entries);
  if (entries.some((entry) => entry.is_dir) && files > 0) {
    what += one ? ` and the ${counted(files, "file")} in it` : `, ${counted(files, "file")} in all`;
  }
  return `Delete ${what}? ${one ? "It stays" : "They stay"} in Recently deleted for ${KEPT_DAYS} days.`;
}

/** The question when something cannot be kept: it is still there, and can only be deleted for good. */
export function forGoodInsteadQuestion(entries: VaultEntry[], reasons: string[]): string {
  const what = nameEntries(entries);
  const why = reasons.filter(Boolean).join("; ") || "nobody knows why";
  return `${what[0].toUpperCase()}${what.slice(1)} could not be moved to Recently deleted: ${why}. Delete ${
    entries.length === 1 ? "it" : "them"
  } for good instead? This cannot be undone.`;
}

/** What to say about what could not be moved: which, and why. */
export function notMovedText(failed: { path: string; why: string }[]): string {
  const MAX_NAMED = 5;
  const lines = failed.slice(0, MAX_NAMED).map(({ path, why }) => `${basename(path)}: ${why}`);
  const more = failed.length - lines.length;
  return `Not moved, and still where ${failed.length === 1 ? "it was" : "they were"}: ${lines.join("; ")}${
    more > 0 ? `; and ${more} more` : ""
  }.`;
}

/** The question before notes are deleted for good: there is no way back. */
export function removeQuestion(count: number, noun: Noun = "note"): string {
  return `Delete ${counted(count, noun)} for good? This cannot be undone.`;
}

/** The line with the Undo button; "" when there is nothing to undo. */
export function deletedNoticeText(count: number, noun: Noun = "note"): string {
  if (count === 0) return "";
  return count === 1 ? `${noun[0].toUpperCase()}${noun.slice(1)} deleted` : `${counted(count, noun)} deleted`;
}

/** What to say about notes an action did not work for. */
export function failedText(
  action: "delete" | "change" | "putBack" | "remove",
  count: number,
  noun: Noun = "note",
): string {
  const one = count === 1;
  const still = one ? "It is still" : "They are still";
  switch (action) {
    case "delete":
      return `${counted(count, noun)} could not be deleted. ${still} where ${one ? "it was" : "they were"}.`;
    case "change":
      return `${counted(count, noun)} could not be changed.`;
    case "putBack":
      return `${counted(count, noun)} could not be put back. ${still} in Recently deleted.`;
    case "remove":
      return `${counted(count, noun)} could not be deleted for good. ${still} in Recently deleted.`;
  }
}
