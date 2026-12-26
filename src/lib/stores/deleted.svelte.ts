/**
 * Recently deleted on the phone (#174): the Undo offered right after a
 * delete, and the list behind the menu. The notes are kept by the backend
 * (`src-tauri/src/deleted.rs`); moving them in and out of the vault is the
 * vault store's business, because it goes through the write queue.
 */
import { deletedExpire, deletedList, deletedRemove } from "../services/tauri";
import { failedText } from "../services/deleted";
import type { DeletedNote } from "../types";
import { dialogStore } from "./dialogs.svelte";
import { vaultStore } from "./vault.svelte";

/** How long the Undo button stays. After that the notes are in the list. */
export const UNDO_MS = 10_000;

class DeletedStore {
  /** Entries the last delete made: what Undo puts back. */
  private undoable = $state<string[]>([]);
  /** The list, the last deleted first; null until it has been read. */
  notes = $state<DeletedNote[] | null>(null);
  /** The list could not be read. Not the same as an empty one. */
  unreadable = $state(false);

  private timer: ReturnType<typeof setTimeout> | undefined;
  private expiring: Promise<void> = Promise.resolve();

  /** How many notes Undo would put back; 0: nothing to offer. */
  get undoCount(): number {
    return this.undoable.length;
  }

  /** Clear out what has been kept for 30 days whenever a vault has been opened. */
  start() {
    vaultStore.onVaultReady(() => {
      this.expiring = this.expire();
    });
  }

  private async expire() {
    try {
      const count = await deletedExpire();
      if (count > 0) console.log("[deleted] kept for 30 days, now deleted for good:", count);
    } catch (e) {
      console.error("[deleted] clearing out failed:", e);
    }
  }

  /** Delete notes, with Undo. Resolves to the paths that could not be deleted. */
  async deleteNotes(paths: string[]): Promise<string[]> {
    const { ids, failed } = await vaultStore.deleteNotes(paths);
    if (ids.length > 0) {
      this.undoable = ids;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.dismissUndo(), UNDO_MS);
    }
    return failed;
  }

  dismissUndo() {
    clearTimeout(this.timer);
    this.undoable = [];
  }

  /** Put back what the last delete took. */
  async undo() {
    const ids = [...this.undoable];
    this.dismissUndo();
    if (ids.length > 0) await this.putBack(ids);
  }

  /** Read the list. */
  async load() {
    try {
      this.notes = await deletedList();
      this.unreadable = false;
    } catch (e) {
      console.error("[deleted] the list could not be read:", e);
      this.notes = null;
      this.unreadable = true;
    }
  }

  /** Put notes back into the vault, and say so if one could not be. */
  async putBack(ids: string[]) {
    const { failed } = await vaultStore.restoreNotes(ids);
    this.forget(ids.filter((id) => !failed.includes(id)));
    if (this.notes) await this.load();
    if (failed.length > 0) await dialogStore.alert(failedText("putBack", failed.length));
  }

  /** Delete notes for good. The caller has asked; there is no way back. */
  async removeForGood(ids: string[]) {
    let gone = 0;
    try {
      gone = await deletedRemove(ids);
    } catch (e) {
      console.error("[deleted] deleting for good failed:", e);
    }
    await this.load();
    // Undo must not offer what is gone; the list says what is left
    const left = new Set(this.notes?.map((note) => note.id));
    this.forget(ids.filter((id) => !left.has(id)));
    // One that was gone already (its 30 days were over) is no failure
    const stuck = this.notes ? ids.filter((id) => left.has(id)).length : ids.length - gone;
    if (stuck > 0) await dialogStore.alert(failedText("remove", stuck));
  }

  private forget(ids: string[]) {
    this.undoable = this.undoable.filter((id) => !ids.includes(id));
  }

  /** Resolves when a clear-out that is under way is done (tests). */
  settled(): Promise<void> {
    return this.expiring;
  }

  resetForTests() {
    this.dismissUndo();
    this.notes = null;
    this.unreadable = false;
  }
}

export const deletedStore = new DeletedStore();
