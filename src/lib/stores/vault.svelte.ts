import {
  getCurrentVault,
  setCurrentVault,
  listFiles,
  readFile,
  writeFile,
  deleteFile,
  deletedPut,
  deletedRestore,
  renameFile,
  startWatching,
  createDirectory,
} from "../services/tauri";
import { listenEvent, type Unlisten } from "../services/events";
import { linkIndex } from "../services/indexer";
import {
  getDailyNotePath,
  applyTemplate,
  getTemplateVars,
  DAILY_NOTE_TEMPLATE,
  NEW_NOTE_TEMPLATE,
} from "../services/templates";
import { settingsStore } from "./settings.svelte";
import { searchIndex } from "../services/search";
import {
  basename,
  dirname,
  joinPath,
  noteExt,
  noteStem,
  pathKey,
  stripUnc,
} from "../services/paths";
import { sanitizeTitle, timestampName, uniqueFileName } from "../services/noteNames";
import { compareCards, isBlankNote } from "../services/noteCards";
import { isMobile } from "../services/platform";
import { putBackPaths, rememberPutBack } from "../services/putBack";
import { childNames, collectNotes, findEntry, type NoteFile } from "../services/vaultTree";
import { loadSession, saveSession } from "../services/session";
import { syncDelete, syncDownloadBlob, syncWriteText } from "../services/syncBackend";
import { toAbsolute } from "../services/paths";
import { toError } from "../sync/github";
import { isNotePath } from "../sync/plan";
import type { ApplyResult, LocalChange } from "../sync/types";
import type { VaultEntry, Backlink, NoteName } from "../types";

interface VaultConfig {
  path: string;
  name: string;
}

export interface OpenFile {
  path: string;
  name: string;
  content: string;
  dirty: boolean;
  /** Content as last written to (or read from) disk by US — used to tell a
   * genuine external change from the FS watcher echoing our own save. */
  lastSynced: string;
  /** A new note that is not on disk yet. The first save that has something
   * worth keeping creates the file; an untouched draft leaves nothing behind. */
  draft?: boolean;
}

class VaultStore {
  vault = $state<VaultConfig | null>(null);
  tree = $state<VaultEntry[]>([]);
  openFiles = $state<OpenFile[]>([]);
  activeFilePath = $state<string | null>(null);
  backlinks = $state<Backlink[]>([]);
  noteNames = $state<NoteName[]>([]);
  error = $state<string | null>(null);
  /** Bumped whenever the link index changes. `linkIndex` itself is plain
   * Maps, so anything that renders from it reads this to stay in step. */
  indexVersion = $state(0);
  /** The notes of this vault have been read into the index at least once.
   * The file tree is known before that, and a note's text is not: whatever
   * draws notes from their text (the phone's home grid) waits for this, or
   * it would show every note as an empty one (#165). */
  indexed = $state(false);

  /** path -> when we last wrote it ourselves. The tree only learns a file's
   * new modified time at the next listing, which on the phone (no watcher)
   * may be a long way off. */
  private localEdits = $state<Record<string, number>>({});

  /** Every note in the vault with its last-modified time, own writes included. */
  notes: NoteFile[] = $derived(
    collectNotes(this.tree).map((n) => ({
      ...n,
      modified: Math.max(n.modified, this.localEdits[n.path] ?? 0),
    })),
  );

  private fsUnlisten: Unlisten | null = null;
  private fsDebounce: ReturnType<typeof setTimeout> | undefined;
  private fsPendingPaths = new Set<string>();
  private fsPendingKinds = new Set<string>();

  /** Pending auto-saves by path. */
  private saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Tail of the write queue: file writes, renames and deletes run one at a
   * time, in order, so a slow save can never land after a newer one or after
   * the note was renamed or deleted. */
  private writeQueue: Promise<unknown> = Promise.resolve();
  private restoringSession = false;
  /** False until the first index build is done; refreshFromDisk waits for it. */
  private ready = false;
  /** Files were added while the first index build was reading: look again after it. */
  private addedEarly = false;
  /** Called after anything in the vault changed on this device (sync pushes a while later). */
  private changeListeners = new Set<() => void>();
  /** Called once a vault is open and indexed, at start-up and after a vault switch. */
  private readyListeners = new Set<() => void>();

  get activeFile(): OpenFile | undefined {
    return this.openFiles.find((f) => f.path === this.activeFilePath);
  }

  setActiveFile(path: string) {
    if (this.openFiles.some((f) => f.path === path)) {
      this.activeFilePath = path;
      this.refreshBacklinks();
      this.persistSession();
    }
  }

  get activeFileName(): string {
    if (!this.activeFilePath) return "";
    const parts = this.activeFilePath.replace(/\\/g, "/").split("/");
    const filename = parts[parts.length - 1] ?? "";
    return filename.replace(/\.(md|markdown)$/, "");
  }

