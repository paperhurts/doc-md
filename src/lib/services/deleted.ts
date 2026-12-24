/**
 * Recently deleted, in words (#174): what the question before a delete, the
 * notice after it and the list say. Pure, so the sentences are unit-tested.
 * The notes themselves are kept by the backend (`src-tauri/src/deleted.rs`).
 */
import type { DeletedNote } from "../types";
import { buildCard, type NoteCard } from "./noteCards";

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

const notes = (n: number) => (n === 1 ? "1 note" : `${n} notes`);

/** A note without a title is called by its first line, which can be a whole paragraph. */
const MAX_LABEL = 60;
const short = (label: string) =>
  label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL).trimEnd()}…` : label;

/** The question before a delete. `labels` has one entry per note. */
export function deleteQuestion(labels: string[]): string {
  return labels.length === 1
    ? `Delete "${short(labels[0])}"? It stays in Recently deleted for ${KEPT_DAYS} days.`
    : `Delete ${notes(labels.length)}? They stay in Recently deleted for ${KEPT_DAYS} days.`;
}

/** The question before notes are deleted for good: there is no way back. */
export function removeQuestion(count: number): string {
  return `Delete ${notes(count)} for good? This cannot be undone.`;
}

/** The line with the Undo button; "" when there is nothing to undo. */
export function deletedNoticeText(count: number): string {
  if (count === 0) return "";
  return count === 1 ? "Note deleted" : `${count} notes deleted`;
}

/** What to say about notes an action did not work for. */
export function failedText(action: "delete" | "change" | "putBack" | "remove", count: number): string {
  const one = count === 1;
  const still = one ? "It is still" : "They are still";
  switch (action) {
    case "delete":
      return `${notes(count)} could not be deleted. ${still} where ${one ? "it was" : "they were"}.`;
    case "change":
      return `${notes(count)} could not be changed.`;
    case "putBack":
      return `${notes(count)} could not be put back. ${still} in Recently deleted.`;
    case "remove":
      return `${notes(count)} could not be deleted for good. ${still} in Recently deleted.`;
  }
}
