/**
 * Note cards for the phone's home grid (docs/MOBILE.md → Mobile shell).
 *
 * A card is a light, plain-text preview of a note: its title, the first few
 * lines with markdown marks stripped, checklist items as ☐/☑, the first
 * image, and its tags. Everything here is pure so it can be unit-tested and
 * recomputed cheaply; the grid renders the result as text, never as HTML.
 */
import { splitFrontmatter, isPinned, isArchived } from "./frontmatter";
import { parseNote } from "./parser";
import { noteStem } from "./paths";
import { isTimestampName } from "./noteNames";

export interface CardLine {
  kind: "text" | "task";
  text: string;
  /** Tasks only. */
  checked?: boolean;
}

export interface NoteCard {
  path: string;
  /** The file name without extension; "" for an untitled (timestamp-named) note. */
  title: string;
  untitled: boolean;
  lines: CardLine[];
  /** Checklist items that did not fit on the card. */
  more: number;
  /** `src` of the first image as written in the note (not yet resolved), or null. */
  image: string | null;
  /** Tags from the body and the frontmatter, without `#`. */
  tags: string[];
  pinned: boolean;
  archived: boolean;
  /** Last-modified time in ms since the epoch; 0 when unknown. */
  modified: number;
}

export const MAX_LINES = 8;
export const MAX_TASKS = 6;
/** Notes longer than this are not scanned further for the preview. */
const MAX_SCAN_LINES = 200;
const MAX_LINE_CHARS = 160;

const IMAGE = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/;
const IMAGE_ALL = /!\[[^\]]*\]\([^)]*\)/g;
const FENCE = /^\s*(```|~~~)/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const TABLE_RULE = /^\s*\|?[\s:|-]*-[\s:|-]*\|[\s:|-]*$/;
const TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s*(.*)$/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;

/**
 * A character that must come through `plainText` as it is, moved out of the
 * way of the patterns below: into the Unicode private-use block, which no
 * note holds, and back at the end.
 */
const HELD = 0xe000;
const hold = (text: string) => text.replace(/[!-/:-@[-`{-~]/g, (char) => String.fromCharCode(HELD + char.charCodeAt(0)));
const release = (text: string) =>
  text.replace(/[\ue021-\ue07e]/g, (char) => String.fromCharCode(char.charCodeAt(0) - HELD));