  async init() {
    this.indexed = false;
    try {
      const saved = await getCurrentVault();
      console.log("[vault] init, saved:", saved);
      if (saved) {
        this.vault = saved;
        await this.refreshTree();
        // Reopen first: the note you were in shows up while the index builds
        await this.restoreSession();
        await this.buildIndex();
        await this.becomeReady();
        this.refreshBacklinks();
        await this.startFileWatcher();
        this.announceReady();
      }
    } catch (e) {
      console.error("[vault] init error:", e);
    }
  }

  async openVault(path: string) {
    try {
      await this.flushAll();
      this.ready = false;
      this.indexed = false;
      const config = await setCurrentVault(path);
      this.vault = config;
      this.openFiles = [];
      this.activeFilePath = null;
      await this.refreshTree();
      await this.restoreSession();
      await this.buildIndex();
      await this.becomeReady();
      this.refreshBacklinks();
      await this.startFileWatcher();
      this.announceReady();
    } catch (e) {
      console.error("Failed to open vault:", e);
    }
  }

  private async becomeReady() {
    this.ready = true;
    if (!this.addedEarly) return;
    this.addedEarly = false;
    await this.refreshFromDisk();
  }

  // -------------------------------------------------------------- listeners

  /** Run `listener` whenever a vault is open and indexed (now, if one already is). Returns an unsubscribe. */
  onVaultReady(listener: () => void): () => void {
    this.readyListeners.add(listener);
    if (this.vault && this.ready) listener();
    return () => this.readyListeners.delete(listener);
  }

  /** Run `listener` after any change to the vault made on this device. Returns an unsubscribe. */
  onLocalChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  private announceReady() {
    for (const listener of [...this.readyListeners]) {
      try {
        listener();
      } catch (e) {
        console.error("[vault] ready listener failed:", e);
      }
    }
  }

  private announceChange() {
    for (const listener of [...this.changeListeners]) {
      try {
        listener();
      } catch (e) {
        console.error("[vault] change listener failed:", e);
      }
    }
  }

  // ---------------------------------------------------------------- session

  /** Remember the open notes (#84). Drafts are not on disk, so they are left out. */
  private persistSession() {
    if (!this.vault || this.restoringSession) return;
    const saved = this.openFiles.filter((f) => !f.draft);
    const active = saved.some((f) => f.path === this.activeFilePath) ? this.activeFilePath : null;
    saveSession(this.vault.path, { open: saved.map((f) => f.path), active });
  }

  /** Reopen the notes that were open last time, skipping any that are gone. */
  private async restoreSession() {
    if (!this.vault) return;
    const saved = loadSession(this.vault.path);
    if (!saved || saved.open.length === 0) return;

    const onDisk = new Map(collectNotes(this.tree).map((n) => [pathKey(n.path), n]));
    this.restoringSession = true;
    try {
      for (const path of saved.open) {
        // Deleted or renamed while the app was closed: skip it quietly
        const note = onDisk.get(pathKey(path));
        if (note) await this.openFile(path, note.name);
      }
      if (saved.active && this.openFiles.some((f) => f.path === saved.active)) {
        this.activeFilePath = saved.active;
      }
    } finally {
      this.restoringSession = false;
    }
    this.persistSession();
  }

  // ------------------------------------------------------------ write queue

  /** Run `task` once every earlier write has finished. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(task);
    this.writeQueue = run.catch(() => {});
    return run;
  }

  /**
   * Run a write that some other part of the app makes in the vault (the
   * Google Keep import creating a note) in turn with our own saves, renames
   * and deletes. Nothing of ours can then be half-way through the same name.
   */
  queued<T>(task: () => Promise<T>): Promise<T> {
    return this.enqueue(task);
  }

  private cancelSave(path: string) {
    clearTimeout(this.saveTimers.get(path));
    this.saveTimers.delete(path);
  }

  /** Save `path` after the auto-save delay; every call restarts the countdown. */
  scheduleSave(path: string) {
    this.cancelSave(path);
    this.saveTimers.set(
      path,
      setTimeout(() => {
        this.saveTimers.delete(path);
        this.saveFile(path).catch((e) => console.error("[vault] auto-save failed:", e));
      }, settingsStore.settings.autoSaveDelay),
    );
  }

  /** Save `path` now instead of waiting out the auto-save delay. */
  async flush(path: string) {
    this.cancelSave(path);
    await this.saveFile(path);
  }

  /**
   * Save every open note that has unsaved text, and wait for writes already
   * under way (a note closed a moment ago). When this resolves, everything
   * typed is on disk: used when the app goes to the background and before a
   * vault switch.
   */
  async flushAll() {
    for (const file of [...this.openFiles]) {
      this.cancelSave(file.path);
      if (!file.dirty) continue;
      try {
        await this.enqueue(() => this.persist(file));
      } catch (e) {
        console.error("[vault] flush failed:", e);
      }
    }
    await this.writeQueue;
  }

  async saveFile(path: string) {
    const file = this.openFiles.find((f) => f.path === path);
    if (file) await this.enqueue(() => this.persist(file));
  }

