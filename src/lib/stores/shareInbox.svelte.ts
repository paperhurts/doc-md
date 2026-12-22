/**
 * Shares from other iPhone apps (#76), in the app: when the inbox is
 * emptied, and what the phone shell shows about it.
 *
 * The work is in `services/shareInbox.ts` (what an item means, the order of
 * the writes) and the Rust backend (the files of the inbox); this store
 * connects the two to the open vault. It runs when a vault is ready at
 * start-up and whenever the app comes back to the front (`MobileApp.svelte`),
 * one run at a time.
 */
import { savePastedImage } from "../services/images";
import { makePictureSafe } from "../services/photos";
import { drainShareInbox, type ShareInboxHost } from "../services/shareInbox";
import {
  shareInboxDiscard,
  shareInboxDone,
  shareInboxList,
  shareInboxPicture,
  shareInboxRead,
  shareInboxRetry,
  shareInboxSetAside,
  shareInboxWriteNote,
} from "../services/shareInboxBackend";
import { shareProblemText } from "../services/shareInboxText";
import { syncStatus } from "../services/syncBackend";
import { attachmentDirAsOnDisk, folderAsOnDisk } from "../services/vaultTree";
import { settingsStore } from "./settings.svelte";
import { syncStore } from "./sync.svelte";
import { vaultStore } from "./vault.svelte";

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Where the tries at an item's pictures that never ended are counted. It
 * has to outlive the page: the case it is for is the page being stopped by
 * a picture too big for it.
 */
const ATTEMPTS_KEY = "doc-md-share-attempts";

function readAttempts(): Record<string, number> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(ATTEMPTS_KEY) ?? "{}");
    return typeof stored === "object" && stored !== null ? (stored as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function writeAttempts(attempts: Record<string, number>): void {
  try {
    localStorage.setItem(ATTEMPTS_KEY, JSON.stringify(attempts));
  } catch {
    // Without storage there is no count, and so no guard; sharing still works
  }
}

class ShareInboxStore {
  /** Ids of the items that could not become notes and are kept (Settings → Shared items). */
  setAside = $state<string[]>([]);
  /** Items still in the inbox after the last run: something could not be read or written then. */
  waiting = $state(0);
  /** How many items the last runs set aside, until the notice is dismissed. */
  notice = $state(0);
  /** True while Try again or Delete is at work. */
  busy = $state(false);

  private started = false;
  /** True once a vault is open and its notes are read: before that a run would add notes the app does not show. */
  private vaultReady = false;
  private running: Promise<number> | null = null;
  /** Something asked for a run while one was under way: one more follows it. */
  private again = false;

  /** Empty the inbox each time a vault is ready (at start-up). Call once. */
  start(): void {
    if (this.started) return;
    this.started = true;
    vaultStore.onVaultReady(() => {
      this.vaultReady = true;
      void this.drain().then((added) => {
        // The start-up pass may have scanned the vault before these notes were in it
        if (added > 0) void syncStore.request();
      });
    });
  }

  /**
   * Turn what is waiting in the inbox into notes. Resolves to how many notes
   * were added; never rejects. One run at a time: a call while a run is
   * under way makes exactly one more follow it (the run under way has
   * already listed the inbox, and would miss what came in since), and
   * resolves when that one has ended too.
   */
  drain(): Promise<number> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      let added = 0;
      do {
        this.again = false;
        added += await this.run().catch((e) => {
          console.error("[share] the inbox could not be emptied:", describe(e));
          return 0;
        });
      } while (this.again);
      return added;
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<number> {
    const vault = vaultStore.vault;
    if (!vault || !this.vaultReady) return 0;
    const listing = await shareInboxList();
    this.setAside = listing.setAside;
    if (!listing.available || listing.waiting.length === 0) {
      this.waiting = 0;
      return 0;
    }

    // The vault these notes are for: the backend refuses the writes if another one is open by then
    const { vaultId } = await syncStatus();
    const report = await drainShareInbox(this.hostFor(vault.path, vaultId, listing.waiting));

    this.waiting = report.left;
    this.setAside = [...listing.setAside, ...report.setAside.map((item) => item.id)];
    this.notice += report.setAside.length;
    for (const { id, problem } of report.setAside) {
      console.warn(`[share] ${id} was set aside: it ${shareProblemText(problem)}`);
    }
    console.log(
      `[share] ${report.imported} added, ${report.setAside.length} set aside, ${report.left} left` +
        (report.stopped ? " (stopped: a write into the notes folder failed)" : ""),
    );

    if (report.imported > 0) {
      // The tree, the index and the home grid catch up; the notes keep the time of their share
      await vaultStore.filesAdded().catch((e) => console.error("[share] refresh failed:", describe(e)));
    }
    return report.imported;
  }

  /** File access for one run, bound to the vault it started in. */
  private hostFor(vaultPath: string, vaultId: string, waiting: string[]): ShareInboxHost {
    // Both folders spelled the way the disk spells them: the backend refuses
    // another spelling, and a link with the wrong capitals breaks on a phone
    const noteDir = folderAsOnDisk(
      vaultStore.tree,
      settingsStore.settings.quickNoteFolder.split(/[/\\]/).filter(Boolean).join("/"),
    );
    const attachmentDir = attachmentDirAsOnDisk(vaultStore.tree, settingsStore.settings.attachmentFolder);
    return {
      list: async () => waiting,
      read: shareInboxRead,
      picture: shareInboxPicture,
      prepare: (bytes) => makePictureSafe(new Blob([bytes as BlobPart])),
      // In turn with the app's own saves, renames and deletes
      savePicture: (name, picture) =>
        vaultStore.queued(async () => {
          const saved = await savePastedImage(picture.blob, vaultPath, attachmentDir, new Date(), { name });
          return saved.markdown;
        }),
      writeNote: (stem, text, modified) =>
        vaultStore.queued(() =>
          shareInboxWriteNote(vaultId, noteDir ? `${noteDir}/${stem}.md` : `${stem}.md`, text, modified),
        ),
      done: shareInboxDone,
      setAside: shareInboxSetAside,
      attempts: (id) => readAttempts()[id] ?? 0,
      beginAttempt: (id) => {
        const attempts = readAttempts();
        writeAttempts({ ...attempts, [id]: (attempts[id] ?? 0) + 1 });
      },
      endAttempt: (id) => {
        const { [id]: _ended, ...others } = readAttempts();
        writeAttempts(others);
      },
    };
  }

  /** Put the set-aside items back and try them again. */
  async retry(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await shareInboxRetry();
      this.notice = 0;
      // The person's word: whatever was counted against an item starts afresh
      writeAttempts({});
      const added = await this.drain();
      if (added > 0) void syncStore.request();
    } catch (e) {
      console.error("[share] trying again failed:", describe(e));
    } finally {
      this.busy = false;
    }
  }

  /**
   * Delete these set-aside items for good: the ones the person was asked
   * about, not whatever is set aside by now.
   */
  async discard(ids: string[]): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await shareInboxDiscard(ids);
      this.notice = 0;
      this.setAside = (await shareInboxList()).setAside;
    } catch (e) {
      console.error("[share] deleting the set-aside items failed:", describe(e));
    } finally {
      this.busy = false;
    }
  }

  dismissNotice(): void {
    this.notice = 0;
  }

  /** For tests: forget what earlier runs found. */
  reset(): void {
    this.setAside = [];
    this.waiting = 0;
    this.notice = 0;
    this.busy = false;
    this.vaultReady = false;
  }
}

export const shareInboxStore = new ShareInboxStore();
