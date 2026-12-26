/**
 * Shares from other iPhone apps (#76): turn what the iOS Share Extension
 * left in the share inbox into notes.
 *
 * The extension cannot see the notes folder. It writes one folder per share
 * (`item.json` plus the picture files) into a container it shares with the
 * app, and the app empties that inbox when it starts and when it comes to
 * the front. This file is the reading side: what an item means, what its
 * note says, and the order in which things are written.
 *
 * Pure TypeScript with every file operation behind `ShareInboxHost`, like the
 * sync engine and the Keep import: in the app the host is Rust plus the vault
 * store (`stores/shareInbox.svelte.ts`), in tests an in-memory one.
 *
 * What a run guarantees:
 *
 * - **Nothing is lost.** An item is removed only after its note is written.
 *   An item that cannot become a note (unreadable, from a newer version, a
 *   picture that cannot be made safe) is set aside and reported, not deleted.
 * - **Nothing arrives twice.** The app can be killed at any moment. The
 *   pictures are named after the item and the note is written create-only,
 *   with the same text every time, so a second attempt finds the first one's
 *   work and finishes it instead of repeating it.
 * - **A note never points at a picture that is not there.** Every picture of
 *   an item is made safe and saved before the note is written.
 * - **Pictures get the photo button's treatment.** `host.prepare` is the rule
 *   for pasted pictures (`makePictureSafe` in `photos.ts`): decided by the
 *   file's bytes, never by its name.
 * - **No shared text in the report or the log.** Problems are an item id and
 *   a fixed phrase.
 */
import { splitFrontmatter } from "./frontmatter";
import type { PlaceResult } from "./keepImportRun";
import { timestampName } from "./noteNames";
import type { SafePicture } from "./photos";
import { MAX_FILE_BYTES } from "../sync/plan";

export type { SafePicture };

/** The version of `item.json` this code reads. */
export const SHARE_ITEM_VERSION = 1;
/**
 * A picture file larger than this is not read into memory. It is sync's own
 * limit: a PNG or GIF is kept as it comes, and one that sync would leave
 * behind would be a dead link on every other device.
 */
export const MAX_SHARE_PICTURE_BYTES = MAX_FILE_BYTES;
/**
 * How many times the app may stop in the middle of an item's pictures
 * before the item is set aside. A picture that makes the page run out of
 * memory would otherwise be tried at every start, and the app would never
 * get past it.
 */
export const MAX_PICTURE_TRIES = 2;
/** A page title longer than this is treated as text, not as a link's label. */
const MAX_TITLE_LENGTH = 300;
/** How many numbered names are tried when the note's name is taken. */
const MAX_NAME_TRIES = 50;

/** One share, as the extension recorded it. The extension decides nothing. */
export interface ShareItem {
  /** The item's folder name: a UTC time and eight random hex digits. */
  id: string;
  /** When Save was tapped, in milliseconds since 1970. */
  created: number;
  /** The sheet's text box when Save was tapped. */
  text: string;
  /** What the other app had put into the box (a page title, a selection); "" when nothing. */
  sourceText: string;
  /** Plain texts the other app attached. */
  texts: string[];
  /** Addresses the other app attached, as it gave them. */
  urls: string[];
  /** File names of the pictures in the item's folder, in order. */
  pictures: string[];
}

/** Why an item cannot become a note. The wording is in `shareInboxText.ts`. */
export type ShareProblem =
  /** Not JSON, not an object, or without a time anyone can read. */
  | "unreadable"
  /** Written by a newer extension than this app knows. */
  | "version"
  /** No text, no address, no picture. */
  | "empty"
  /** It names a picture that is not in its folder, or by a name no picture has. */
  | "missing-picture"
  /** The item file, or one of its pictures, is larger than the app will read. */
  | "too-large"
  /** A picture could not be read or made safe. */
  | "picture"
  /** The app stopped `MAX_PICTURE_TRIES` times while its pictures were being made safe. */
  | "stuck";

const isText = (value: unknown): value is string => typeof value === "string";
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter(isText) : []);