  /** Write one open note to disk if it has anything new, then re-index it. */
  private async persist(file: OpenFile) {
    const written = file.content;
    if (file.draft) {
      // Nothing typed yet: no file
      if (isBlankNote(written)) return;
      // The name was free when the draft opened; make sure it still is
      this.retarget(file, await this.freePath(file.path));
    } else if (written === file.lastSynced) {
      // Unchanged: writing anyway would only bump the note's "last edited"
      file.dirty = false;
      return;
    }

    await writeFile(file.path, written);
    file.lastSynced = written;
    // Keep dirty if the user typed while the write was in flight
    file.dirty = file.content !== written;

    if (file.draft) {
      file.draft = false;
      await this.refreshTree();
      this.persistSession();
    }
    await this.reindex(file.path, written);
  }

  /** Update the indexes for a note we just wrote. */
  private reindex(path: string, content: string) {
    return this.reindexAll([[path, content]]);
  }

  /** Update the indexes, once, for notes we just wrote, in the order they were written. */
  private async reindexAll(written: [path: string, content: string][]) {
    // One time each, so notes written within the same millisecond keep their order
    let time = Date.now() - written.length;
    for (const [path] of written) this.localEdits[path] = ++time;
    this.announceChange();
    try {
      for (const [path, content] of written) {
        await linkIndex.indexFile(path, content);
        searchIndex.updateFile(path, basename(path), content);
      }
      this.noteNames = linkIndex.getAllNoteNames();
      this.indexVersion++;
      this.refreshBacklinks();
    } catch (e) {
      console.error("[vault] re-index error:", e);
    }
  }

  /** Point an open note at a new path. */
  private retarget(file: OpenFile, newPath: string) {
    if (file.path === newPath) return;
    if (this.activeFilePath === file.path) this.activeFilePath = newPath;
    file.path = newPath;
    file.name = basename(newPath);
  }

  private exists(path: string): Promise<boolean> {
    return readFile(path).then(
      () => true,
      () => false,
    );
  }

  /** `path`, or the first numbered variant of it that is not on disk. */
  private async freePath(path: string): Promise<string> {
    const dir = dirname(path);
    const stem = noteStem(path);
    const ext = noteExt(path);
    let candidate = path;
    for (let n = 2; await this.exists(candidate); n++) {
      candidate = joinPath(dir, `${stem} ${n}${ext}`);
    }
    return candidate;
  }

  /** Names already in use in a folder, open drafts included. */
  private namesIn(dir: string): string[] {
    if (!this.vault) return [];
    const drafts = this.openFiles
      .filter((f) => f.draft && pathKey(dirname(f.path)) === pathKey(dir))
      .map((f) => f.name);
    return [...childNames(this.tree, this.vault.path, dir), ...drafts];
  }

  private dropOpenFile(path: string) {
    this.openFiles = this.openFiles.filter((f) => f.path !== path);
    if (this.activeFilePath === path) {
      const lastOpen = this.openFiles[this.openFiles.length - 1];
      this.activeFilePath = lastOpen?.path ?? null;
    }
  }

  // ------------------------------------------------------- delete / rename

  /**
   * Delete a note (or, from the desktop tree, a folder). Resolves false if
   * the delete failed. On the phone the note goes to Recently deleted. The
   * computer follows once it has a list to find them in (#174, part 2);
   * until then a delete there is for good, as it always was.
   */
  async deleteNote(path: string): Promise<boolean> {
    if (isMobile()) return (await this.deleteNotes([path])).failed.length === 0;
    const open = this.openFiles.find((f) => f.path === path);
    const isDir = findEntry(this.tree, path)?.is_dir ?? false;

    // Drop the buffer and its pending save first: a save landing after the
    // delete would bring the file straight back
    this.cancelSave(path);
    if (open) this.dropOpenFile(path);

    if (!open?.draft) {
      try {
        await this.enqueue(() => deleteFile(path));
      } catch (e) {
        console.error("Failed to delete note:", e);
        return false;
      }
    }

    if (isDir) {
      // A folder takes any number of notes with it: rebuild from scratch
      await this.refreshTree();
      await this.buildIndex();
    } else {
      linkIndex.removeFile(path);
      searchIndex.removeFile(path);
      this.noteNames = linkIndex.getAllNoteNames();
      this.indexVersion++;
      await this.refreshTree();
    }
    this.refreshBacklinks();
    this.persistSession();
    this.announceChange();
    return true;
  }

