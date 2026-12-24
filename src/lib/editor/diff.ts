/**
 * Minimal text diffs for syncing external content into a live CodeMirror view.
 * Replacing only what changed (instead of the whole document) lets CM map the
 * cursor through the change and keeps the scroll position — so transcript
 * appends and watcher refreshes no longer yank the user to the top of the file.
 */
import { diffIndices } from "node-diff3";
import { splitLines } from "../sync/merge3";

export interface SpanChange {
  from: number;
  to: number;
  insert: string;
}

/** The smallest single {from,to,insert} turning `oldText` into `newText`,
 * or null when they are identical. */
export function minimalChange(oldText: string, newText: string): SpanChange | null {
  if (oldText === newText) return null;

  let start = 0;
  const minLen = Math.min(oldText.length, newText.length);
  while (start < minLen && oldText[start] === newText[start]) start++;

  let endOld = oldText.length;
  let endNew = newText.length;
  while (endOld > start && endNew > start && oldText[endOld - 1] === newText[endNew - 1]) {
    endOld--;
    endNew--;
  }

  return { from: start, to: endOld, insert: newText.slice(start, endNew) };
}

/**
 * The same as separate changes, in order, with the lines that stayed as they
 * are between them. One span from the first change to the last would take a
 * cursor that stands in between along to its start, and what is typed next
 * would land there (#203).
 */
export function separateChanges(oldText: string, newText: string): SpanChange[] {
  const whole = minimalChange(oldText, newText);
  if (!whole) return [];
  const before = splitLines(oldText.slice(whole.from, whole.to));
  const after = splitLines(whole.insert);
  if (before.length < 2 || after.length < 2) return [whole];

  // Where in the document each of the old lines starts
  const starts = [whole.from];
  for (const line of before) starts.push(starts[starts.length - 1] + line.length);
  return diffIndices(before, after).flatMap(({ buffer1: [at, count], buffer2: [atNew, countNew] }) => {
    const lines = before.slice(at, at + count).join("");
    const change = minimalChange(lines, after.slice(atNew, atNew + countNew).join(""));
    return change ? [{ ...change, from: starts[at] + change.from, to: starts[at] + change.to }] : [];
  });
}

/** True when `change` purely appends text at the end of a document that was
 * `oldLength` long — the shape of a transcript-line append, and never the
 * shape of a tab switch (whole-span replace) or an edit elsewhere. */
export function isPureAppend(change: SpanChange, oldLength: number): boolean {
  return change.from === oldLength && change.to === oldLength && change.insert.length > 0;
}
