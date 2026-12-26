/**
 * Selecting several notes on the phone's home grid (#174): which notes an
 * action applies to, and what it does to them. Pure, so the rules are
 * unit-tested.
 *
 * The rule behind all of it: **only notes the view shows are ever acted on.**
 * The view does not change while selecting (search, labels and the menu are
 * switched off), and a note that leaves it by itself, because another device
 * deleted or archived it, leaves the selection too.
 */
import type { NoteCard } from "../services/noteCards";
import { addTag, cleanLabel, getTags, removeTag } from "../services/frontmatter";
import { parseNote } from "../services/parser";

/** `selected` with `path` added, or taken away if it was in. */
export function toggled(selected: ReadonlySet<string>, path: string): Set<string> {
  const next = new Set(selected);
  if (!next.delete(path)) next.add(path);
  return next;
}

/** The selected notes, in the order of the view. */
export function chosenCards(visible: NoteCard[], selected: ReadonlySet<string>): NoteCard[] {
  return visible.filter((card) => selected.has(card.path));
}

/**
 * What the "Select all" button does next, and what it says ("" when all are
 * selected already).
 *
 * A search also lists near matches: a word with one letter off, or a note
 * with only one of two words. Someone who types a word and deletes "all"
 * means the notes with that word. So in a search (`isMatch` given) the first
 * tap takes the notes that really have it, and the near matches need a
 * second tap on a button that says how many they are.
 */
export function selectAllStep(
  visible: NoteCard[],
  selected: ReadonlySet<string>,
  isMatch: ((card: NoteCard) => boolean) | null,
): { next: Set<string>; label: string } {
  const open = visible.filter((card) => !selected.has(card.path));
  if (open.length === 0) return { next: new Set(selected), label: "" };
  const matches = isMatch ? open.filter(isMatch) : open;
  const step = matches.length > 0 ? matches : open;
  return {
    next: new Set([...selected, ...step.map((card) => card.path)]),
    label:
      matches.length > 0 ? "Select all" : `Add ${open.length} near ${open.length === 1 ? "match" : "matches"}`,
  };
}

/** True when `text` has every word of `query`, in any case; a word may be part of a longer one. */
export function containsAllWords(text: string, query: string): boolean {
  const plain = (s: string) => s.normalize("NFC").toLowerCase();
  const haystack = plain(text);
  return plain(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

/** Pin them (true) or unpin them: only when every one is pinned already. */
export function shouldPin(cards: NoteCard[]): boolean {
  return !cards.every((card) => card.pinned);
}

/** Archive them (true) or take them out: only when every one is archived already. */
export function shouldArchive(cards: NoteCard[]): boolean {
  return !cards.every((card) => card.archived);
}

// ------------------------------------------------------------------- labels

export interface LabelChoice {
  tag: string;
  /** How many of the notes have it, in their label list or as a `#tag` in the text. */
  state: "all" | "some" | "none";
  /** Only in the text of every note: it belongs to the text and cannot be switched here. */
  fixed: boolean;
}

/** The labels to offer for `notes`: every label of the vault and the notes' own; the fixed ones last. */
export function labelChoices(notes: { path: string; content: string }[], vaultTags: string[]): LabelChoice[] {
  const own = new Map<string, number>();
  const any = new Map<string, number>();
  const count = (map: Map<string, number>, tag: string) => map.set(tag, (map.get(tag) ?? 0) + 1);
  for (const { path, content } of notes) {
    const listed = getTags(content);
    for (const tag of listed) count(own, tag);
    for (const tag of new Set([...listed, ...parseNote(content, path).tags])) count(any, tag);
  }
  return [...new Set([...vaultTags, ...any.keys()])]
    .map((tag): LabelChoice => {
      const have = any.get(tag) ?? 0;
      const all = notes.length > 0 && have === notes.length;
      return { tag, state: all ? "all" : have > 0 ? "some" : "none", fixed: all && !own.has(tag) };
    })
    .sort((a, b) => Number(a.fixed) - Number(b.fixed) || a.tag.localeCompare(b.tag));
}

/** A label as it is compared with what somebody types: no `#` in front, no capitals, single spaces. */
const labelKey = (text: string) => text.trim().replace(/^#/, "").replace(/\s+/g, " ").trim().normalize("NFC").toLowerCase();

/** The labels that contain what was typed, those that start with it first; all of them if nothing was (#273). */
export function matchingLabels(labels: LabelChoice[], typed: string): LabelChoice[] {
  const wanted = labelKey(typed);
  if (!wanted) return labels;
  const starts: LabelChoice[] = [];
  const contain: LabelChoice[] = [];
  for (const label of labels) {
    const at = labelKey(label.tag).indexOf(wanted);
    if (at >= 0) (at === 0 ? starts : contain).push(label);
  }
  return [...starts, ...contain];
}

/**
 * The label to give the notes for what was typed: the one that is there, if it
 * differs only in capitals or a `#` in front, or else a new one. Two labels
 * `Work` and `work` would look like one (#273). "" if no label can be made of it.
 */
export function labelToAdd(labels: LabelChoice[], typed: string): string {
  const cleaned = cleanLabel(typed);
  if (labels.some(({ tag }) => tag === cleaned)) return cleaned;
  const keys = [labelKey(typed), labelKey(cleaned)];
  return labels.find(({ tag }) => keys.includes(labelKey(tag)))?.tag ?? cleaned;
}

/** The note with the label; unchanged if it has it, in its list or in its text. */
export function addLabel(content: string, tag: string): string {
  return parseNote(content, "").tags.includes(tag) ? content : addTag(content, tag);
}

/** The note without the label in its list. A `#tag` in the text stays: that is the note's text. */
export function removeLabel(content: string, tag: string): string {
  return removeTag(content, tag);
}