  /**
   * Move notes to Recently deleted, where they can be put back for 30 days
   * (#174). A note that cannot be moved there stays where it is, open if it
   * was open, and is named in `failed`; the others still go. `ids` are what
   * `restoreNotes` takes.
   *
   * All of it is one step on the write queue, so no save of ours lands in
   * the middle and the next sync pass finds every note gone. The tree and
   * the indexes catch up once, at the end.
   */
  async deleteNotes(paths: string[]): Promise<{ ids: string[]; failed: string[] }> {
    const wanted = [...new Set(paths)].map((path) => ({
      path,
      // Taken now: the note may be closed while this waits its turn
      open: this.openFiles.find((f) => f.path === path),
    }));
    const ids: string[] = [];
    const failed: string[] = [];
    const gone: string[] = [];

    await this.enqueue(async () => {
      const move: { path: string; open?: OpenFile }[] = [];
      for (const note of wanted) {
        this.cancelSave(note.path);
        if (note.open?.draft && isBlankNote(note.open.content)) {
          // Never on disk, and nothing in it
          this.dropOpenFile(note.path);
          continue;
        }
        try {
          // What was typed a moment ago is part of the note that is kept
          if (note.open) await this.persist(note.open);
          move.push(note);
        } catch (e) {
          console.error("[vault] not deleted, its last text could not be saved:", e);
          failed.push(note.path);
        }
      }
      if (move.length === 0) return;

      // A draft got its file, and maybe another name, a moment ago
      const now = move.map((note) => note.open?.path ?? note.path);
      const answers = await deletedPut(now).catch((e) => {
        console.error("[vault] deleting failed:", e);
        return [];
      });
      move.forEach((note, i) => {
        const id = answers[i]?.done;
        if (!id) {
          if (answers[i]) console.error("[vault] a note was not deleted:", answers[i].error);
          failed.push(note.path);
          return;
        }
        ids.push(id);
        gone.push(now[i]);
        if (note.open) {
          // A save of this note may still be waiting its turn behind us (it
          // was closed meanwhile). With nothing new in it, it writes nothing
          note.open.lastSynced = note.open.content;
          note.open.dirty = false;
          this.cancelSave(now[i]);
          this.dropOpenFile(now[i]);
        }
      });
    });

    if (gone.length > 0) {
      for (const path of gone) {
        linkIndex.removeFile(path);
        searchIndex.removeFile(path);
        // Put back, the note has the time it was edited, not this one
        delete this.localEdits[path];
      }
      this.noteNames = linkIndex.getAllNoteNames();
      this.indexVersion++;
      await this.refreshTree();
      this.announceChange();
    }
    this.refreshBacklinks();
    this.persistSession();
    return { ids, failed };
  }

  /** Put notes back from Recently deleted. `failed` names the ones that are still there. */
  async restoreNotes(ids: string[]): Promise<{ failed: string[] }> {
    const vault = this.vault;
    const answers = await this.enqueue(async () => {
      const answers = await deletedRestore(ids);
      // In the same step, so no sync pass can act on the notes before it knows
      if (vault) rememberPutBack(vault.path, answers.flatMap((answer) => answer.done ?? []));
      return answers;
    }).catch((e) => {
      console.error("[vault] putting back failed:", e);
      return [];
    });
    const failed = ids.filter((_, i) => !answers[i]?.done);
    for (const answer of answers) {
      if (answer.error) console.error("[vault] a note was not put back:", answer.error);
    }
    if (failed.length < ids.length) await this.filesAdded();
    return { failed };
  }

  /**
   * Rename (or move) a note. Edits still waiting on auto-save are written
   * under the old name first. Never replaces an existing file: the backend
   * refuses, and this resolves false.
   */
  async renameNote(oldPath: string, newPath: string): Promise<boolean> {
    const openFile = this.openFiles.find((f) => f.path === oldPath);

    if (openFile?.draft) {
      // Not on disk yet: only the name it will be saved under changes
      this.cancelSave(oldPath);
      this.retarget(openFile, newPath);
      if (openFile.dirty) this.scheduleSave(newPath);
      return true;
    }

    const isNote = !(findEntry(this.tree, oldPath)?.is_dir ?? false) && noteExt(oldPath) !== "";
    try {
      if (openFile) await this.flush(oldPath);
      await this.enqueue(() => renameFile(oldPath, newPath));
    } catch (e) {
      console.error("Failed to rename note:", e);
      return false;
    }

    if (openFile) this.retarget(openFile, newPath);

    if (isNote && noteExt(newPath) !== "") {
      // Move the note's index entries instead of re-reading the whole vault
      const content = openFile?.lastSynced ?? linkIndex.getContent(oldPath);
      linkIndex.removeFile(oldPath);
      searchIndex.removeFile(oldPath);
      if (this.localEdits[oldPath]) {
        this.localEdits[newPath] = this.localEdits[oldPath];
        delete this.localEdits[oldPath];
      }
      if (content !== undefined) {
        await linkIndex.indexFile(newPath, content);
        searchIndex.updateFile(newPath, basename(newPath), content);
      }
      this.noteNames = linkIndex.getAllNoteNames();
      this.indexVersion++;
      await this.refreshTree();
    } else {
      await this.refreshTree();
      await this.buildIndex();
    }
    this.refreshBacklinks();
    this.persistSession();
    this.announceChange();
    return true;
  }

