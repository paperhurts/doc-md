/**
 * Recently deleted (#174): the Undo offered right after a delete, and the
 * list, on the phone and on the computer. What was deleted is kept by the backend
 * (`src-tauri/src/deleted.rs`); moving them in and out of the vault is the
 * vault store's business, because it goes through the write queue.
 */
import { deletedExpire, deletedList, deletedRemove } from "../services/tauri";
import {
  deleteEntriesQuestion,
  failedText,
  forGoodInsteadQuestion,
  kindOf,
  nounFor,
  type Noun,
} from "../services/deleted";
import type { DeletedNote, VaultEntry } from "../types";
import { dialogStore } from "./dialogs.svelte";
import { vaultStore } from "./vault.svelte";

/** How long the Undo button stays. After that the notes are in the list. */
export const UNDO_MS = 10_000;

class DeletedStore {
  /** Entries the last delete made: what Undo puts back. */
  private undoable = $state<string[]>([]);
  /** What these are called. */
  undoNoun = $state<Noun>("note");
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
    return (await this.deleteWithUndo(paths, "note")).failed;
  }

  private async deleteWithUndo(paths: string[], noun: Noun) {
    const { ids, failed, reasons } = await vaultStore.deleteNotes(paths);
    if (ids.length > 0) {
      this.undoable = ids;
      this.undoNoun = noun;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.dismissUndo(), UNDO_MS);
    }
    return { failed, reasons };
  }

  /**
   * Delete files and folders from the computer's file list, with Undo. Asks
   * first. What cannot be kept (it is on another drive and too big, say) stays
   * where it is, and is only deleted for good if the user says so.
   */
  async deleteEntries(entries: VaultEntry[]): Promise<void> {
    if (entries.length === 0 || !(await dialogStore.confirm(deleteEntriesQuestion(entries), { ok: "Delete" }))) return;
    const { failed, reasons } = await this.deleteWithUndo(
      entries.map((entry) => entry.path),
      nounFor(entries.map(kindOf)),
    );
    const stuck = entries.filter((entry) => failed.includes(entry.path));
    if (stuck.length === 0) return;
    const agreed = await dialogStore.confirm(forGoodInsteadQuestion(stuck, reasons), {
      ok: "Delete for good",
      careful: true,
    });
    if (agreed) for (const { path } of stuck) await vaultStore.deleteForGood(path);
  }

  dismissUndo() {
    clearTimeout(this.timer);
    this.undoable = [];
  }

  /** Put back what the last delete took. */
  async undo() {
    const ids = [...this.undoable];
    this.dismissUndo();
    if (ids.length > 0) await this.putBack(ids, this.undoNoun);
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

  /** What these entries of the list are called together. */
  nounOf(ids: string[]): Noun {
    return nounFor((this.notes ?? []).filter((note) => ids.includes(note.id)).map((note) => note.kind));
  }

  /** Put entries back into the vault, and say so if one could not be. */
  async putBack(ids: string[], noun: Noun = this.nounOf(ids)) {
    const { failed } = await vaultStore.restoreNotes(ids);
    this.forget(ids.filter((id) => !failed.includes(id)));
    if (this.notes) await this.load();
    if (failed.length > 0) await dialogStore.alert(failedText("putBack", failed.length, noun));
  }

  /** Delete entries for good. The caller has asked; there is no way back. */
  async removeForGood(ids: string[]) {
    const noun = this.nounOf(ids);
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
    if (stuck > 0) await dialogStore.alert(failedText("remove", stuck, noun));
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
