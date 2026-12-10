/**
 * What the phone's home grid is showing: all notes, the archive, one label,
 * or one folder. Pure, so the filtering rules are unit-tested.
 */
import type { NoteCard } from "../services/noteCards";
import { pathKey } from "../services/paths";

export type HomeFilter =
  | { kind: "notes" }
  | { kind: "archive" }
  | { kind: "label"; tag: string }
  | { kind: "folder"; path: string; name: string };

export const ALL_NOTES: HomeFilter = { kind: "notes" };

/** True when `path` is inside the folder `dir`, at any depth. */
export function isInFolder(path: string, dir: string): boolean {
  return pathKey(path).startsWith(`${pathKey(dir)}/`);
}

export interface FilterOptions {
  /** Absolute path of the templates folder: its notes are not notes to browse. */
  templateDir?: string;
  /**
   * Paths matching the search box, best first, or null when it is empty. A
   * search from the main view also looks in the archive: a note you put away
   * is exactly what you go looking for.
   */
  searchHits?: string[] | null;
}

/** The cards a filter shows, in display order. `cards` must already be sorted newest first. */
export function filterCards(
  cards: NoteCard[],
  filter: HomeFilter,
  { templateDir, searchHits = null }: FilterOptions = {},
): NoteCard[] {
  const searching = searchHits !== null;
  let list = cards.filter((card) => {
    if (filter.kind === "archive") return card.archived;
    if (card.archived && !(searching && filter.kind === "notes")) return false;
    if (filter.kind === "label") return card.tags.includes(filter.tag);
    if (filter.kind === "folder") return isInFolder(card.path, filter.path);
    return true;
  });

  // Templates only show when their own folder is opened from the drawer
  if (templateDir && filter.kind !== "folder") {
    list = list.filter((card) => !isInFolder(card.path, templateDir));
  }

  if (searching) {
    const rank = new Map(searchHits.map((path, i) => [path, i]));
    list = list
      .filter((card) => rank.has(card.path))
      .sort((a, b) => rank.get(a.path)! - rank.get(b.path)!);
  }
  return list;
}

/** Labels on a set of cards with how many notes carry each, most used first. */
export function countLabels(cards: NoteCard[]): { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const card of cards) {
    for (const tag of card.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** Heading for the current view; "" for the plain all-notes view. */
export function filterTitle(filter: HomeFilter): string {
  switch (filter.kind) {
    case "archive":
      return "Archive";
    case "label":
      return filter.tag;
    case "folder":
      return filter.name;
    default:
      return "";
  }
}
