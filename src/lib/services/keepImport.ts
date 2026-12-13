/**
 * Google Keep → doc-md: turn one note from a Google Takeout export into a
 * markdown note with frontmatter (#74, docs/MOBILE.md → Google Keep import).
 *
 * Pure functions, no file access: `keepImportRun.ts` reads the export and
 * writes the results. Everything the phone needs is in the note itself
 * (`pinned`, `archived`, `tags`), so an imported note behaves like one made
 * in the app.
 *
 * Takeout's format is not documented and drifts, so reading is lenient: a
 * field that is missing or of the wrong type counts as empty, and fields
 * this importer does not know are ignored. Three are ignored on purpose:
 * `color` (doc-md has themes, not note colours), `sharees` (other people's
 * e-mail addresses), and `textContentHtml` / `textHtml` (rich formatting,
 * #125).
 *
 * Nothing here may put a note's text into an error: failures are reported
 * and may be copied out of the app.
 */
import { composeNote, setField, setFlag, setTags } from "./frontmatter";
import { encodeVaultPath, markdownImageLink } from "./images";
import { sanitizeTitle, timestampName } from "./noteNames";

export interface KeepAttachment {
  /** File name inside the export folder, as the note's JSON gives it. */
  filePath: string;
  /** "" when Keep gave none. */
  mimetype: string;
}

export interface KeepListItem {
  text: string;
  checked: boolean;
}

export interface KeepLink {
  /** "" when Keep had no title for the page. */
  title: string;
  url: string;
}

/** One Keep note, reduced to what the importer uses. */
export interface KeepNote {
  /** As typed in Keep; "" for an untitled note. */
  title: string;
  /** Plain text with `\n` line endings; "" for a checklist. */
  text: string;
  items: KeepListItem[];
  labels: string[];
  pinned: boolean;
  archived: boolean;
  /** Milliseconds since the Unix epoch; 0 when Keep gave neither time. */
  created: number;
  /** When the note was last edited in Keep; same rule as `created`. */
  edited: number;
  attachments: KeepAttachment[];
  links: KeepLink[];
}

export type ParsedKeepFile =
  | { kind: "note"; note: KeepNote }
  /** In Keep's trash: not imported. */
  | { kind: "trashed" }
  | { kind: "invalid"; reason: "not valid JSON" | "not a Keep note" };

/** A file with at least one of these keys is taken for a Keep note. */
const KEEP_KEYS = [
  "title",
  "textContent",
  "listContent",
  "createdTimestampUsec",
  "userEditedTimestampUsec",
  "isTrashed",
  "attachments",
];

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function objects(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isObject) : [];
}

/** The end of the year 9999: later than any real note, and well inside what a `Date` can hold. */
const LAST_TIME_MS = 253_402_300_799_000;

/**
 * Keep's microseconds (a number, or digits as text) to milliseconds; 0 when
 * it is not a time. A value past the year 9999 is not a time either: a `Date`
 * that far out cannot be written as text, and would stop the import.
 */
function usecToMs(value: unknown): number {
  const usec = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof usec !== "number" || !Number.isFinite(usec) || usec <= 0) return 0;
  const ms = Math.floor(usec / 1000);
  return ms > LAST_TIME_MS ? 0 : ms;
}

/**
 * True for a note with nothing in it: no title, no text, no checklist item
 * with text, no attachment, no link. Keep holds a few of these (a note
 * opened and left). Imported, each would be a blank card in the grid, so the
 * import leaves them out and says how many. Labels, a pin, the archive and a
 * colour do not count: they say nothing without a note to say it about.
 */
export function isEmptyKeepNote(note: KeepNote): boolean {
  return (
    note.title.trim() === "" &&
    note.text.trim() === "" &&
    note.items.every((item) => item.text.trim() === "") &&
    note.attachments.length === 0 &&
    note.links.length === 0
  );
}

/**
 * Read the JSON of one file from `Takeout/Keep/`. The failure reasons are
 * fixed phrases: the JSON parser's own message quotes the text it choked on.
 */
export function parseKeepNote(json: string): ParsedKeepFile {
  let data: unknown;
  try {
    data = JSON.parse(json.replace(/^﻿/, ""));
  } catch {
    return { kind: "invalid", reason: "not valid JSON" };
  }
  if (!isObject(data) || !KEEP_KEYS.some((key) => key in data)) {
    return { kind: "invalid", reason: "not a Keep note" };
  }
  if (data.isTrashed === true) return { kind: "trashed" };

  const created = usecToMs(data.createdTimestampUsec);
  const edited = usecToMs(data.userEditedTimestampUsec);

  return {
    kind: "note",
    note: {
      title: text(data.title),
      text: text(data.textContent).replace(/\r\n?/g, "\n"),
      items: objects(data.listContent).map((item) => ({
        text: text(item.text),
        checked: item.isChecked === true,
      })),
      labels: objects(data.labels)
        .map((label) => text(label.name))
        .filter(Boolean),
      pinned: data.isPinned === true,
      archived: data.isArchived === true,
      // One time stands in for the other: a note with any time gets both
      created: created || edited,
      edited: edited || created,
      attachments: objects(data.attachments)
        .filter((a) => text(a.filePath) !== "")
        .map((a) => ({ filePath: text(a.filePath), mimetype: text(a.mimetype) })),
      links: objects(data.annotations)
        .filter((a) => text(a.url) !== "")
        .map((a) => ({ title: text(a.title), url: text(a.url) })),
    },
  };
}