  /**
   * Rename a note to the title the user typed, in the same folder. The title
   * is made a legal file name and numbered if another note has it. Resolves
   * to the note's path afterwards (unchanged for an empty or identical
   * title), or null when the rename failed.
   */
  async renameToTitle(path: string, rawTitle: string): Promise<string | null> {
    const stem = sanitizeTitle(rawTitle);
    if (!stem || stem === noteStem(path)) return path;
    const dir = dirname(path);
    const name = uniqueFileName(stem, noteExt(path) || ".md", this.namesIn(dir), basename(path));
    const target = joinPath(dir, name);
    if (target === path) return path;
    return (await this.renameNote(path, target)) ? target : null;
  }

  // ---------------------------------------------------------------- watcher

  private async startFileWatcher() {
    // Stop any existing watcher listener
    if (this.fsUnlisten) {
      this.fsUnlisten();
      this.fsUnlisten = null;
    }
    if (!this.vault) return;

    try {
      await startWatching(this.vault.path);

      this.fsUnlisten = await listenEvent<{ kind: string; paths: string[] }>(
        "fs-change",
        (payload) => {
          this.handleFsChange(payload);
        },
      );
      console.log("[vault] file watcher started");
    } catch (e) {
      console.error("[vault] failed to start watcher:", e);
    }
  }

  private handleFsChange(payload: { kind: string; paths: string[] }) {
    // Accumulate all events during debounce window
    for (const p of payload.paths) {
      this.fsPendingPaths.add(p);
    }
    this.fsPendingKinds.add(payload.kind);

    clearTimeout(this.fsDebounce);
    this.fsDebounce = setTimeout(() => this.processFsChanges(), 500);
  }

  private async processFsChanges() {
    const allPaths = [...this.fsPendingPaths];
    const kinds = [...this.fsPendingKinds];
    this.fsPendingPaths.clear();
    this.fsPendingKinds.clear();

    if (allPaths.length === 0) return;
    // Another program (or a sticky note, or a pasted image) changed the vault
    this.announceChange();

    const mdPaths = allPaths.filter(
      (p) => p.endsWith(".md") || p.endsWith(".markdown"),
    );

    console.log("[vault] fs-change:", kinds.join(","), allPaths.length, "paths,", mdPaths.length, "markdown");

    // Always refresh tree — folder creates/renames/deletes matter too
    await this.refreshTree();

    // Only re-index markdown files
    const paths = mdPaths;

    // Re-index changed files
    for (const filePath of paths) {
      try {
        const content = await readFile(filePath);
        await linkIndex.indexFile(filePath, content);
        const parts = filePath.replace(/\\/g, "/").split("/");
        searchIndex.updateFile(filePath, parts[parts.length - 1] ?? "", content);

        // Update open file content if changed externally. Skip when the read
        // matches what we last wrote — that's the watcher echoing our own
        // save, and pushing it into the editor disturbs the user for nothing.
        const openFile = this.openFiles.find((f) => f.path === filePath);
        if (openFile && !openFile.dirty && content !== openFile.lastSynced) {
          openFile.content = content;
          openFile.lastSynced = content;
        }
      } catch {
        // File was likely deleted — remove from search index
        searchIndex.removeFile(filePath);
      }
    }

    this.noteNames = linkIndex.getAllNoteNames();
    this.indexVersion++;
    this.refreshBacklinks();
  }

  /**
   * Catch up with changes made outside the app: re-list the vault, re-read
   * the notes whose modified time moved, and refresh open notes that have no
   * unsaved text. The phone has no file watcher, so this runs whenever the
   * app returns to the foreground (and, later, after a sync).
   */
  async refreshFromDisk() {
    // Not during start-up: the first index build is already reading everything
    if (!this.vault || !this.ready) return;
    // Our own unsaved text goes to disk first, so nothing read back is older
    await this.flushAll();
    await this.refreshTree();
    const { changed, removed } = await linkIndex.syncWithTree(this.tree);

    for (const path of removed) searchIndex.removeFile(path);
    for (const path of changed) {
      searchIndex.updateFile(path, basename(path), linkIndex.getContent(path) ?? "");
    }

    for (const file of [...this.openFiles]) {
      if (file.draft) continue;
      if (!findEntry(this.tree, file.path)) {
        // Deleted outside the app. Text typed since then is kept (the next
        // save writes the note back); otherwise the note closes.
        if (!file.dirty) this.dropOpenFile(file.path);
        continue;
      }
      const content = linkIndex.getContent(file.path);
      if (content !== undefined && !file.dirty && content !== file.lastSynced) {
        file.content = content;
        file.lastSynced = content;
      }
    }

    if (changed.length || removed.length) {
      this.noteNames = linkIndex.getAllNoteNames();
      this.indexVersion++;
    }
    this.refreshBacklinks();
    this.persistSession();
  }

  // ------------------------------------------------------------------- sync

