/**
 * Shares from other iPhone apps (#76), in the app: when the inbox is
 * emptied, and what the phone shell shows about it.
 *
 * The work is in `services/shareInbox.ts` (what an item means, the order of
 * the writes) and the Rust backend (the files of the inbox); this store
 * connects the two to the open vault. It runs when a vault is ready at
 * start-up and whenever the app comes back to the front (`MobileApp.svelte`),
 * one run at a time.
 *
 * A run has to wait: at a start for every note to be read, on coming to the
 * front for the folder to be re-read. So the store also looks at the inbox
 * the moment either begins (`look`), and `incoming` says how many items are
 * on their way until their notes are on the home grid (#170).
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

/** What began the wait for a shared note: the words end "…after the app" in the debug log. */
type Arrival = "started" | "came to the front";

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
  /**
   * Items seen in the inbox whose notes are not on the home grid yet; 0 when
   * nothing is on its way. The home screen says so (`ShareIncoming.svelte`),
   * or a share looks lost for as long as the run has to wait (#170).
   */
  incoming = $state(0);

  private started = false;
  /** True once a vault is open and its notes are read: before that a run would add notes the app does not show. */
  private vaultReady = false;
  private running: Promise<number> | null = null;
  /** Something asked for a run while one was under way: one more follows it. */
  private again = false;
  /**
   * Goes up each time a run ends (and when a start ends without a vault). A
   * look that began before and is answered after has seen the inbox as it
   * was: saying it then would put the line back, with no run left to take
   * it down again.
   */
  private epoch = 0;
  /**
   * When the wait that the next run ends began, and with what: for the debug
   * log, which is how the wait is measured on a phone (#170).
   */
  private arrival: { at: number; how: Arrival } | null = null;

  /**
   * The phone shell starts: say at once what other apps left in the inbox,
   * and empty it each time a vault is ready. Call when the shell is mounted.
   */
  start(): void {
    // Now, not when the notes have been read: the home screen can say that
    // something is on its way while it still says "Opening your notes…"
    void this.look("started");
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
   * The vault has finished opening, or has failed to. Without a vault that
   * is ready, no run follows the look made at the start: what it said is
   * taken back, or the line would stay on the home screen for good.
   */
  startUpEnded(): void {
    if (this.vaultReady) return;
    this.epoch++;
    this.incoming = 0;
    this.arrival = null;
  }

  /**
   * The app was put away: nobody is waiting for a shared note any more. The
   * next run's wait is counted from the next look (iOS can freeze the page
   * between a look and its run, for as long as the app lies in the background).
   */
  putAway(): void {
    this.arrival = null;
  }

  /**
   * See what is waiting in the inbox, without taking it in, so that the home
   * screen can say so before the run begins. One listing; never rejects.
   *
   * Whoever calls this also calls `drain` (at a start: when the vault is
   * ready, and `startUpEnded` covers a vault that never is). The end of the
   * runs is what takes `incoming` back.
   */
  look(how: Arrival = "came to the front"): Promise<void> {
    // The wait begins now, whether or not this look is the one that sees the
    // item; the first look since the last run began counts. A start is
    // counted from when the page began to load: what iOS does before that
    // (starting the app, making the web view) is not in it.
    this.arrival ??= { at: how === "started" ? 0 : performance.now(), how };
    const epoch = this.epoch;
    return (async () => {
      try {
        const { waiting } = await shareInboxList();
        // Nothing there: what a run under way has said stands. A run ended
        // since this look began: it has dealt with what the look saw
        if (waiting.length > 0 && epoch === this.epoch) this.incoming = waiting.length;
      } catch (e) {
        console.error("[share] the inbox could not be looked at:", describe(e));
      }
    })();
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
      // Nothing can be taken in before the notes are read. The run at
      // start-up follows, so what `look` saw stays said
      if (!vaultStore.vault || !this.vaultReady) return 0;
      let added = 0;
      try {
        do {
          this.again = false;
          added += await this.run().catch((e) => {
            console.error("[share] the inbox could not be emptied:", describe(e));
            return 0;
          });
        } while (this.again);
      } finally {
        // The last run has ended, however it ended: nothing is on its way
        // any more. What could not be taken in is waiting or set aside, and
        // Settings says so. Not after each run: one that is followed by
        // another (something came in meanwhile) leaves the line where it is
        this.incoming = 0;
      }
      return added;
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<number> {
    const vault = vaultStore.vault;
    if (!vault) return 0;
    const began = performance.now();
    // The wait this run ends. A look from here on is for the run after it
    const arrival = this.arrival;
    this.arrival = null;
    try {
      const listing = await shareInboxList();
      this.setAside = listing.setAside;
      if (!listing.available || listing.waiting.length === 0) {
        this.waiting = 0;
        return 0;
      }
      this.incoming = listing.waiting.length;

      // The vault these notes are for: the backend refuses the writes if another one is open by then
      const { vaultId } = await syncStatus();
      const report = await drainShareInbox(this.hostFor(vault.path, vaultId, listing.waiting));

      this.waiting = report.left;
      this.setAside = [...listing.setAside, ...report.setAside.map((item) => item.id)];
      this.notice += report.setAside.length;
      for (const { id, problem } of report.setAside) {
        console.warn(`[share] ${id} was set aside: it ${shareProblemText(problem)}`);
      }

      // The tree, the index and the home grid catch up; the notes keep the time of their share
      const onGrid =
        report.imported > 0 &&
        (await vaultStore.filesAdded().then(
          () => true,
          (e) => {
            console.error("[share] refresh failed:", describe(e));
            return false;
          },
        ));

      // After the grid has caught up, so the times are what a person waited
      // (Settings → Debug log on the phone)
      const now = performance.now();
      console.log(
        `[share] ${report.imported} added, ${report.setAside.length} set aside, ${report.left} left` +
          ` in ${Math.round(now - began)} ms` +
          (onGrid && arrival ? `; on the grid ${Math.round(now - arrival.at)} ms after the app ${arrival.how}` : "") +
          (report.stopped ? " (stopped: a write into the notes folder failed)" : ""),
      );
      return report.imported;
    } finally {
      // A look that began before now saw the inbox as it was before this run
      this.epoch++;
    }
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
    this.incoming = 0;
    this.arrival = null;
    this.epoch++;
    this.vaultReady = false;
  }
}

export const shareInboxStore = new ShareInboxStore();