/** The time an id starts with (`20261222T154501123Z-…`), or null. */
function timeOfId(id: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z-/.exec(id);
  if (!m) return null;
  const [year, month, day, hour, minute, second, ms] = m.slice(1).map(Number);
  const time = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  return isSaneTime(time) ? time : null;
}

/** Between 2000 and 9999: a time a file can carry on every platform. */
function isSaneTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 946_684_800_000 && value <= 253_402_300_799_000;
}

/** A plain file name: no folder in it, not hidden, not the item's own JSON. */
function isPictureName(name: string): boolean {
  return name.length > 0 && name.length <= 100 && !/[/\\\u0000-\u001f]/.test(name) && !name.startsWith(".") && name !== "item.json";
}

/**
 * Read one `item.json`. Lenient where nothing is lost by it (a missing or
 * mistyped field is empty, unknown fields are ignored), strict about what
 * the rest depends on: the version, and a time, without which a second
 * attempt at the same item would name its note differently.
 *
 * `id` is the folder's name as the backend listed it; the id inside the file
 * is not used.
 */
export function parseShareItem(id: string, json: string): ShareItem | ShareProblem {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return "unreadable";
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "unreadable";
  const fields = raw as Record<string, unknown>;
  if (fields.version !== SHARE_ITEM_VERSION) {
    return typeof fields.version === "number" && fields.version > SHARE_ITEM_VERSION ? "version" : "unreadable";
  }
  const created = isSaneTime(fields.created) ? Math.trunc(fields.created) : timeOfId(id);
  if (created === null) return "unreadable";

  const pictures = texts(fields.pictures);
  if (!pictures.every(isPictureName) || new Set(pictures).size !== pictures.length) return "missing-picture";

  const item: ShareItem = {
    id,
    created,
    text: isText(fields.text) ? fields.text : "",
    sourceText: isText(fields.sourceText) ? fields.sourceText : "",
    texts: texts(fields.texts),
    urls: texts(fields.urls),
    pictures,
  };
  return shareParagraphs(item).length === 0 && pictures.length === 0 ? "empty" : item;
}

/** Characters that end or bend the markdown an address sits in, as the URL standard would encode them. */
const ADDRESS_ESCAPES: Record<string, string> = {
  "(": "%28",
  ")": "%29",
  "[": "%5B",
  "]": "%5D",
  "`": "%60",
  "\\": "%5C",
};

/**
 * An address as it goes into a note, or null when it is not a web address.
 * Only an attached `http` or `https` address ever becomes a link. It is
 * written the way the URL standard spells it (spaces and `<>` encoded), with
 * brackets, backticks and backslashes encoded as well, so that it cannot end
 * the markdown it sits in. A server reads the encoded form the same way.
 */
export function webAddress(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const href = url.href.replace(/[()[\]`\\]/g, (char) => ADDRESS_ESCAPES[char]);
  return /[\s<>]/.test(href) ? null : href;
}

/**
 * A page title as a link's label: one line, and nothing in it that markdown
 * would read as its own. Square brackets become round ones (a label is a
 * name for the page, not its exact text; and the phone's cards read links
 * with a simple pattern). Angle brackets and backticks are escaped: an
 * address in angle brackets or a pair of backticks binds more tightly than
 * the label's own brackets, and would break the link apart or put a second
 * one inside it.
 */
function linkLabel(title: string): string {
  return title
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\[/g, "(")
    .replace(/\]/g, ")")
    .replace(/[\\<>`]/g, "\\$&");
}

/**
 * Text shown exactly as it is, never read as markdown and never linked: an
 * inline code span, fenced with more backticks than the text holds.
 */
