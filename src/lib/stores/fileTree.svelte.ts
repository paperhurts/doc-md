/**
 * The computer's file list (#174): which folders are open, and which files
 * and folders are selected. The rules are in `services/treeSelection.ts`; what
 * is done with the selection is the business of whoever shows the list.
 */
import { untrack } from "svelte";
import { chosenEntries, range, stillThere, toggle, withoutContents } from "../services/treeSelection";
import type { VaultEntry } from "../types";
import { vaultStore } from "./vault.svelte";

type Paths = ReadonlySet<string>;
const NONE: Paths = new Set();

class FileTreeStore {
  /** Folders whose contents are shown, by path. */
  open = $state.raw<Paths>(NONE);
  /** Never a folder and something in it: the folder stands for all of it. */
  selected = $state.raw<Paths>(NONE);
  /** The item whose name is being typed. */
  renaming = $state<string | null>(null);
  /** Where a range starts: the item that was clicked last. */
  private anchor: string | null = null;

  /** What an action applies to, in the order of the list. */
  chosen: VaultEntry[] = $derived(chosenEntries(vaultStore.tree, this.selected));

  /** Another vault: nothing of the one before is open or selected in it. */
  start() {
    vaultStore.onVaultOpening(() => this.reset());
  }

  reset() {
    this.open = NONE;
    this.selected = NONE;
    this.renaming = null;
    this.anchor = null;
  }

  /** The vault was listed: what is gone is not selected any more, and would not be if it came back. */
  follow(tree: VaultEntry[]) {
    untrack(() => (this.selected = stillThere(tree, this.selected)));
  }

  clear() {
    this.selected = NONE;
  }

  /** A plain click: only this one counts from here on. */
  visit(path: string) {
    this.clear();
    this.anchor = path;
  }

  /** Mark one item, or take it out. */
  toggle(path: string) {
    this.selected = toggle(vaultStore.tree, this.selected, path);
    this.anchor = path;
  }

  /** Everything from the item that was clicked last to this one, instead of what was selected. */
  extendTo(path: string) {
    this.anchor ??= path;
    this.selected = range(vaultStore.tree, this.open, this.anchor, path);
  }

  /** Show what is in a folder. */
  reveal(folder: string) {
    this.open = new Set([...this.open, folder]);
  }

  openOrClose(folder: string) {
    if (!this.open.has(folder)) return this.reveal(folder);
    this.open = new Set([...this.open].filter((path) => path !== folder));
    this.selected = withoutContents(vaultStore.tree, this.selected, folder);
  }
}

export const fileTreeStore = new FileTreeStore();
