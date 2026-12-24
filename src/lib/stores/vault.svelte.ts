import {
  getCurrentVault,
  setCurrentVault,
  listFiles,
  readFile,
  writeFile,
  createFile,
  deleteFile,
  renameFile,
  startWatching,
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
import { dialogStore } from "./dialogs.svelte";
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
import { isBlankNote } from "../services/noteCards";
import { childNames, collectNotes, findEntry, type NoteFile } from "../services/vaultTree";
import { loadSession, saveSession } from "../services/session";
import { syncDelete, syncDownloadBlob, syncWriteText } from "../services/syncBackend";
import { toAbsolute } from "../services/paths";
import { toError } from "../sync/github";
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
  /** What is wrong with the open vault, in words for the user (shown above its files). */
  error = $state<string | null>(null);
  /** The files of the open vault have been listed at least once: an empty
   * `tree` means an empty vault only then, and only then are the open notes
   * all of those to remember for the next start (#193). */
  listed = $state(false);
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
  /** The last write handed to the queue for each path (by `pathKey`), ended or not: see `readNote`. */
  private lastWrite = new Map<string, Promise<unknown>>();
  /** How many notes have been closed and are not saved yet. */
  private closing = 0;
  /** Tail of the downloads sync makes. They take turns too, but not with the writes. */
  private downloads: Promise<unknown> = Promise.resolve();
  /** Tail of the `openVault` queue: the backend is told one vault at a time, so the last choice wins. */
  private switching: Promise<unknown> = Promise.resolve();
  /** Tail of the file watcher's queue: it is started for one vault at a time. */
  private watching: Promise<void> = Promise.resolve();
  private restoringSession = false;
  /** The backend is being told about another vault, and then takes no more
   * writes for this one: nothing may be typed in that moment (#191). */
  handingOver = $state(false);
  /** Changes on disk are only gathered until the vault is listed and its notes are open again (#192). */
  private gathering = false;
  /** False until the open vault's first index build is done; refreshFromDisk and sync wait for it. */
  ready = $state(false);
  /** Called after anything in the vault changed on this device (sync pushes a while later). */
  private changeListeners = new Set<() => void>();
  /** Called once a vault is open and indexed, at start-up and after a vault switch. */
  private readyListeners = new Set<() => void>();
  /** Called the moment another vault takes the place of the open one, before any of it is loaded. */
  private openingListeners = new Set<() => void>();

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
    try {
      const saved = await getCurrentVault();
      console.log("[vault] init, saved:", saved);
      if (saved) await this.load(saved);
    } catch (e) {
      console.error("[vault] init error:", e);
    }
  }

  /**
   * Open a vault in place of the one that is open. Resolves to null when that
   * is done, or to the reason, in words for the user, why the vault that was
   * open still is.
   */
  async openVault(path: string): Promise<string | null> {
    const accepted = this.switching.then(() => this.handOver(path));
    this.switching = accepted.catch(() => {});
    try {
      const { loading } = await accepted;
      await loading;
      return null;
    } catch (e) {
      console.error("Failed to open vault:", e);
      return e instanceof Error ? e.message : `This folder could not be opened: ${e}`;
    }
  }

  /**
   * Save everything, then tell the backend about the other vault. From then on
   * it takes no more writes for this one, so the editor is locked meanwhile
   * (EditorPane). The open notes stay where they are until it has agreed: what
   * reads, changes or remembers them goes on as usual, and if it refuses,
   * nothing has happened (#191).
   */
  private async handOver(path: string): Promise<{ loading: Promise<void> }> {
    const unsaved = await this.saveAll();
    if (unsaved.length > 0) {
      throw new Error(
        `Could not save ${unsaved.join(", ")}, so the other vault was not opened. What you typed is still here.`,
      );
    }
    this.handingOver = true;
    try {
      const config = await setCurrentVault(path);
      this.openFiles = [];
      this.activeFilePath = null;
      // Not waited for: the next vault may be chosen while this one is read
      return { loading: this.load(config) };
    } finally {
      this.handingOver = false;
    }
  }

  /**
   * List and index the vault that has just become the open one. It takes a
   * while on a large or slow one, and yet another vault may be opened before
   * it has ended. This one then stops where it is, and whatever it was still
   * waiting for is dropped: every step that waits looks at `this.vault` again
   * before it touches anything, because all of it now belongs to the other
   * vault (#189).
   *
   * Watched before it is read: a change that comes later than the watcher is
   * heard of, and one that came earlier is in what is read (#192).
   */
  private async load(config: VaultConfig) {
    this.ready = false;
    this.indexed = false;
    this.vault = config;
    const { vault } = this;
    // Nothing of the vault before may pass for this one's (#193)
    this.tree = [];
    this.listed = false;
    this.error = null;
    this.forgetFsChanges();
    this.gathering = true;
    this.announce(this.openingListeners, "opening");
    await this.startFileWatcher();
    if (this.vault !== vault) return;
    const problem = await this.refreshTree();
    if (this.vault !== vault) return;
    if (problem === null) {
      this.listed = true;
      // Reopen first: the note you were in shows up while the index builds
      await this.restoreSession();
      if (this.vault !== vault) return;
    } else {
      this.error = `The notes in this folder could not be listed: ${problem}`;
    }
    this.gathering = false;
    void this.processFsChanges();
    await this.buildIndex();
    if (this.vault !== vault) return;
    this.ready = true;
    this.refreshBacklinks();
    this.announceReady();
  }

  /** The first listing failed: once more. What was opened since stays open. */
  async listAgain() {
    if (this.vault && !this.listed) await this.load({ ...this.vault });
  }

  // -------------------------------------------------------------- listeners

  /** Run `listener` whenever a vault is open and indexed (now, if one already is). Returns an unsubscribe. */
  onVaultReady(listener: () => void): () => void {
    this.readyListeners.add(listener);
    if (this.vault && this.ready) listener();
    return () => this.readyListeners.delete(listener);
  }

  /**
   * Run `listener` as soon as another vault (or the same one again) is the
   * open one. Its files are not listed yet: this is the moment to let go of
   * whatever belongs to the vault before. Returns an unsubscribe.
   */
  onVaultOpening(listener: () => void): () => void {
    this.openingListeners.add(listener);
    return () => this.openingListeners.delete(listener);
  }

  /** Run `listener` after any change to the vault made on this device. Returns an unsubscribe. */
  onLocalChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  private announceReady() {
    this.announce(this.readyListeners, "ready");
  }

  private announceChange() {
    this.announce(this.changeListeners, "change");
  }

  /** Tell every listener; one that fails does not keep the others from hearing it. */
  private announce(listeners: Set<() => void>, what: string) {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (e) {
        console.error(`[vault] ${what} listener failed:`, e);
      }
    }
  }

  // ---------------------------------------------------------------- session

  /** Remember the open notes (#84). Drafts are not on disk, so they are left out. */
  private persistSession() {
    // Until the notes of last time are open again, these are not all of them
    if (!this.vault || !this.listed || this.restoringSession) return;
    const saved = this.openFiles.filter((f) => !f.draft);
    const active = saved.some((f) => f.path === this.activeFilePath) ? this.activeFilePath : null;
    saveSession(this.vault.path, { open: saved.map((f) => f.path), active });
  }

  /** Reopen the notes that were open last time, skipping any that are gone. */
  private async restoreSession() {
    const { vault } = this;
    if (!vault) return;
    const saved = loadSession(vault.path);
    // Opened while the vault was being listed: that one stays in front
    const wanted = this.activeFilePath;
    if (!saved || saved.open.length === 0) {
      if (wanted) this.persistSession();
      return;
    }

    const onDisk = new Map(collectNotes(this.tree).map((n) => [pathKey(n.path), n]));
    this.restoringSession = true;
    try {
      for (const path of saved.open) {
        // Deleted or renamed while the app was closed: skip it quietly
        const note = onDisk.get(pathKey(path));
        if (note) await this.tryOpen(path, note.name);
        if (this.vault !== vault) return;
      }
      const active = wanted ?? saved.active;
      if (active && this.openFiles.some((f) => f.path === active)) {
        this.activeFilePath = active;
      }
    } finally {
      this.restoringSession = false;
    }
    this.persistSession();
  }

  // ------------------------------------------------------------ write queue

  /** Run `task` once every earlier write has finished. `path`: the note it writes. */
  private enqueue<T>(task: () => Promise<T>, path?: string): Promise<T> {
    const run = this.writeQueue.then(task);
    this.writeQueue = run.catch(() => {});
    if (path !== undefined) this.lastWrite.set(pathKey(path), this.writeQueue);
    return run;
  }

  /**
   * Read a note as it is once everything we are writing to it has landed.
   * What is read before that is about to be old, and a note opened with old
   * text costs the newer one with the next key (#197). Not for tasks on the
   * write queue: they would wait for themselves.
   */
  private async readNote(path: string): Promise<string> {
    const key = pathKey(path);
    for (;;) {
      const write = this.lastWrite.get(key);
      await write;
      const content = await readFile(path);
      if (this.lastWrite.get(key) === write) return content;
    }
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
   * typed until then is on disk, except for the notes it resolves to: those
   * could not be saved. Used when the app goes to the background.
   */
  async flushAll(): Promise<OpenFile[]> {
    const failed: OpenFile[] = [];
    for (const file of [...this.openFiles]) {
      this.cancelSave(file.path);
      if (!file.dirty) continue;
      try {
        await this.enqueue(() => this.persist(file), file.path);
      } catch (e) {
        console.error("[vault] flush failed:", e);
        failed.push(file);
      }
    }
    await this.writeQueue;
    return failed;
  }

  /**
   * The same, and again for what was typed, or closed, meanwhile: when this
   * resolves, nothing typed is left unsaved, except in the notes whose names
   * it resolves to. For the moments after which nothing can be saved any more:
   * another vault is opened, or doc-md ends (#191). It does not wait for the
   * write queue to be empty: an import always has a next note to write.
   */
  async saveAll(): Promise<string[]> {
    for (;;) {
      const failed = await this.flushAll();
      const more = this.openFiles.some((file) => this.isUnsaved(file) && !failed.includes(file));
      if (!more && this.closing === 0) return failed.map((file) => file.name);
    }
  }

  private isUnsaved(file: OpenFile): boolean {
    // A new note with nothing in it is not saved, and is no loss
    return file.dirty && !(file.draft && isBlankNote(file.content));
  }

  /** Something typed is not on disk yet. */
  hasUnsaved(): boolean {
    return this.closing > 0 || this.openFiles.some((file) => this.isUnsaved(file));
  }

  async saveFile(path: string) {
    const file = this.openFiles.find((f) => f.path === path);
    if (file) await this.enqueue(() => this.persist(file), file.path);
  }

  /** Write one open note to disk if it has anything new, then re-index it. */
  private async persist(file: OpenFile) {
    const written = file.content;
    if (file.draft) {
      // Nothing typed yet: no file
      if (isBlankNote(written)) return;
      // The name was free when the draft opened; it may be taken by now
      this.retarget(file, await this.createFree(file.path, () => written));
    } else if (written === file.lastSynced) {
      // Unchanged: writing anyway would only bump the note's "last edited"
      file.dirty = false;
      return;
    } else {
      await writeFile(file.path, written);
    }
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
  private async reindex(path: string, content: string) {
    this.localEdits[path] = Date.now();
    this.announceChange();
    try {
      await linkIndex.indexFile(path, content);
      searchIndex.updateFile(path, basename(path), content);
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

  /**
   * Create a note at `path`, or at the first numbered variant of it that is
   * free. Resolves to where it is. Looking for the name and taking it are one
   * step in the backend, so nothing that is there is ever written over (#198).
   */
  private async createFree(path: string, contentFor: (path: string) => string): Promise<string> {
    const dir = dirname(path);
    const stem = noteStem(path);
    const ext = noteExt(path);
    let candidate = path;
    for (let n = 2; !(await createFile(candidate, contentFor(candidate))); n++) {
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

  /** Delete a note (or, from the desktop tree, a folder). Resolves false if the delete failed. */
  async deleteNote(path: string): Promise<boolean> {
    const open = this.openFiles.find((f) => f.path === path);
    const isDir = findEntry(this.tree, path)?.is_dir ?? false;

    // Drop the buffer and its pending save first: a save landing after the
    // delete would bring the file straight back
    this.cancelSave(path);
    if (open) this.dropOpenFile(path);

    if (!open?.draft) {
      try {
        await this.enqueue(() => deleteFile(path), path);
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
      await this.enqueue(() => renameFile(oldPath, newPath), oldPath);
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

  private startFileWatcher(): Promise<void> {
    this.watching = this.watching.then(() => this.watchVault());
    return this.watching;
  }

  /** Watch the vault that is open by now, instead of the one before. */
  private async watchVault() {
    // Stop any existing watcher listener
    if (this.fsUnlisten) {
      this.fsUnlisten();
      this.fsUnlisten = null;
    }
    const { vault } = this;
    if (!vault) return;

    try {
      await startWatching(vault.path);

      this.fsUnlisten = await listenEvent<{ kind: string; paths: string[]; vault?: string }>(
        "fs-change",
        (payload) => {
          // Until the next vault has a watcher of its own, this one goes on,
          // and what it reported last may arrive after the change
          const ours = payload.vault === undefined || payload.vault === vault.path;
          if (this.vault === vault && ours) this.handleFsChange(payload);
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

  /** Drop the changes that are still being gathered: they are taken care of, or about the vault before. */
  private forgetFsChanges() {
    clearTimeout(this.fsDebounce);
    this.fsPendingPaths.clear();
    this.fsPendingKinds.clear();
  }

  private async processFsChanges() {
    if (this.gathering) return; // `load` comes back for them
    const { vault } = this;
    const allPaths = [...this.fsPendingPaths];
    const kinds = [...this.fsPendingKinds];
    this.forgetFsChanges();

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
        const content = await this.readNote(filePath);
        if (this.vault !== vault) return;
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
        // File was likely deleted
        if (this.vault !== vault) return;
        linkIndex.removeFile(filePath);
        searchIndex.removeFile(filePath);
      }
    }
    if (this.vault !== vault) return;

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
    const { vault } = this;
    if (!vault || !this.ready) return;
    // Our own unsaved text goes to disk first, so nothing read back is older
    await this.flushAll();
    await this.refreshTree();
    if (this.vault !== vault) return;
    const { changed, removed } = await linkIndex.syncWithTree(this.tree);
    if (this.vault !== vault) return;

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
   *   in: it may have waited, and the user may have disconnected meanwhile (#182);
   * - a download (a picture, mostly) has a queue of its own, so that saving
   *   never waits for the network (#197). The backend looks at the file again
   *   right before it puts the new one in its place.
   *
   * A skipped change is simply looked at again on the next pass.
   */
  applySynced(change: LocalChange, wanted: () => boolean = () => true): Promise<ApplyResult> {
    const vault = this.vault;
    if (!vault) return Promise.resolve("skipped");
    const path = toAbsolute(vault.path, change.path);
    // A draft is not on disk; it finds itself a free name when it is saved
    const openNote = () => this.openFiles.find((f) => !f.draft && pathKey(f.path) === pathKey(path));

    if (change.kind === "download") {
      const run = this.downloads.then(async (): Promise<ApplyResult> => {
        // Notes come as text. An open one whose new version is not text could
        // not be shown, and the next save would write over it
        if (!wanted() || openNote()) return "skipped";
        const result = await syncDownloadBlob(change.sha, change.path, change.modified, change.expect);
        if (result.kind === "refused") throw toError(result.response, "download a file");
        return result.kind;
      });
      this.downloads = run.catch(() => {});
      return run;
    }

    return this.enqueue(async (): Promise<ApplyResult> => {
      if (!wanted()) return "skipped";
      const open = openNote();
      if (open && (open.dirty || this.saveTimers.has(open.path))) return "skipped";

      if (change.kind === "delete") {
        return (await syncDelete(change.path, change.expect)) ? "applied" : "skipped";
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
    }, path);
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
    await this.refreshFromDisk();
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
      const filePath = await this.createFree(joinPath(dir, fileName), (path) =>
        applyTemplate(template ?? NEW_NOTE_TEMPLATE, getTemplateVars(noteStem(path))),
      );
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
    if (!this.vault || this.handingOver) return null;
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
      }, path);
      return true;
    } catch (e) {
      console.error("[vault] editNote failed:", e);
      return false;
    }
  }

  /** Create today's daily note if it is not there (no UI open). */
  private async ensureDailyNote(): Promise<{ filePath: string; fileName: string } | null> {
    if (!this.vault) return null;
    const folder = settingsStore.settings.dailyNoteFolder;
    const { filePath, fileName, title } = getDailyNotePath(this.vault.path, folder);
    if (await createFile(filePath, applyTemplate(DAILY_NOTE_TEMPLATE, getTemplateVars(title)))) {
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
      void dialogStore.alert(`Today's daily note could not be created: ${e}`);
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
    await this.enqueue(async () => writeFile(path, (await readFile(path)) + text), path);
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
      void dialogStore.alert(`Nothing could be added to today's daily note: ${e}`);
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

  /** List the vault again. Resolves to what went wrong, or null; the list stays as it was then. */
  async refreshTree(): Promise<string | null> {
    const { vault } = this;
    if (!vault) return null;
    try {
      const tree = await listFiles(vault.path);
      if (this.vault !== vault) return null;
      this.tree = tree;
      console.log("[vault] tree loaded:", this.tree.length, "entries");
      // The first listing had failed: the rest of opening the vault can be done now (#193)
      if (!this.listed && !this.gathering) void this.listAgain();
      return null;
    } catch (e) {
      console.error("[vault] refreshTree error:", e);
      return e instanceof Error ? e.message : String(e);
    }
  }

  async buildIndex() {
    const { vault } = this;
    if (!vault) return;
    try {
      // Build link index from the file tree (reads all files via Rust IPC)
      const started = performance.now();
      const { readMs, ...counts } = await linkIndex.indexVault(this.tree);
      if (this.vault !== vault) return;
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

  /** Open a note, or bring it to the front. If it cannot be read, the user is told (#201). */
  async openFile(path: string, name: string) {
    const problem = await this.tryOpen(path, name);
    if (problem !== null) void dialogStore.alert(`${name} could not be opened: ${problem}`);
  }

  /** The same without a message: resolves to what went wrong, or null. */
  private async tryOpen(path: string, name: string): Promise<string | null> {
    path = stripUnc(path);
    const existing = this.openFiles.find((f) => f.path === path);
    if (existing) {
      this.activeFilePath = path;
      this.refreshBacklinks();
      this.persistSession();
      return null;
    }

    const { vault } = this;
    try {
      const content = await this.readNote(path);
      // Another vault was opened: this note is not one of its notes
      if (!this.isOpen(vault)) return null;
      if (!this.openFiles.some((f) => f.path === path)) {
        this.openFiles.push({ path, name, content, dirty: false, lastSynced: content });
      }
      this.activeFilePath = path;
      this.refreshBacklinks();
      this.persistSession();
      return null;
    } catch (e) {
      console.error("[vault] openFile error:", e);
      return e instanceof Error ? e.message : String(e);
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

  /**
   * Close a note. Edits still waiting on the auto-save delay are written, not
   * dropped, and if that fails the note is opened again (#191).
   */
  closeFile(path: string) {
    const file = this.openFiles.find((f) => f.path === path);
    if (!file) return;
    this.cancelSave(path);
    if (file.dirty) {
      const { vault } = this;
      this.closing++;
      this.enqueue(() => this.persist(file), path)
        .catch((e) => {
          console.error("[vault] save on close failed:", e);
          if (!this.isOpen(vault)) return;
          this.reopen(file);
          void dialogStore.alert(`Could not save ${file.name}: ${e}. It is open again, with what you typed.`);
        })
        .finally(() => this.closing--);
    }
    this.dropOpenFile(path);
    this.refreshBacklinks();
    this.persistSession();
  }

  /** `vault` is still the open one, perhaps listed again since (`listAgain`). */
  private isOpen(vault: VaultConfig | null): boolean {
    return this.vault?.path === vault?.path;
  }

  /** Put a closed note back, as it was: it could not be saved. */
  private reopen(file: OpenFile) {
    if (this.openFiles.some((f) => f.path === file.path)) {
      // Both are new notes, named after the minute they were started in
      const dir = dirname(file.path);
      const name = uniqueFileName(noteStem(file.path), noteExt(file.path), this.namesIn(dir));
      file.path = joinPath(dir, name);
      file.name = name;
    }
    this.openFiles.push(file);
    // The phone shows only the note in front
    this.activeFilePath ??= file.path;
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