function literal(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  // A loop, not `Math.max(...runs)`: the text is whatever another app sent,
  // and a call cannot take a few hundred thousand arguments
  let longest = 0;
  for (const run of flat.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = "`".repeat(longest + 1);
  const pad = flat.startsWith("`") || flat.endsWith("`") ? " " : "";
  return `${fence}${pad}${flat}${pad}${fence}`;
}

/**
 * A shared text as it goes into a note: without U+FFFC, which iOS leaves in a
 * text where a picture or a button stood (#271). It stands for something that
 * was not shared, and shows as nothing or as a small box.
 */
const withoutPlaceholders = (text: string) => text.replace(/\uFFFC/g, "").trim();

/**
 * A text without what nobody can see: equal for two copies of one text that
 * came by different ways. The sheet's text box, for one, drops placeholders
 * that the attachment still has (#271). Only for comparing: a note gets the
 * text itself. Anything that shows (a word, an indent, an empty line) counts.
 *
 * The text is whatever another app sent, so every step takes time in
 * proportion to its length. Two that do not, on a very long run of spaces or
 * of accents: `/\s+$/gm` and `normalize("NFC")`.
 */
function asSeen(text: string): string {
  return withoutPlaceholders(text)
    .replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n")
    .replace(/[\u200B\u2060\uFEFF]/g, "")
    .replace(/\u00A0/g, " ")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}

/**
 * What the box already held when the sheet opened, as `asSeen` gives it: its
 * whole text, and each attached text that stands in it. Several stand in it one under the other
 * (`showAttachedText` in the extension), so the box is read from its start,
 * text by text; one that is not at the next place was not in it.
 */
function textsInBox(source: string, attached: string[]): string[] {
  const box = asSeen(source);
  const found = [box];
  let at = 0;
  for (const text of attached.map(asSeen)) {
    const end = at + text.length;
    // To the end of a line: "First" is not in a box that says "First text"
    if (!text || !box.startsWith(text, at) || (end < box.length && box[end] !== "\n")) continue;
    found.push(text);
    at = end;
    while (at < box.length && /\s/.test(box[at])) at++;
  }
  return found;
}

/** The paragraphs of an item's note, without its pictures. */
function shareParagraphs(item: ShareItem): string[] {
  const own = withoutPlaceholders(item.text);
  const source = withoutPlaceholders(item.sourceText);
  const links: string[] = [];
  const notLinks: string[] = [];
  for (const raw of item.urls) {
    const address = webAddress(raw);
    if (address) {
      if (!links.includes(address)) links.push(address);
    } else if (raw.trim()) {
      notLinks.push(raw.trim());
    }
  }

  // What the other app put into the box is the page's title when there is
  // one page to name: one link, one line
  const title =
    links.length === 1 && source && !source.includes("\n") && source.length <= MAX_TITLE_LENGTH && !webAddress(source)
      ? source
      : "";

  const paragraphs: string[] = [];
  // The box, the title and an attachment often hold the same words: once is enough
  const seen = new Set(["", asSeen(title)]);
  const add = (raw: string) => {
    const text = withoutPlaceholders(raw);
    const key = asSeen(text);
    // The address as it came, not the key: the links were made from that, too
    if (seen.has(key) || links.includes(webAddress(text) ?? "")) return;
    seen.add(key);
    paragraphs.push(text);
  };
  add(own);
  // An attached text that the box started with was there to be edited
  for (const text of textsInBox(source, item.texts)) seen.add(text);
  for (const text of item.texts) add(text);
  // An attached address that is not a web address is shown, never linked
  for (const address of notLinks) {
    const shown = literal(address);
    if (!paragraphs.includes(shown)) paragraphs.push(shown);
  }
  // A link with no title stands in angle brackets: whatever the address
  // holds (`_`, `*`, `~`), it is read as an address and nothing else
  for (const link of links) paragraphs.push(title ? `[${linkLabel(title)}](${link})` : `<${link}>`);
  return paragraphs;
}

/**
 * The text of an item's note: what was typed, then what was attached, then
 * the links, then the pictures. Shared text goes in as it was: markdown in
 * it stays markdown, exactly as if it had been pasted into a note. What is
 * built here around it (a link from an attached address, its label) cannot
 * be bent by what was shared.
 *
 * `pictureLinks` is the markdown of each picture, in order. The same input
 * always gives the same text; a second attempt at an item relies on that.
 */
export function shareNoteText(item: ShareItem, pictureLinks: string[]): string {
  const body = [...shareParagraphs(item), ...pictureLinks].join("\n\n") + "\n";
  // Shared text that happens to start like a settings block must stay text:
  // read as frontmatter it would pin, archive or tag the note, and the phone
  // would hide it
  return splitFrontmatter(body).block ? `\n${body}` : body;
}

/** The file name (without `.md`) of an item's note: the name of an untitled note written at that time. */
export function shareNoteStem(item: ShareItem): string {
  return timestampName(new Date(item.created));
}

/** The file name of an item's `n`th picture (from 1). Named after the item, so a second attempt writes the same files. */
export function sharePictureName(item: ShareItem, n: number, ext: string): string {
  return `shared-${item.id}-${n}.${ext}`;
}

/** A file in an item's folder, beside `item.json`. */
export interface ShareFile {
  name: string;
  size: number;
}

/** File access for a run. */
export interface ShareInboxHost {
  /** The ids of the items that are waiting, oldest first. */
  list(): Promise<string[]>;
  /**
   * One item's `item.json` and the other files of its folder. `tooLarge`:
   * the item file is larger than the backend reads, and `json` is empty.
   * Rejects when the item cannot be read just now.
   */
  read(id: string): Promise<{ json: string; files: ShareFile[]; tooLarge?: boolean }>;
  /** The bytes of one picture file of an item. */
  picture(id: string, name: string): Promise<Uint8Array>;
  /** Make a picture safe to keep. Rejects when it cannot be. */
  prepare(bytes: Uint8Array): Promise<SafePicture>;
  /**
   * Save a picture under exactly `name` in the attachment folder, replacing a
   * file of that name (it can only be this item's own, from an attempt that
   * was cut short). Resolves to the markdown that shows it.
   */
  savePicture(name: string, picture: SafePicture): Promise<string>;
  /** Write a new note named `stem` in the quick-notes folder, if nothing has that name. `modified`: ms. */
  writeNote(stem: string, text: string, modified: number): Promise<PlaceResult>;
  /** The item's note is written: remove the item. */
  done(id: string): Promise<void>;
  /** The item cannot become a note: move it out of the inbox, and keep it. */
  setAside(id: string): Promise<void>;
  /**
   * How many tries at this item's pictures began and never ended: the app
   * stopped in the middle. Kept where it survives the app (not in memory).
   */
  attempts(id: string): number;
  /** A try at this item's pictures begins. */
  beginAttempt(id: string): void;
  /** The try has ended, however it ended. */
  endAttempt(id: string): void;
}

export interface SetAside {
  id: string;
  problem: ShareProblem;
}

export interface DrainReport {
  /** Notes this run wrote, or found already written by a run that was cut short. */
  imported: number;
  /** Items that cannot become notes. Each was moved out of the inbox and kept. */
  setAside: SetAside[];
  /** Items still in the inbox, because something could not be read or written just now. */
  left: number;
  /** True when the run ended before the last item: a write into the notes folder failed. */
  stopped: boolean;
}

/** A write into the notes folder failed: the next item would fail the same way. */
class VaultWriteError extends Error {
  constructor(readonly cause: unknown) {
    super("A write into the notes folder failed");
    this.name = "VaultWriteError";
  }
}

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What became of one item. */
type Outcome = "imported" | "left" | ShareProblem;

/**
 * Make every picture of an item safe, in memory, before anything is
 * written: the slow part comes first, and a picture that cannot be used
 * costs no half-made note.
 */
async function preparePictures(
  host: ShareInboxHost,
  item: ShareItem,
  files: ShareFile[],
): Promise<SafePicture[] | Outcome> {
  const pictures: SafePicture[] = [];
  for (const name of item.pictures) {
    const file = files.find((f) => f.name === name);
    if (!file) return "missing-picture";
    if (file.size > MAX_SHARE_PICTURE_BYTES) return "too-large";
    let bytes: Uint8Array;
    try {
      bytes = await host.picture(item.id, name);
    } catch (e) {
      console.error(`[share] ${item.id}: a picture could not be read just now:`, describe(e));
      return "left";
    }
    try {
      pictures.push(await host.prepare(bytes));
    } catch (e) {
      console.error(`[share] ${item.id}: a picture could not be made safe:`, describe(e));
      return "picture";
    }
  }
  return pictures;
}

/** Save an item's pictures, write its note, and only then remove the item. */
async function writeItem(host: ShareInboxHost, item: ShareItem, pictures: SafePicture[]): Promise<Outcome> {
  try {
    const links: string[] = [];
    for (const [i, picture] of pictures.entries()) {
      links.push(await host.savePicture(sharePictureName(item, i + 1, picture.ext), picture));
    }
    const text = shareNoteText(item, links);
    const stem = shareNoteStem(item);
    let placed: PlaceResult = "taken";
    for (let n = 1; placed === "taken" && n <= MAX_NAME_TRIES; n++) {
      placed = await host.writeNote(n === 1 ? stem : `${stem} ${n}`, text, item.created);
    }
    if (placed === "taken") throw new Error("No free name for the note");
  } catch (e) {
    throw new VaultWriteError(e);
  }

  try {
    await host.done(item.id);
  } catch (e) {
    // The note is written. The next run finds it ("same") and removes the item then
    console.error(`[share] ${item.id}: its note is written, but the item could not be removed:`, describe(e));
  }
  return "imported";
}

/**
 * Read an item and work out everything about its note that depends only on
 * the item: that it parses, its name, its text. Whatever goes wrong here is
 * the item's own doing (it is what another app sent), so the item is
 * unreadable and set aside. Left to escape, one odd item would end this run
 * and every later one at the same place.
 */
function workOut(id: string, json: string): ShareItem | ShareProblem {
  try {
    const item = parseShareItem(id, json);
    if (typeof item === "string") return item;
    shareNoteStem(item);
    // With stand-ins for the picture links, which are the app's own strings
    shareNoteText(item, item.pictures.map(() => "![](x)"));
    return item;
  } catch (e) {
    // The error's kind only: its message could quote what was shared
    console.error(`[share] ${id}: could not be worked out (${e instanceof Error ? e.name : "error"})`);
    return "unreadable";
  }
}

async function importItem(host: ShareInboxHost, id: string): Promise<Outcome> {
  let stored: { json: string; files: ShareFile[]; tooLarge?: boolean };
  try {
    stored = await host.read(id);
  } catch (e) {
    console.error(`[share] ${id}: could not be read just now:`, describe(e));
    return "left";
  }
  if (stored.tooLarge) return "too-large";
  const item = workOut(id, stored.json);
  if (typeof item === "string") return item;
  if (item.pictures.length === 0) return writeItem(host, item, []);

  // Pictures are what can stop the app (a huge one, decoded): count the
  // tries that never came back, and give up on the item before the app does
  if (host.attempts(id) >= MAX_PICTURE_TRIES) {
    host.endAttempt(id);
    return "stuck";
  }
  host.beginAttempt(id);
  try {
    const pictures = await preparePictures(host, item, stored.files);
    return Array.isArray(pictures) ? await writeItem(host, item, pictures) : pictures;
  } finally {
    host.endAttempt(id);
  }
}

/**
 * Turn every waiting item into a note, oldest first. Never rejects for an
 * item's sake: what could not be done is in the report, and still in the
 * inbox or set aside. Rejects only when the inbox itself cannot be listed.
 *
 * One run at a time: the caller makes sure of that.
 */
export async function drainShareInbox(host: ShareInboxHost): Promise<DrainReport> {
  const report: DrainReport = { imported: 0, setAside: [], left: 0, stopped: false };
  const ids = await host.list();
  for (const [i, id] of ids.entries()) {
    let outcome: Outcome;
    try {
      outcome = await importItem(host, id);
    } catch (e) {
      if (!(e instanceof VaultWriteError)) throw e;
      console.error(`[share] ${id}: stopped, nothing removed:`, describe(e.cause));
      report.left += ids.length - i;
      report.stopped = true;
      break;
    }
    if (outcome === "imported") {
      report.imported++;
    } else if (outcome === "left") {
      report.left++;
    } else {
      try {
        await host.setAside(id);
        report.setAside.push({ id, problem: outcome });
      } catch (e) {
        console.error(`[share] ${id}: could not be set aside:`, describe(e));
        report.left++;
      }
    }
  }
  return report;
}
