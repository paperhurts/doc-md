/**
 * Frontmatter editing for note metadata: `pinned`, `archived`, `tags`.
 *
 * Note state lives in the file itself (docs/MOBILE.md), so pinning or
 * archiving never moves a file and desktop reads the same data. Edits are
 * line-level and leave every other line of the block untouched.
 *
 * Detection is deliberately strict: line 1 is `---`, a later line is `---`,
 * and everything between looks like YAML. A note that merely opens with a
 * horizontal rule is not frontmatter, and a block we cannot read is never
 * written into.
 */

const BOM = "﻿";

/** A top-level `key: value` line. Group 1 = key, group 2 = inline value. */
const KEY_LINE = /^([A-Za-z_][\w.-]*)[ \t]*:(?:[ \t]+(.*))?$/;
/** Indented text or a `- item`: belongs to the key line above it. */
const CONTINUATION = /^(?:[ \t]+\S|-(?:[ \t]|$))/;
const BLANK = /^[ \t]*$/;
const COMMENT = /^[ \t]*#/;
const FENCE = /^---[ \t]*$/;

interface ParsedBlock {
  bom: string;
  eol: "\n" | "\r\n";
  /** Lines between the fences, without line endings. */
  lines: string[];
  /** Blank lines after the closing fence, kept verbatim. */
  trailing: string;
  /** Length of the whole block in the source, trailing blank lines included. */
  length: number;
}

function parseBlock(content: string): ParsedBlock | null {
  const bom = content.startsWith(BOM) ? BOM : "";
  let pos = bom.length;

  /** Read one line at `pos`; null at end of input. */
  const readLine = (): { text: string; crlf: boolean; terminated: boolean } | null => {
    if (pos >= content.length) return null;
    const nl = content.indexOf("\n", pos);
    const end = nl === -1 ? content.length : nl;
    const crlf = end > pos && content[end - 1] === "\r";
    const text = content.slice(pos, crlf ? end - 1 : end);
    pos = nl === -1 ? content.length : nl + 1;
    return { text, crlf, terminated: nl !== -1 };
  };

  const open = readLine();
  if (!open || !open.terminated || !FENCE.test(open.text)) return null;
  const eol = open.crlf ? "\r\n" : "\n";

  const lines: string[] = [];
  for (;;) {
    const line = readLine();
    if (!line) return null; // no closing fence
    if (FENCE.test(line.text)) break;
    const yamlShaped =
      BLANK.test(line.text) ||
      COMMENT.test(line.text) ||
      KEY_LINE.test(line.text) ||
      CONTINUATION.test(line.text);
    if (!yamlShaped) return null;
    lines.push(line.text);
  }

  // Blank lines after the fence stay with the block, so the body starts at
  // the first line of text.
  const afterFence = pos;
  for (;;) {
    const mark = pos;
    const line = readLine();
    if (!line) break;
    if (!BLANK.test(line.text)) {
      pos = mark;
      break;
    }
  }

  return { bom, eol, lines, trailing: content.slice(afterFence, pos), length: pos };
}

function findEntry(
  lines: string[],
  key: string,
): { start: number; end: number; value: string } | null {
  for (let i = 0; i < lines.length; i++) {
    const m = KEY_LINE.exec(lines[i]);
    if (!m || m[1] !== key) continue;
    let end = i + 1;
    while (end < lines.length && CONTINUATION.test(lines[end])) end++;
    return { start: i, end, value: (m[2] ?? "").trim() };
  }
  return null;
}

export interface SplitNote {
  /** The frontmatter block with its fences and the blank lines after it; "" when the note has none. */
  block: string;
  /** Everything else. `block + body === content`, always. */
  body: string;
}

/** Split a note into its frontmatter block and body without changing a byte. */
export function splitFrontmatter(content: string): SplitNote {
  const parsed = parseBlock(content);
  if (!parsed) return { block: "", body: content };
  return { block: content.slice(0, parsed.length), body: content.slice(parsed.length) };
}

/**
 * Put a block and a body back together after the body was edited on its own
 * (the phone editor hides the block). The body comes from the editor with
 * `\n` line endings, so the block is brought to `\n` too rather than leaving
 * the file with a mix; and a block that ended the file gets the blank line
 * that has to separate it from text.
 */
export function composeNote(block: string, body: string): string {
  if (!block) return body;
  let head = block.replace(/\r\n/g, "\n");
  if (body && !head.endsWith("\n")) head += "\n\n";
  return head + body;
}

/** Inline value of a top-level key ("" for a key with only a nested value); undefined when absent. */
export function getField(content: string, key: string): string | undefined {
  const parsed = parseBlock(content);
  if (!parsed) return undefined;
  return findEntry(parsed.lines, key)?.value;
}

/**
 * Set a top-level key to `value`, or remove it with `undefined`. A key's
 * nested lines (a block list under `tags:`) are replaced along with it.
 * Creates the block when the note has none and drops it when it empties.
 * Returns `content` itself when nothing changes.
 */
export function setField(content: string, key: string, value: string | undefined): string {
  return setEntry(content, key, value === undefined ? undefined : [`${key}: ${value}`]);
}