  /**
   * Make one change that sync wants in the vault (a pulled note, a pulled
   * delete, a merge result), without ever costing the user text:
   *
   * - it runs on the write queue, so no save of ours can land in the middle;
   * - a note with unsaved text is left alone (`skipped`);
   * - the file is only replaced or deleted if it is still the version the
   *   sync pass saw (checked by the backend, right before it writes);
   * - an open note without unsaved text is given the new text *before* the
   *   file is written, so anything typed from that moment sits on top of it;
   * - `wanted` is asked when the change's turn comes, not when it is handed
   *   in: it may have stood behind a long download, and the user may have
   *   disconnected meanwhile (#182).
   *
   * A skipped change is simply looked at again on the next pass.
   */
  applySynced(change: LocalChange, wanted: () => boolean = () => true): Promise<ApplyResult> {
    const vault = this.vault;
    if (!vault) return Promise.resolve("skipped");
    const path = toAbsolute(vault.path, change.path);

    return this.enqueue(async (): Promise<ApplyResult> => {
      if (!wanted()) return "skipped";
      // A draft is not on disk; it finds itself a free name when it is saved
      const open = this.openFiles.find((f) => !f.draft && pathKey(f.path) === pathKey(path));
      if (open && (open.dirty || this.saveTimers.has(open.path))) return "skipped";

      if (change.kind === "delete") {
        // Put back here since the pass looked: the next pass sends it
        if (putBackPaths(vault.path).has(change.path)) return "skipped";
        // The phone keeps the note for a while; a computer has no list to show it in yet
        const keep = isMobile() && isNotePath(change.path) && !change.moved;
        return (await syncDelete(change.path, change.expect, keep)) ? "applied" : "skipped";
      }

      if (change.kind === "download") {
        const result = await syncDownloadBlob(change.sha, change.path, change.modified, change.expect);
        if (result.kind === "refused") throw toError(result.response, "download a file");
        return result.kind;
      }

      const before = open ? { content: open.content, lastSynced: open.lastSynced } : null;
      if (open) {
        open.content = change.text;
        open.lastSynced = change.text;
      }
      let written = false;
      try {
        written = await syncWriteText(change.path, change.text, change.modified, change.expect);
      } finally {
        if (!written && open && before) {
          // Not written. Typing done meanwhile stays (it is unsaved text now);
          // otherwise the note goes back to what it showed
          open.lastSynced = before.lastSynced;
          if (open.content === change.text) open.content = before.content;
          else open.dirty = true;
        }
      }
      return written ? "applied" : "skipped";
    });
  }

  /**
   * Bring the tree, the index and open notes in line with what a sync pass
   * wrote (`written`) and deleted (`removed`), both vault-relative.
   */
  async refreshAfterSync(written: string[], removed: string[]) {
    const vault = this.vault;
    if (!vault || (written.length === 0 && removed.length === 0)) return;
    for (const rel of [...written, ...removed]) {
      const path = toAbsolute(vault.path, rel);
      // The file's own time is the truth again (a pulled note keeps the time
      // it was edited on the other device), and its text must be re-read
      delete this.localEdits[path];
      linkIndex.markStale(path);
    }
    await this.refreshFromDisk();
  }

  /**
   * Take in files that were just added to the vault from outside the editor
   * (an import): the tree, the index and search catch up, and whoever
   * listens for changes (sync) hears of them. The files keep their own
   * modified times: nothing here counts as an edit made now.
   */
  async filesAdded() {
    if (this.ready) await this.refreshFromDisk();
    else this.addedEarly = true;
    this.announceChange();
  }

  // ------------------------------------------------------------------ notes

  /**
   * Create a note in `folder` (absolute dir path inside the vault; defaults
   * to the vault root — e.g. the file tree's per-folder "New note") and open
   * it. An existing note is never written over: a taken name gets a number.
   * Resolves to the new note's path, or null on failure.
   */
  async createNote(name: string, template?: string, folder?: string): Promise<string | null> {
    if (!this.vault) return null;
    const dir = folder ?? this.vault.path;
    const ext = noteExt(name) || ".md";
    const stem = name.slice(0, name.length - noteExt(name).length);
    try {
      const fileName = uniqueFileName(stem, ext, this.namesIn(dir));
      const filePath = await this.freePath(joinPath(dir, fileName));
      const content = applyTemplate(
        template ?? NEW_NOTE_TEMPLATE,
        getTemplateVars(noteStem(filePath)),
      );
      await writeFile(filePath, content);
      this.announceChange();
      await this.refreshTree();
      await this.openFile(filePath, basename(filePath));
      return filePath;
    } catch (e) {
      console.error("Failed to create note:", e);
      return null;
    }
  }

  /** Folder new quick notes go to (Settings → quick-notes folder; "" = the vault itself). */
  quickNoteDir(): string | null {
    if (!this.vault) return null;
    const parts = settingsStore.settings.quickNoteFolder.split(/[/\\]/).filter(Boolean);
    return joinPath(this.vault.path, ...parts);
  }

