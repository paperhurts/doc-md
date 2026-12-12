/**
 * Line-level three-way merge for notes.
 *
 * `base` is the text both devices last agreed on; `local` and `remote` are
 * what each made of it. Changes to different lines combine. Changes to the
 * same line do not: the caller then keeps both versions as two files, so
 * nothing is ever chosen on the user's behalf.
 */
import { diff3Merge } from "node-diff3";

export type MergeOutcome = { clean: true; text: string } | { clean: false };

/**
 * Split text into lines that keep their own line ending, so joining them
 * gives the text back exactly: CRLF survives, and "last line" differs from
 * "last line\n".
 */
export function splitLines(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline === -1 ? text.length : newline + 1;
    lines.push(text.slice(start, end));
    start = end;
  }
  return lines;
}

/**
 * Two devices changed neighbouring lines, which a plain diff3 reports as one
 * conflicting block. When neither side added or removed a line there, the
 * block can still be settled line by line: a line only one side changed
 * takes that side's version. Returns null when some line was changed by
 * both sides differently.
 *
 * This is what makes ticking two adjacent checklist items on two devices
 * merge instead of producing a conflict copy.
 */
function mergeAligned(local: string[], base: string[], remote: string[]): string[] | null {
  if (local.length !== base.length || remote.length !== base.length) return null;
  const merged: string[] = [];
  for (let i = 0; i < base.length; i++) {
    if (local[i] === remote[i] || remote[i] === base[i]) merged.push(local[i]);
    else if (local[i] === base[i]) merged.push(remote[i]);
    else return null;
  }
  return merged;
}

/** Merge `local` and `remote`, both edited from `base`. */
export function merge3(base: string, local: string, remote: string): MergeOutcome {
  if (local === remote || remote === base) return { clean: true, text: local };
  if (local === base) return { clean: true, text: remote };

  const regions = diff3Merge(splitLines(local), splitLines(base), splitLines(remote), {
    excludeFalseConflicts: true,
  });

  const out: string[] = [];
  for (const region of regions) {
    const lines = region.ok ?? mergeAligned(region.conflict.a, region.conflict.o, region.conflict.b);
    if (!lines) return { clean: false };
    for (const line of lines) out.push(line);
  }
  return { clean: true, text: out.join("") };
}