/**
 * File-name stem for an imported note. A titled note is named after its
 * title, made legal for every file system. An untitled one gets the name the
 * app gives its own untitled notes (`YYYY-MM-DD HHmm`, here from the minute
 * the note was created in Keep), which the phone shows as "no title": the
 * card is just the text, as it was in Keep.
 */
export function keepStem(note: KeepNote): string {
  const fromTitle = sanitizeTitle(note.title);
  if (fromTitle) return fromTitle;
  return note.created ? timestampName(new Date(note.created)) : "Keep note";
}

const AUDIO_EXT = /\.(3gp|3gpp|amr|aac|m4a|mp3|ogg|oga|wav)$/i;
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|bmp|heic)$/i;

function attachmentKind(attachment: KeepAttachment): "image" | "audio" | "file" {
  const mime = attachment.mimetype.toLowerCase();
  if (mime.startsWith("image/") || (!mime && IMAGE_EXT.test(attachment.filePath))) return "image";
  if (mime.startsWith("audio/") || (!mime && AUDIO_EXT.test(attachment.filePath))) return "audio";
  return "file";
}

/** True for attachments that are embedded as pictures (the report counts them apart). */
export function isImageAttachment(attachment: KeepAttachment): boolean {
  return attachmentKind(attachment) === "image";
}

/**
 * Text for between the `[` and `]` of a markdown link, on one line. Square
 * brackets become round ones: an escaped bracket is valid markdown, but the
 * phone's cards and the editor's live preview read links with simpler rules
 * and would show the raw markdown instead of the label.
 */
function linkText(raw: string): string {
  return raw
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\[/g, "(")
    .replace(/\]/g, ")")
    .replace(/\\/g, "/");
}

const percent = (c: string) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;

/** A URL for inside `(…)`: nothing in it can end the link early. */
function linkTarget(url: string): string {
  return url.trim().replace(/[\s()<>]/g, percent);
}

/** A URL written on its own, where round brackets are harmless. */
function bareUrl(url: string): string {
  return url.trim().replace(/[\s<>]/g, percent);
}

/**
 * The markdown note for a Keep note.
 *
 * `attachmentPaths` says where each attachment ended up in the vault
 * (Keep's `filePath` → vault-relative path). An attachment that is not in
 * the map could not be copied and is left out; the run reports it.
 *
 * Body, top to bottom, as Keep lays a note out: pictures, other attachments
 * as links (audio is not embedded), the text exactly as typed, the checklist,
 * and the link previews Keep had attached as a `Links` list.
 */
export function keepToMarkdown(note: KeepNote, attachmentPaths: ReadonlyMap<string, string>): string {
  const sections: string[] = [];

  for (const attachment of note.attachments) {
    const path = attachmentPaths.get(attachment.filePath);
    if (path === undefined) continue;
    const kind = attachmentKind(attachment);
    if (kind === "image") {
      sections.push(markdownImageLink(path));
    } else {
      const label = kind === "audio" ? "Audio recording" : linkText(attachment.filePath);
      sections.push(`[${label}](${encodeVaultPath(path)})`);
    }
  }

  const typed = note.text.replace(/\s+$/, "");
  if (typed) sections.push(typed);

  if (note.items.length > 0) {
    sections.push(
      note.items
        // One item, one line: a line break inside an item would end the checklist
        .map((item) => `- [${item.checked ? "x" : " "}] ${item.text.replace(/\s+/g, " ").trim()}`.trimEnd())
        .join("\n"),
    );
  }

  if (note.links.length > 0) {
    const lines = note.links.map((link) => {
      const label = linkText(link.title);
      return label ? `- [${label}](${linkTarget(link.url)})` : `- ${bareUrl(link.url)}`;
    });
    sections.push(`## Links\n\n${lines.join("\n")}`);
  }

  const body = sections.length > 0 ? `${sections.join("\n\n")}\n` : "";

  // The block is built on an empty document and the body joined on after, so
  // a note whose own text starts with `---` can never be read as frontmatter
  let block = setTags("", note.labels);
  if (note.pinned) block = setFlag(block, "pinned", true);
  if (note.archived) block = setFlag(block, "archived", true);
  const title = note.title.trim();
  // The file name is the title; when it had to differ, the exact title is kept here
  if (title && sanitizeTitle(title) !== title) {
    block = setField(block, "title", JSON.stringify(title));
  }
  if (note.created) block = setField(block, "created", new Date(note.created).toISOString());
  if (note.edited) block = setField(block, "updated", new Date(note.edited).toISOString());
  block = setField(block, "source", "google-keep");

  return composeNote(block, body);
}
