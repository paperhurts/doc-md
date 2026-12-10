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
  const parsed = parseBlock(content);

  if (!parsed) {
    if (value === undefined) return content;
    const bom = content.startsWith(BOM) ? BOM : "";
    const rest = content.slice(bom.length);
    const eol = rest.includes("\r\n") ? "\r\n" : "\n";
    return `${bom}---${eol}${key}: ${value}${eol}---${eol}${eol}${rest}`;
  }

  const lines = [...parsed.lines];
  const entry = findEntry(lines, key);
  const body = content.slice(parsed.length);

  if (value === undefined) {
    if (!entry) return content;
    lines.splice(entry.start, entry.end - entry.start);
    if (lines.every((l) => BLANK.test(l))) return parsed.bom + body;
  } else {
    const line = `${key}: ${value}`;
    if (entry) {
      if (entry.end - entry.start === 1 && lines[entry.start] === line) return content;
      lines.splice(entry.start, entry.end - entry.start, line);
    } else {
      lines.push(line);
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

/** Tags listed in frontmatter (inline list, comma string, or block list). Body `#tags` are not included. */
export function getTags(content: string): string[] {
  const parsed = parseBlock(content);
  if (!parsed) return [];
  const entry = findEntry(parsed.lines, "tags");
  if (!entry) return [];

  let raw: string[];
  if (entry.value) {
    const v = entry.value;
    raw = (v.startsWith("[") && v.endsWith("]") ? v.slice(1, -1) : v).split(",");
  } else {
    raw = parsed.lines
      .slice(entry.start + 1, entry.end)
      .map((l) => /^[ \t]*-[ \t]+(.*)$/.exec(l)?.[1] ?? "");
  }
  const tags = raw.map((t) => t.trim().replace(/^["']|["']$/g, "").replace(/^#/, "").trim());
  return [...new Set(tags.filter(Boolean))];
}

/** Write frontmatter tags as an inline list; an empty list removes the key. */
export function setTags(content: string, tags: string[]): string {
  const cleaned = [...new Set(tags.map(cleanLabel).filter(Boolean))];
  return setField(content, "tags", cleaned.length ? `[${cleaned.join(", ")}]` : undefined);
}