/** `setField` with the entry's lines as they are to be written: the key line and what is nested under it. */
function setEntry(content: string, key: string, entryLines: string[] | undefined): string {
  const parsed = parseBlock(content);

  if (!parsed) {
    if (entryLines === undefined) return content;
    const bom = content.startsWith(BOM) ? BOM : "";
    const rest = content.slice(bom.length);
    const eol = rest.includes("\r\n") ? "\r\n" : "\n";
    return `${bom}---${eol}${entryLines.join(eol)}${eol}---${eol}${eol}${rest}`;
  }

  const lines = [...parsed.lines];
  const entry = findEntry(lines, key);
  const body = content.slice(parsed.length);

  if (entryLines === undefined) {
    if (!entry) return content;
    lines.splice(entry.start, entry.end - entry.start);
    if (lines.every((l) => BLANK.test(l))) return parsed.bom + body;
  } else {
    if (entry) {
      const before = lines.splice(entry.start, entry.end - entry.start, ...entryLines);
      if (before.join("\n") === entryLines.join("\n")) return content;
    } else {
      lines.push(...entryLines);
    }
  }

  const { bom, eol, trailing } = parsed;
  return `${bom}---${eol}${lines.map((l) => l + eol).join("")}---${eol}${trailing}${body}`;
}

function isTrue(value: string | undefined): boolean {
  return value !== undefined && /^true$/i.test(value);
}

export function isPinned(content: string): boolean {
  return isTrue(getField(content, "pinned"));
}

export function isArchived(content: string): boolean {
  return isTrue(getField(content, "archived"));
}

/** Turn a boolean key on (`key: true`) or off (key removed). */
export function setFlag(content: string, key: "pinned" | "archived", on: boolean): string {
  return setField(content, key, on ? "true" : undefined);
}

/**
 * Make a label safe for an inline `tags: [a, b]` list: no list or tag syntax,
 * single spaces. Returns "" when nothing usable is left.
 */
export function cleanLabel(raw: string): string {
  return raw
    .replace(/[,[\]#"':{}\r\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A `- item` line of a block list. Group 1 = up to the item, group 2 = the item. */
const LIST_ITEM = /^([ \t]*-[ \t]+)(.*)$/;

/** How the `tags:` key is written: its lines, and its entries as they stand there, quotes and all. */
function tagEntry(content: string): { lines: string[]; raw: string[]; inline: boolean } | null {
  const parsed = parseBlock(content);
  const entry = parsed && findEntry(parsed.lines, "tags");
  if (!entry) return null;
  const lines = parsed.lines.slice(entry.start, entry.end);
  if (!entry.value) {
    return { lines, raw: lines.flatMap((line) => LIST_ITEM.exec(line)?.[2] ?? []), inline: false };
  }
  // `[a,` may go on over the next lines
  const open = entry.value.startsWith("[") && !entry.value.endsWith("]");
  const value = open ? [entry.value, ...lines.slice(1)].join(" ").trim() : entry.value;
  const list = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
  return { lines, raw: list.split(",").map((item) => item.trim()), inline: true };
}

const tagName = (raw: string) => raw.trim().replace(/^["']|["']$/g, "").replace(/^#/, "").trim();

/** Tags listed in frontmatter (inline list, comma string, or block list). Body `#tags` are not included. */
export function getTags(content: string): string[] {
  return [...new Set((tagEntry(content)?.raw ?? []).map(tagName).filter(Boolean))];
}

/** True for an entry that YAML, and `getTags`, read as the text it shows: quoted, or plain. */
function isSound(raw: string): boolean {
  if (/^"[^"\\]*"$/.test(raw) || /^'[^']*'$/.test(raw)) return true;
  return !/[[\]{},"]|:(?:\s|$)|(?:^|\s)#|^(?:['&*!|>%@`?]|-(?:\s|$))/.test(raw);
}

/** A label as one entry of a list: quoted if it needs it, made safe if quotes would not do. */
function asEntry(tag: string): string {
  if (isSound(tag)) return tag;
  return /["\\,\r\n]/.test(tag) ? cleanLabel(tag) : `"${tag}"`;
}

const inlineList = (raw: string[]) =>
  `[${raw.map((item) => (isSound(item) ? item : cleanLabel(item))).filter(Boolean).join(", ")}]`;

/** Add one tag. The others stay as they are written, and so does the kind of list. */
export function addTag(content: string, tag: string): string {
  const name = tag.trim();
  if (!name || getTags(content).includes(name)) return content;
  const entry = tagEntry(content);
  const last = entry && !entry.inline ? entry.lines.filter((line) => LIST_ITEM.test(line)).pop() : undefined;
  if (entry && last) {
    const dash = LIST_ITEM.exec(last)?.[1] ?? "- ";
    return setEntry(content, "tags", [...entry.lines, `${dash}${asEntry(name)}`]);
  }
  return setField(content, "tags", inlineList([...(entry?.raw ?? []), asEntry(name)]));
}

/** Take one tag off the list. The last one takes the key with it. */
export function removeTag(content: string, tag: string): string {
  const entry = tagEntry(content);
  if (!entry || !getTags(content).includes(tag)) return content;
  const left = entry.raw.filter((raw) => tagName(raw) && tagName(raw) !== tag);
  if (left.length === 0) return setField(content, "tags", undefined);
  if (entry.inline) return setField(content, "tags", inlineList(left));
  const isTag = (line: string) => tagName(LIST_ITEM.exec(line)?.[2] ?? "") === tag;
  return setEntry(content, "tags", entry.lines.filter((line) => !isTag(line)));
}

/** Write frontmatter tags as an inline list; an empty list removes the key. */
export function setTags(content: string, tags: string[]): string {
  const cleaned = [...new Set(tags.map(cleanLabel).filter(Boolean))];
  return setField(content, "tags", cleaned.length ? `[${cleaned.join(", ")}]` : undefined);
}
