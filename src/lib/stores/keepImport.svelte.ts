/**
 * The "Import from Google Keep…" flow on desktop (#74): choose the export
 * folder, look at what is in it, confirm, import, report.
 *
 * The work is in `services/keepImportRun.ts` (what to do) and the Rust
 * backend (the files); this store connects the two to the open vault and
 * holds what `KeepImportDialog.svelte` shows. Nothing is written before the
 * user has seen the preview and pressed Import.
 */
import {
  keepImportClose,
  keepImportCopy,
  keepImportPick,
  keepImportRead,
  keepImportWrite,
  type KeepSource,
} from "../services/keepImportBackend";
import {
  KEEP_ATTACHMENT_SUBDIR,
  KEEP_NOTE_DIR,
  runImport,
  scanExport,
  type KeepImportHost,
  type KeepReport,
  type KeepScan,
} from "../services/keepImportRun";
import { syncStatus } from "../services/syncBackend";
import { folderAsOnDisk } from "../services/vaultTree";
import { settingsStore } from "./settings.svelte";
import { syncStore } from "./sync.svelte";
import { vaultStore } from "./vault.svelte";

export type KeepImportPhase =
  | { kind: "idle" }
  /** The folder dialog is open, or the export is being read. */
  | { kind: "scanning"; done: number; total: number }
  /** The folder holds nothing to import. */
  | { kind: "empty"; folder: string }
  | { kind: "preview"; folder: string; scan: KeepScan }
  | { kind: "importing"; done: number; total: number; stopping: boolean }
  /** `refreshFailed`: the files are written, but the app could not re-read the vault to show them. */
  | { kind: "report"; report: KeepReport; refreshFailed: boolean }
  | { kind: "error"; message: string };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class KeepImportStore {
  phase = $state<KeepImportPhase>({ kind: "idle" });

  private host: KeepImportHost | null = null;
  private stopRequested = false;

  /**
   * Vault folder the notes go to: `keep`, spelled as the disk spells it if
   * the vault already has such a folder (see `folderAsOnDisk`).
   */
  get noteDir(): string {
    return folderAsOnDisk(vaultStore.tree, KEEP_NOTE_DIR);
  }

  /** Vault folder the attachments go to: `keep/` inside the attachment folder from Settings. */
  get attachmentDir(): string {
    const parts = settingsStore.settings.attachmentFolder.split(/[/\\]/).filter(Boolean);
    const wanted = [...(parts.length > 0 ? parts : ["attachments"]), KEEP_ATTACHMENT_SUBDIR].join("/");
    return folderAsOnDisk(vaultStore.tree, wanted);
  }

  get busy(): boolean {
    return this.phase.kind === "scanning" || this.phase.kind === "importing";
  }

  /** Ask for the export folder and read it. Ends in the preview, or says why not. */
  async start(): Promise<void> {
    if (this.busy) return;
    if (!vaultStore.vault) {
      this.phase = { kind: "error", message: "Open a vault first: the notes are imported into it." };
      return;
    }
    this.phase = { kind: "scanning", done: 0, total: 0 };
    try {
      const source = await keepImportPick();
      if (!source) {
        this.phase = { kind: "idle" };
        return;
      }
      // The folders as they are on disk right now: their spelling decides where the notes go
      await vaultStore.refreshTree();
      // The vault this import is for: the backend refuses its writes if another one is open by then.
      // The sync store knows it already; asking the backend again would also ask the keychain,
      // which can put a permission prompt up for something an import does not need (#158).
      const vaultId = syncStore.status.vaultId || (await syncStatus()).vaultId;
      this.host = this.hostFor(source, vaultId);
      const scan = await scanExport(this.host, (done, total) => {
        this.phase = { kind: "scanning", done, total };
      });
      this.phase =
        scan.read === 0
          ? { kind: "empty", folder: source.folder }
          : { kind: "preview", folder: source.folder, scan };
    } catch (e) {
      await this.fail(e);
    }
  }

  /** Import what the preview showed. */
  async confirm(): Promise<void> {
    if (this.phase.kind !== "preview" || !this.host) return;
    const { scan } = this.phase;
    this.stopRequested = false;
    this.phase = { kind: "importing", done: 0, total: scan.notes.length, stopping: false };
    try {
      const report = await runImport(this.host, scan, {
        noteDir: this.noteDir,
        attachmentDir: this.attachmentDir,
        onProgress: (done, total) => {
          this.phase = { kind: "importing", done, total, stopping: this.stopRequested };
        },
        shouldStop: () => this.stopRequested,
      });
      await this.release();
      // The report is what the user is waiting for: a vault that will not
      // re-list must not cost them the numbers
      let refreshFailed = false;
      if (report.imported + report.images + report.otherFiles > 0) {
        refreshFailed = await vaultStore.filesAdded().then(
          () => false,
          () => true,
        );
      }
      this.phase = { kind: "report", report, refreshFailed };
    } catch (e) {
      // Whatever was written before the failure is in the vault: show it
      await vaultStore.filesAdded().catch(() => {});
      await this.fail(e);
    }
  }

  /** End the run after the note it is on. Everything imported so far stays. */
  stop(): void {
    if (this.phase.kind !== "importing") return;
    this.stopRequested = true;
    this.phase = { ...this.phase, stopping: true };
  }

  /** Dismiss the dialog (not while files are being written). */
  async close(): Promise<void> {
    if (this.busy) return;
    this.phase = { kind: "idle" };
    await this.release();
  }

  private hostFor(source: KeepSource, vaultId: string): KeepImportHost {
    return {
      list: async () => ({ files: source.files, leftOut: source.leftOut }),
      readNote: keepImportRead,
      // On the vault's write queue: an import write never lands in the middle of a save of ours
      copyAttachment: (name, dest, modified) =>
        vaultStore.queued(() => keepImportCopy(vaultId, name, dest, modified)),
      writeNote: (path, text, modified) =>
        vaultStore.queued(() => keepImportWrite(vaultId, path, text, modified)),
    };
  }

  /** Have the backend forget the export folder. */
  private async release(): Promise<void> {
    this.host = null;
    await keepImportClose().catch(() => {});
  }

  private async fail(error: unknown): Promise<void> {
    this.phase = { kind: "error", message: message(error) };
    await this.release();
  }

  /** Back to the start, for tests. */
  resetForTests(): void {
    this.phase = { kind: "idle" };
    this.host = null;
    this.stopRequested = false;
  }
}

export const keepImportStore = new KeepImportStore();
