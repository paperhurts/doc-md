/**
 * What a sticky note writes when it saves (#115).
 *
 * A sticky is its own window with its own copy of the note's text. Before
 * sync, the only other writer was the main window. With sync, the file can
 * change under an open sticky at any time, and a sticky that simply wrote its
 * whole buffer would put old text back over a change another device made.
 * So a save first looks at what is on disk now.
 */
import { merge3 } from "../sync/merge3";

export type StickySave =
  /** Nobody else touched the file: write the sticky's text. */
  | { kind: "write"; text: string }
  /** Someone else changed other lines: write, and show, both sets of changes. */
  | { kind: "merged"; text: string }
  /** Someone else changed the same lines: the sticky's text is written, theirs is kept as a copy. */
  | { kind: "both"; text: string; other: string };

/**
 * Decide what to write. `lastSeen` is the text the sticky last read from or
 * wrote to disk, `buffer` what it holds now, `disk` what the file holds now
 * (null when it is gone: the edit wins, the note comes back).
 */
export function reconcileStickySave(lastSeen: string, buffer: string, disk: string | null): StickySave {
  if (disk === null || disk === lastSeen || disk === buffer) return { kind: "write", text: buffer };
  const merged = merge3(lastSeen, buffer, disk);
  if (merged.clean) return { kind: "merged", text: merged.text };
  return { kind: "both", text: buffer, other: disk };
}