  /**
   * Open a new, unsaved note with a timestamp name in `dir` and make it the
   * active note. Synchronous on purpose: iOS only raises the keyboard when
   * the editor is focused inside the tap that asked for the note, so there
   * is no room to wait on a file write first.
   */
  createDraft(dir: string, content = ""): OpenFile | null {
    if (!this.vault) return null;
    const name = uniqueFileName(timestampName(), ".md", this.namesIn(dir));
    const path = joinPath(dir, name);
    this.openFiles.push({ path, name, content, dirty: false, lastSynced: content, draft: true });
    this.activeFilePath = path;
    this.refreshBacklinks();
    return this.openFiles[this.openFiles.length - 1];
  }

  /**
   * Apply an edit to a note's text (pin, archive, labels) and save it,
   * whether or not the note is open. Open notes are edited through their
   * buffer, so unsaved typing is kept. Resolves false if the save failed.
   */
  async editNote(path: string, edit: (content: string) => string): Promise<boolean> {
    const file = this.openFiles.find((f) => f.path === path);
    try {
      if (file) {
        const next = edit(file.content);
        if (next === file.content) return true;
        file.content = next;
        file.dirty = true;
        await this.flush(file.path);
        return true;
      }
      await this.enqueue(async () => {
        const current = await readFile(path);
        const next = edit(current);
        if (next === current) return;
        await writeFile(path, next);
        await this.reindex(path, next);
      });
      return true;
    } catch (e) {
      console.error("[vault] editNote failed:", e);
      return false;
    }
  }

  /**
   * Apply one edit (pin, archive, a label) to many notes. A note that fails
   * is named in `failed`; the others are still changed. The indexes catch up
   * once, at the end.
   *
   * The oldest note is written first. An edit is what puts a note at the top
   * of the grid, so this way they arrive there in the order they had.
   */
  async editNotes(paths: string[], edit: (content: string) => string): Promise<{ failed: string[] }> {
    const modified = new Map(this.notes.map((n) => [n.path, n.modified]));
    const oldestFirst = [...new Set(paths)]
      .map((path) => ({ path, modified: modified.get(path) ?? 0 }))
      .sort((a, b) => compareCards(b, a));
    const failed: string[] = [];

    for (const { path } of oldestFirst) {
      // An open note is changed through its buffer, so unsaved typing is kept
      if (!this.openFiles.some((f) => f.path === path)) continue;
      if (!(await this.editNote(path, edit))) failed.push(path);
    }

    await this.enqueue(async () => {
      const written: [string, string][] = [];
      for (const { path } of oldestFirst) {
        if (this.openFiles.some((f) => f.path === path)) continue;
        try {
          // Read right before the write, one by one, though it costs a round
          // trip each: with everything read first, a change made by another
          // program meanwhile would be written over
          const current = await readFile(path);
          const next = edit(current);
          if (next === current) continue;
          await writeFile(path, next);
          written.push([path, next]);
        } catch (e) {
          console.error("[vault] editNotes: a note was not changed:", e);
          failed.push(path);
        }
      }
      if (written.length > 0) await this.reindexAll(written);
    });
    return { failed };
  }

  /** Read-or-create today's daily note (no UI open). */
  private async ensureDailyNote(): Promise<{ filePath: string; fileName: string } | null> {
    if (!this.vault) return null;
    const folder = settingsStore.settings.dailyNoteFolder;
    const { filePath, fileName, title } = getDailyNotePath(this.vault.path, folder);
    const existing = await readFile(filePath).catch(() => null);
    if (existing === null) {
      const sep = this.vault.path.includes("\\") ? "\\" : "/";
      await createDirectory(`${this.vault.path}${sep}${folder}`);
      await writeFile(filePath, applyTemplate(DAILY_NOTE_TEMPLATE, getTemplateVars(title)));
      this.announceChange();
      await this.refreshTree();
    }
    return { filePath, fileName };
  }

  async openDailyNote() {
    try {
      const note = await this.ensureDailyNote();
      if (note) await this.openFile(note.filePath, note.fileName);
    } catch (e) {
      console.error("Failed to open daily note:", e);
    }
  }

  /**
   * Append text to a note. Goes through the open buffer when there is one so
   * unsaved edits are preserved; otherwise read + concat + write. The FS
   * watcher's debounced refresh only touches non-dirty buffers, so this
   * never fights the editor.
   */
  async appendToNote(path: string, text: string) {
    const file = this.openFiles.find((f) => f.path === path);
    if (file) {
      file.content = file.content + text;
      file.dirty = true;
      await this.saveFile(path);
      return;
    }
    const content = await readFile(path);
    await writeFile(path, content + text);
    this.announceChange();
  }

  /** Append to today's daily note (auto-created). Never opens or shows UI —
   * used by tray-resident capture with the main window hidden. */
  async appendToDailyNote(text: string) {
    try {
      const note = await this.ensureDailyNote();
      if (note) await this.appendToNote(note.filePath, text);
    } catch (e) {
      console.error("Failed to append to daily note:", e);
    }
  }

