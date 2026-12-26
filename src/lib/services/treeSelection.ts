/**
 * Selecting several files and folders in the computer's file list (#174):
 * which items an action applies to. Pure, so the rules are unit-tested.
 *
 * The rule behind all of it: **what goes is always marked.** A selected
 * folder marks everything in it, and nothing is ever selected that the user
 * did not see: a range takes a folder only if it covers all of it, and
 * closing a folder takes its contents out of the selection.
 *
 * A selection is a set of paths, exactly as the tree spells them. It never
 * holds a folder and something in it: `mark` and `toggle` see to that.
 */
import type { VaultEntry } from "../types";
import { collectFiles, isPicture } from "./vaultTree";
import { toRelative } from "./paths";

type Paths = ReadonlySet<string>;

/**
 * What a click on an item means. ⌘-click (Ctrl-click where there is no ⌘)
 * adds or removes one, Shift-click takes a range. On a Mac, Ctrl-click is a
 * right-click, and the menu it opens is all it does.
 */
export function clickMeaning(
  e: Pick<MouseEvent, "metaKey" | "ctrlKey" | "shiftKey">,
  apple: boolean,
): "open" | "toggle" | "range" | "nothing" {
  if (apple && e.ctrlKey) return "nothing";
  if (e.shiftKey) return "range";
  return (apple ? e.metaKey : e.ctrlKey) ? "toggle" : "open";
}

/** The items from the top of the tree down to `path`, itself last; [] if it is not there. */
function wayTo(tree: VaultEntry[], path: string): VaultEntry[] {
  for (const entry of tree) {
    if (entry.path === path) return [entry];
    const below = entry.is_dir ? wayTo(entry.children ?? [], path) : [];
    if (below.length > 0) return [entry, ...below];
  }
  return [];
}

/** The selected items, in the order of the list. What is not in the tree any more is left out. */
export function chosenEntries(tree: VaultEntry[], selected: Paths): VaultEntry[] {
  if (selected.size === 0) return [];
  return tree.flatMap((entry) =>
    selected.has(entry.path) ? [entry] : chosenEntries(entry.children ?? [], selected),
  );
}

/** `paths` as a selection: a folder stands for everything in it. */
function mark(tree: VaultEntry[], paths: Paths): Set<string> {
  return new Set(chosenEntries(tree, paths).map((entry) => entry.path));
}

/** Every item in `entries`, at any depth. */
function everythingIn(entries: VaultEntry[]): VaultEntry[] {
  return entries.flatMap((entry) => [entry, ...everythingIn(entry.children ?? [])]);
}

/**
 * Mark one item, or take it out. If it is marked because its folder is
 * selected, the folder is not selected any more, and all else in it still is.
 */
export function toggle(tree: VaultEntry[], selected: Paths, path: string): Set<string> {
  const way = wayTo(tree, path);
  const from = way.findIndex((entry) => selected.has(entry.path));
  if (from === -1) return mark(tree, new Set([...selected, path]));
  const next = new Set(selected);
  for (let i = from; i < way.length; i++) {
    next.delete(way[i].path);
    const kept = way[i + 1];
    if (kept) for (const entry of way[i].children ?? []) next.add(entry.path);
  }
  return next;
}

/** The items as the list shows them, from top to bottom: what is in a folder only if that is open. */
function visible(tree: VaultEntry[], open: Paths): VaultEntry[] {
  return tree.flatMap((entry) => [
    entry,
    ...(entry.is_dir && open.has(entry.path) ? visible(entry.children ?? [], open) : []),
  ]);
}

/**
 * Everything the list shows from one item to another. An open folder is taken
 * only if all that is shown of it is in the range: a range that ends in the
 * middle of it means the files it passed, not the ones after that. A closed
 * folder is one row and goes whole.
 */
export function range(tree: VaultEntry[], open: Paths, from: string, to: string): Set<string> {
  const rows = visible(tree, open);
  const [a, b] = [from, to].map((path) => rows.findIndex((entry) => entry.path === path));
  if (b === -1) return new Set();
  if (a === -1) return new Set([to]);
  const passed = new Set(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((entry) => entry.path));
  const whole = (entry: VaultEntry): boolean =>
    passed.has(entry.path) && (!open.has(entry.path) || (entry.children ?? []).every(whole));
  const take = (entries: VaultEntry[]): string[] =>
    entries.flatMap((entry) => {
      if (whole(entry)) return [entry.path];
      return entry.is_dir && open.has(entry.path) ? take(entry.children ?? []) : [];
    });
  return new Set(take(tree));
}

/** A folder was closed: what was selected in it cannot be seen any more, and is not selected. */
export function withoutContents(tree: VaultEntry[], selected: Paths, folder: string): Set<string> {
  const [closed] = wayTo(tree, folder).slice(-1);
  const inside = everythingIn(closed?.children ?? []);
  const next = new Set(selected);
  for (const entry of inside) next.delete(entry.path);
  return next;
}

/** The selection without what has gone from the vault; the same one if nothing has. */
export function stillThere(tree: VaultEntry[], selected: Paths): Paths {
  const now = mark(tree, selected);
  return now.size === selected.size ? selected : now;
}

/** True for a folder that goes with everything in it. What a link leads to stays. */
export const isRealFolder = (entry: VaultEntry) => entry.is_dir && !entry.is_link;

/** How many files go with `entries`: those in the folders, the files themselves, and links as one each. */
export function countFiles(entries: VaultEntry[]): number {
  return entries.reduce((sum, entry) => sum + (isRealFolder(entry) ? countFiles(entry.children ?? []) : 1), 0);
}

/** True if a picture is among `entries`, or in one of the folders. */
export function hasPictures(entries: VaultEntry[]): boolean {
  return collectFiles(entries).some(isPicture);
}

/** A folder to move something to. */
export interface MoveTarget {
  path: string;
  /** Vault-relative, `/`-separated; "" for the top of the vault. */
  folder: string;
}

/**
 * Where `entries` can go: the top of the vault and every folder, but not a
 * folder that is being moved, or one inside it, and not where all of them are
 * already.
 */
export function moveTargets(tree: VaultEntry[], vaultPath: string, entries: VaultEntry[]): MoveTarget[] {
  const moving = new Set(entries.map((entry) => entry.path));
  const folders = (level: VaultEntry[]): VaultEntry[] =>
    level.filter((entry) => entry.is_dir && !moving.has(entry.path))
      .flatMap((entry) => [entry, ...folders(entry.children ?? [])]);
  const isHome = (children: VaultEntry[]) => {
    const here = new Set(children.map((entry) => entry.path));
    return entries.every((entry) => here.has(entry.path));
  };
  return [
    ...(isHome(tree) ? [] : [{ path: vaultPath, folder: "" }]),
    ...folders(tree)
      .filter((entry) => !isHome(entry.children ?? []))
      .map((entry) => ({ path: entry.path, folder: toRelative(vaultPath, entry.path) ?? entry.name })),
  ];
}

/** The folders whose path has every word that was typed, in any case. Only the top has no name to type. */
export function matchingTargets(targets: MoveTarget[], typed: string): MoveTarget[] {
  const plain = (text: string) => text.normalize("NFC").toLowerCase();
  const words = plain(typed).split(/\s+/).filter(Boolean);
  return targets.filter(({ folder }) => words.every((word) => plain(folder).includes(word)));
}