/** Strip inline markdown down to the text a reader would see. */
export function plainText(md: string): string {
  return release(
    md
      // `\*`: a character the writer escaped is that character, not a mark
      .replace(/\\([!-/:-@[-`{-~])/g, (_, char: string) => hold(char))
      .replace(IMAGE_ALL, "")
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
      .replace(/\[\[([^\]]+)\]\]/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      // <https://…>: an address that stands by itself, shown whole
      .replace(/<(https?:\/\/[^<>\s]+)>/g, (_, address: string) => hold(address))
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/__(.+?)__/g, "$1")
      .replace(/~~(.+?)~~/g, "$1")
      .replace(/\*([^*\s](?:[^*]*[^*\s])?)\*/g, "$1")
      // No lookbehind: Safari before 16.4 rejects the whole script over one
      .replace(/(^|[^\w])_([^_\s](?:[^_]*[^_\s])?)_(?![\w])/g, "$1$2")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

/** Every readable line of a note body, in order, before any card limits. */
function previewLines(body: string, title: string): CardLine[] {
  const out: CardLine[] = [];
  let inFence = false;
  let first = true;

  const push = (line: CardLine) => {
    if (!line.text) return;
    line.text = line.text.slice(0, MAX_LINE_CHARS);
    out.push(line);
    first = false;
  };

  const source = body.split(/\r?\n/, MAX_SCAN_LINES);
  for (const raw of source) {
    if (FENCE.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      push({ kind: "text", text: raw.trim() });
      continue;
    }
    if (!raw.trim() || RULE.test(raw) || TABLE_RULE.test(raw)) continue;

    let m: RegExpExecArray | null;
    if ((m = TASK.exec(raw))) {
      push({ kind: "task", text: plainText(m[2]), checked: m[1] !== " " });
    } else if ((m = HEADING.exec(raw))) {
      const text = plainText(m[1]);
      // Desktop's new-note template opens with "# <file name>": on a card
      // that would just repeat the title
      if (first && title && text.toLowerCase() === title.toLowerCase()) {
        first = false;
        continue;
      }
      push({ kind: "text", text });
    } else if ((m = BULLET.exec(raw))) {
      const text = plainText(m[1]);
      push({ kind: "text", text: text && `• ${text}` });
    } else if ((m = QUOTE.exec(raw))) {
      push({ kind: "text", text: plainText(m[1]) });
    } else {
      push({ kind: "text", text: plainText(raw) });
    }
  }
  return out;
}

/** Build the home-grid card for one note. */
export function buildCard(path: string, content: string, modified = 0): NoteCard {
  const stem = noteStem(path);
  const untitled = isTimestampName(stem);
  const title = untitled ? "" : stem;
  const { body } = splitFrontmatter(content);

  const lines: CardLine[] = [];
  let tasks = 0;
  let more = 0;
  for (const line of previewLines(body, title)) {
    const isTask = line.kind === "task";
    if (lines.length >= MAX_LINES || (isTask && tasks >= MAX_TASKS)) {
      if (isTask) more++;
      continue;
    }
    if (isTask) tasks++;
    lines.push(line);
  }

  return {
    path,
    title,
    untitled,
    lines,
    more,
    image: IMAGE.exec(body)?.[1] ?? null,
    tags: parseNote(content, path).tags,
    pinned: isPinned(content),
    archived: isArchived(content),
    modified,
  };
}

/**
 * True when a note has nothing in it worth keeping: only whitespace and empty
 * list or checklist markers (frontmatter aside). A new note in this state is
 * never written to disk.
 */
export function isBlankNote(content: string): boolean {
  const { body } = splitFrontmatter(content);
  return body.replace(/^\s*(?:[-*+]|\d+[.)])(?:\s+\[[ xX]\])?\s*$/gm, "").trim() === "";
}

/** Newest first; ties keep a stable order by path. */
export function compareCards(
  a: Pick<NoteCard, "path" | "modified">,
  b: Pick<NoteCard, "path" | "modified">,
): number {
  return b.modified - a.modified || a.path.localeCompare(b.path);
}

/**
 * Remembers each note's card so the grid only rebuilds the ones whose text or
 * modified time changed.
 */
export class CardCache {
  private cache = new Map<string, { content: string; modified: number; card: NoteCard }>();

  get(path: string, content: string, modified: number): NoteCard {
    const hit = this.cache.get(path);
    if (hit && hit.content === content && hit.modified === modified) return hit.card;
    const card = buildCard(path, content, modified);
    this.cache.set(path, { content, modified, card });
    return card;
  }

  /** Forget notes that are no longer in the vault. */
  prune(keep: Set<string>) {
    for (const path of this.cache.keys()) {
      if (!keep.has(path)) this.cache.delete(path);
    }
  }
}

/** Rough rendered height of a card in px, for balancing the grid without measuring the DOM. */
export function estimateHeight(card: NoteCard): number {
  const CHARS_PER_LINE = 22;
  const wrapped = (text: string, max: number) =>
    Math.min(max, Math.max(1, Math.ceil(text.length / CHARS_PER_LINE)));
  let height = 26;
  if (card.image) height += 120;
  if (card.title) height += wrapped(card.title, 2) * 22;
  for (const line of card.lines) height += wrapped(line.text, 3) * 19;
  if (card.more) height += 19;
  if (card.tags.length) height += 28;
  return height;
}

/**
 * Deal items into `columns` masonry columns: each goes to the currently
 * shortest column (leftmost on a tie), so reading across the top of the grid
 * follows the input order.
 */
export function splitColumns<T>(
  items: T[],
  height: (item: T) => number,
  columns = 2,
): T[][] {
  const cols: T[][] = Array.from({ length: columns }, () => []);
  const heights = new Array<number>(columns).fill(0);
  for (const item of items) {
    let target = 0;
    for (let c = 1; c < columns; c++) {
      if (heights[c] < heights[target]) target = c;
    }
    cols[target].push(item);
    heights[target] += height(item);
  }
  return cols;
}