  /** List template files from _templates/ folder in the vault. */
  async getTemplates(): Promise<{ name: string; path: string }[]> {
    if (!this.vault) return [];
    const sep = this.vault.path.includes("\\") ? "\\" : "/";
    const templateDir = `${this.vault.path}${sep}${settingsStore.settings.templateFolder}`;
    try {
      const entries = await listFiles(templateDir);
      return entries
        .filter((e) => !e.is_dir && (e.name.endsWith(".md") || e.name.endsWith(".markdown")))
        .map((e) => ({ name: e.name.replace(/\.(md|markdown)$/, ""), path: e.path }));
    } catch {
      return []; // No _templates folder
    }
  }

  /** Create a new note from a template file. */
  async createFromTemplate(templatePath: string, noteName: string) {
    if (!this.vault) return;
    try {
      const templateContent = await readFile(templatePath);
      await this.createNote(noteName, templateContent);
    } catch (e) {
      console.error("Failed to create from template:", e);
    }
  }

  async refreshTree() {
    if (!this.vault) return;
    try {
      this.tree = await listFiles(this.vault.path);
      console.log("[vault] tree loaded:", this.tree.length, "entries");
    } catch (e) {
      console.error("[vault] refreshTree error:", e);
    }
  }

  async buildIndex() {
    if (!this.vault) return;
    try {
      // Build link index from the file tree (reads all files via Rust IPC)
      const started = performance.now();
      const { readMs, ...counts } = await linkIndex.indexVault(this.tree);
      // The time shows up in the phone's debug log: it is how long the home
      // grid waits on "Opening your notes…" (#165). "reading" is the part
      // spent waiting for the backend; the rest is parsing (#168)
      const took = Math.round(performance.now() - started);
      console.log("[vault] indexed:", counts, `in ${took} ms (reading ${readMs} ms)`);

      this.noteNames = linkIndex.getAllNoteNames();

      // Build search index from the cached content
      const files: { path: string; name: string; content: string }[] = [];
      for (const [path, content] of linkIndex.contents()) {
        const parts = path.replace(/\\/g, "/").split("/");
        files.push({ path, name: parts[parts.length - 1] ?? "", content });
      }
      searchIndex.buildIndex(files);
      console.log("[vault] search index built:", files.length, "files");
    } catch (e) {
      console.error("[vault] buildIndex error:", e);
      this.error = "Failed to build index. Search and backlinks may be unavailable.";
    }
    // Also after a failure: the notes are then listed without their text,
    // which is better than a grid that never appears
    this.indexed = true;
    this.indexVersion++;
  }

  async openFile(path: string, name: string) {
    path = stripUnc(path);
    const existing = this.openFiles.find((f) => f.path === path);
    if (existing) {
      this.activeFilePath = path;
      this.refreshBacklinks();
      this.persistSession();
      return;
    }

    try {
      const content = await readFile(path);
      if (!this.openFiles.some((f) => f.path === path)) {
        this.openFiles.push({ path, name, content, dirty: false, lastSynced: content });
      }
      this.activeFilePath = path;
      this.refreshBacklinks();
      this.persistSession();
    } catch (e) {
      console.error("[vault] openFile error:", e);
    }
  }

  /** Open a note as the only open one: the phone shows one note at a time. */
  async openOnly(path: string, name: string) {
    const target = stripUnc(path);
    for (const other of [...this.openFiles]) {
      if (other.path !== target) this.closeFile(other.path);
    }
    await this.openFile(path, name);
  }

  async navigateToNote(noteName: string) {
    const match = this.noteNames.find(
      (n) => n.name === noteName.toLowerCase(),
    );
    if (match) {
      const parts = match.path.replace(/\\/g, "/").split("/");
      const filename = parts[parts.length - 1] ?? noteName;
      await this.openFile(match.path, filename);
    }
  }

  /** Close a note. Edits still waiting on the auto-save delay are written, not dropped. */
  closeFile(path: string) {
    const file = this.openFiles.find((f) => f.path === path);
    if (!file) return;
    this.cancelSave(path);
    if (file.dirty) {
      this.enqueue(() => this.persist(file)).catch((e) =>
        console.error("[vault] save on close failed:", e),
      );
    }
    this.dropOpenFile(path);
    this.refreshBacklinks();
    this.persistSession();
  }

  updateContent(path: string, content: string) {
    const file = this.openFiles.find((f) => f.path === path);
    if (file) {
      file.content = content;
      file.dirty = true;
    }
  }

  refreshBacklinks() {
    if (!this.activeFilePath) {
      this.backlinks = [];
      return;
    }
    try {
      this.backlinks = linkIndex.getBacklinks(this.activeFileName);
    } catch (e) {
      console.error("[vault] refreshBacklinks error:", e);
      this.backlinks = [];
    }
  }
}

export const vaultStore = new VaultStore();
