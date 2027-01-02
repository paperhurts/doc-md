import {
  getCurrentVault,
  setCurrentVault,
  listFiles,
  readFile,
  saveFile,
  createFile,
  deleteFile,
  deletedPut,
  deletedRestore,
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
  rootAmong,
  stripUnc,
} from "../services/paths";
import { legalPath, sanitizeTitle, timestampName, uniqueFileName } from "../services/noteNames";
import { createFree, saveNote } from "../services/noteSave";
import { compareCards, isBlankNote } from "../services/noteCards";
import { putBack } from "../services/putBack";
import { ownChanges } from "../services/ownChanges";
import { childNames, collectNotes, dirAsOnDisk, findEntry, type NoteFile } from "../services/vaultTree";
import { loadSession, saveSession } from "../services/session";
import { syncDelete, syncDownloadBlob, syncRespell, syncWriteText } from "../services/syncBackend";
import { keysUp, toAbsolute, toRelative } from "../services/paths";
import { STILL_ON_DISK } from "../services/deleted";
import { toError } from "../sync/github";
import { isNotePath, looseKey } from "../sync/plan";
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
  /** The user gave this new note a title: it is worth keeping with nothing else in it (#213). */
  titled?: boolean;
  /** The note was deleted here: a save that was still waiting must not bring it back. */
  deleted?: boolean;
  /** It could not be saved, and the user has been told (#211). */
  saveFailed?: boolean;
  /** There while text for it is being typed that is not in `content` yet: a card on its board (#239). Puts it there. */
  typing?: () => void;
}

/** Lines that are still to come into a note: a recording, which writes down what was said last after it ended (#237). */
export interface ComingWords {
  /** The note they go into. It may be closed by now. */
  note: OpenFile;
  stop(): void;
  /** Resolves when nothing more comes: to false if any of them could not be written. */
  done: Promise<boolean>;
}

/** What `deleteNotes` left where it was. */
export interface NotDeleted {
  /** As it was asked for. */
  path: string;
  why: string;
  /** It cannot be kept in Recently deleted, but it could be deleted for good. */
  forGood: boolean;
}

/** How long another vault waits for them, in ms. */
const WORDS_TIMEOUT = 10_000;

/** What went wrong, in the backend's words. */
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

class VaultStore {
  vault = $state<VaultConfig | null>(null);
  /** The backend has not said yet which vault was open last. It says so once
   * the drive with the notes answers, which can take a while (#280): until
   * then, no `vault` does not mean that none is open. */
  starting = $state(false);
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
  /** Counts what was asked to the front: of two notes on their way, the one asked for last gets there. */
  private asked = 0;
  /** How many notes have been closed and are not saved yet. */
  private closing = new Set<OpenFile>();
  /** What `finish` waits for. */
  private coming = new Set<ComingWords>();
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
  /** Files were added while that index build was reading: look again after it. */
  private addedEarly = false;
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
      this.asked++;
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
    const before = this.vault;
    this.starting = true;
    try {
      const saved = await getCurrentVault().finally(() => (this.starting = false));
      console.log("[vault] init, saved:", saved);
      // Unless another folder was chosen while the drive of this one kept us waiting
      if (saved && this.vault === before) await this.load(saved);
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
    const refuseFor = (unsaved: string[]) => {
      if (unsaved.length === 0) return;
      throw new Error(
        `Could not save ${unsaved.join(", ")}, so the other vault was not opened. What you typed is still here.`,
      );
    };
    // Before a recording is ended for it (#247)
    refuseFor(await this.saveAndName());
    const recording = this.coming.size > 0;
    refuseFor(await this.finish(WORDS_TIMEOUT));
    if (this.coming.size > 0) {
      throw new Error("The last words of a recording are still being written down. Try again in a moment.");
    }
    this.handingOver = true;
    try {
      const config = await setCurrentVault(path).catch((e) => {
        throw recording ? `${reason(e)}. The recording has ended.` : e;
      });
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
    const alreadyOpen = [...this.openFiles];
    // Nothing of the vault before may pass for this one's (#193)
    this.tree = [];
    this.listed = false;
    this.error = null;
    this.forgetFsChanges();
    this.gathering = true;
    this.addedEarly = false;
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
      // Listed again: nobody told these notes what happened to them meanwhile
      if (alreadyOpen.length > 0) await this.enqueue(() => this.showAsOnDisk(alreadyOpen));
      if (this.vault !== vault) return;
    } else {
      this.error = `The notes in this folder could not be listed: ${problem}`;
    }
    this.gathering = false;
    void this.processFsChanges();
    await this.buildIndex();
    if (this.vault !== vault) return;
    this.ready = true;
    if (this.addedEarly) {
      await this.refreshFromDisk().catch((e) => console.error("[vault] refresh failed:", e));
      if (this.vault !== vault) return;
    }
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
    if (!saved || saved.open.length === 0) {
      if (this.activeFilePath) this.persistSession();
      return;
    }

    const onDisk = new Map(collectNotes(this.tree).map((n) => [pathKey(n.path), n]));
    this.restoringSession = true;
    try {
      for (const path of saved.open) {
        // Deleted or renamed while the app was closed: skip it quietly
        const note = onDisk.get(pathKey(path));
        // Behind the others: the user may be typing in a note already (#193)
        if (note) await this.tryOpen(path, note.name, false);
        if (this.vault !== vault) return;
        if (path === saved.active && this.openAt(path)) this.activeFilePath ??= path;
      }
      this.activeFilePath ??= this.openFiles[this.openFiles.length - 1]?.path ?? null;
    } finally {
      this.restoringSession = false;
    }
    this.persistSession();
  }

  // ------------------------------------------------------------ write queue

  /** Run `task` once every earlier write has finished. `paths`: the notes it writes. */
  private enqueue<T>(task: () => Promise<T>, ...paths: string[]): Promise<T> {
    const run = this.writeQueue.then(task);
    this.writeQueue = run.catch(() => {});
    for (const path of paths) this.lastWrite.set(pathKey(path), this.writeQueue);
    return run;
  }

  /**
   * Read a note as it is once everything we are writing to it has landed.
   * What is read before that is about to be old, and a note opened with old
   * text costs the newer one with the next key (#197). Not for tasks on the
   * write queue: they would wait for themselves.
   */
  private async readNote(path: string): Promise<string> {
    // A folder it is in may be on its way to another place, or out
    const keys = keysUp(path);
    const lastWrites = () => keys.map((key) => this.lastWrite.get(key));
    for (;;) {
      const writes = lastWrites();
      await Promise.all(writes);
      const content = await readFile(path);
      if (lastWrites().every((write, i) => write === writes[i])) return content;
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
        this.saveFile(path).catch((e) => this.couldNotSave(this.openAt(path), e));
      }, settingsStore.settings.autoSaveDelay),
    );
  }

  /** Save `path` because the user asked for it. */
  async saveNow(path: string) {
    const file = this.openAt(path);
    await this.flush(path).catch((e) => this.couldNotSave(file, e, true));
  }

  /** Say so, but not again with every key, unless the user `asked` for this save (#211, #215). */
  private couldNotSave(file: OpenFile | undefined, e: unknown, asked = false) {
    console.error("[vault] save failed:", e);
    if (!file || (file.saveFailed && !asked)) return;
    file.saveFailed = true;
    void dialogStore.alert(
      `${file.name} could not be saved: ${reason(e)}. What you typed is still here, and doc-md tries again when you go on typing.`,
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
   * could not be saved. The auto-save tries them again, and tells the user if
   * it fails, too (#238). Used when the app goes to the background.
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
        this.scheduleSave(file.path);
      }
    }
    await this.writeQueue;
    return failed;
  }

  /**
   * The same, and again for what was typed, or closed, meanwhile: when this
   * resolves, nothing typed is left unsaved, except in the notes whose names
   * it resolves to. That includes what is being typed on a board, whether or
   * not its box has the cursor: WebKit may take that away without a word
   * (#245). It does not wait for the write queue to be empty: an import always
   * has a next note to write.
   */
  async saveAll(): Promise<string[]> {
    return (await this.saveEverything()).map((file) => file.name);
  }

  private async saveEverything(): Promise<OpenFile[]> {
    for (;;) {
      for (const file of this.openFiles) file.typing?.();
      const failed = await this.flushAll();
      const more = this.openFiles.some((file) => file.typing || (this.isUnsaved(file) && !failed.includes(file)));
      if (!more && this.closing.size === 0) return failed;
    }
  }

  /** `saveAll` for whoever tells the user what could not be saved: the auto-save then does not say it again. */
  private async saveAndName(): Promise<string[]> {
    const failed = await this.saveEverything();
    for (const file of failed) file.saveFailed = true;
    return failed.map((file) => file.name);
  }

  /** Have `finish` wait for these. */
  expectWords(words: ComingWords) {
    this.coming.add(words);
    void words.done.then(() => this.coming.delete(words));
  }

  /**
   * `saveAll` for the moments after which nothing can be saved any more:
   * another vault is opened, or doc-md ends (#191). Recordings end, and their
   * last words get in (#237), unless that takes longer than `patience` ms.
   * Whoever calls this tells the user what could not be saved.
   */
  async finish(patience?: number): Promise<string[]> {
    // First, so that nobody who does not want to wait for the words loses more
    await this.saveAndName();
    const coming = [...this.coming];
    for (const words of coming) words.stop();
    const lost: string[] = [];
    const ended: Promise<unknown> = Promise.all(
      coming.map(async ({ note, done }) => {
        if (!(await done)) lost.push(note.name);
      }),
    );
    const waits = coming.length > 0 && patience !== undefined;
    await (waits ? Promise.race([ended, new Promise((resolve) => setTimeout(resolve, patience))]) : ended);
    return [...new Set([...lost, ...(await this.saveAndName())])];
  }

  private isUnsaved(file: OpenFile): boolean {
    return file.dirty && !this.isNothing(file);
  }

  /** A new note without a title and with nothing in it: it is not saved, and is no loss. */
  private isNothing(file: OpenFile): boolean {
    return !!file.draft && !file.titled && isBlankNote(file.content);
  }

  /** Something typed, or said, is not on disk yet. */
  hasUnsaved(): boolean {
    if (this.closing.size > 0 || this.coming.size > 0) return true;
    return this.openFiles.some((file) => file.typing || this.isUnsaved(file));
  }

  /** Something for the note at `path` is on its way: it is being typed on its board, or was said in a recording (#248). */
  private isAwaited(path: string): boolean {
    const key = pathKey(path);
    return !!this.openAt(path)?.typing || [...this.coming].some(({ note }) => pathKey(note.path) === key);
  }

  async saveFile(path: string) {
    const file = this.openFiles.find((f) => f.path === path);
    if (file) await this.enqueue(() => this.persist(file), file.path);
  }

  /**
   * Write one open note to disk if it has anything new, then re-index it. If
   * somebody else has written to it since we last looked, the note then shows
   * both (`saveNote`, #203).
   */
  private async persist(file: OpenFile) {
    if (file.deleted) return;
    const typed = file.content;
    let text = typed;
    if (file.draft) {
      // Nothing typed yet: no file
      if (this.isNothing(file)) return;
      // The name was free when the draft opened; it may be taken by now
      const path = await createFree(file.path, () => typed);
      this.makeWay(path, [file]);
      this.retarget(file, path);
    } else if (typed === file.lastSynced) {
      // Unchanged: writing anyway would only bump the note's "last edited".
      // What another program wrote since was not shown while this looked
      // like unsaved text (#223)
      file.dirty = false;
      file.saveFailed = false;
      await this.showAsOnDisk([file]);
      return;
    } else {
      const saved = await saveNote(file.path, file.lastSynced, typed);
      text = saved.text;
      if (saved.copy) {
        void dialogStore.alert(
          `${file.name} was changed somewhere else at the same time, in the same lines. The note has your text; the other version is in "${basename(saved.copy)}", next to it.`,
        );
        // The phone has no file watcher that would list it. Not waited for:
        // it takes its turn on the write queue, and this is on it
        this.refreshFromDisk().catch((e) => console.error("[vault] refresh failed:", e));
      }
    }
    file.saveFailed = false;
    // If the user typed while the write was in flight, there is more to save.
    // It continues `typed`, not what the file holds now: with that as the
    // common ground, the next save would take the other side's lines for
    // deleted here
    file.dirty = file.content !== typed;
    file.lastSynced = file.dirty ? typed : text;
    if (!file.dirty) file.content = text;

    if (file.draft) {
      file.draft = false;
      await this.refreshTree();
      this.persistSession();
    }
    await this.reindex(file.path, text);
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
    const oldPath = file.path;
    if (oldPath === newPath) return;
    if (this.activeFilePath === oldPath) this.activeFilePath = newPath;
    file.path = newPath;
    file.name = basename(newPath);
    // Whoever opens it there waits for what is still being written (#197)
    const write = this.lastWrite.get(pathKey(oldPath));
    if (write) this.lastWrite.set(pathKey(newPath), write);
    // Its auto-save would look for the note under the old path (#208)
    if (this.saveTimers.has(oldPath)) {
      this.cancelSave(oldPath);
      this.scheduleSave(newPath);
    }
  }

  /** The open note at `path`, however that is written. */
  private openAt(path: string): OpenFile | undefined {
    return this.openFiles.find((f) => pathKey(f.path) === pathKey(path));
  }

  /**
   * The open notes that go along when `path`, a note or a folder, is moved or
   * deleted. One that is closed goes along, too, if it is not saved yet, or
   * the last words of a recording are still to come: they would be written to
   * where it was (#208, #248).
   */
  private openBelow(path: string): OpenFile[] {
    const key = pathKey(path);
    const awaited = [...this.coming].map((words) => words.note);
    return [...new Set([...this.openFiles, ...this.closing, ...awaited])].filter((f) => pathKey(f.path) === key || pathKey(f.path).startsWith(`${key}/`));
  }

  /**
   * On the write queue, so that nothing of ours is half-way through: have
   * these open notes show what their files hold now, except where something
   * was typed. The next save brings that together with the file.
   */
  private async showAsOnDisk(files: OpenFile[]) {
    for (const file of files) {
      if (file.draft || file.dirty) continue;
      const content = await readFile(file.path).catch(() => null);
      if (content === null || file.dirty || content === file.lastSynced) continue;
      file.content = content;
      file.lastSynced = content;
    }
  }

  /**
   * Names already in use in a folder, also by open notes that are not on disk,
   * or not listed yet (#219), and by closed ones that are not saved yet: if
   * that fails, they are open again (#242).
   */
  private namesIn(dir: string): string[] {
    if (!this.vault) return [];
    const ours = [...this.openFiles, ...this.closing].filter((f) => pathKey(dirname(f.path)) === pathKey(dir));
    return [...childNames(this.tree, this.vault.path, dir), ...ours.map((f) => f.name)];
  }

  /** Give an open note a free name: another note has its own. */
  private moveAside(file: OpenFile) {
    const dir = dirname(file.path);
    this.retarget(file, joinPath(dir, uniqueFileName(noteStem(file.path), noteExt(file.path), this.namesIn(dir))));
  }

  /**
   * On the write queue: `path` was free on the disk, and is the name of the
   * notes in `ours` from now on. What else is open there has no file: it is a
   * new note that was going to be called that, or another program deleted it
   * (#219). It gets another name if it holds anything that is not saved.
   */
  private makeWay(path: string, ours: OpenFile[]) {
    for (const file of this.openBelow(path)) {
      if (ours.includes(file)) continue;
      if (file.draft || file.dirty) this.moveAside(file);
      else this.dropOpenFile(file.path);
    }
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
   * Delete a file or a folder from the disk: there is no way back. Only for
   * what cannot be kept in Recently deleted (`deleteNotes`), and only once the
   * user has said so.
   *
   * Open notes are closed only once their files are gone. If that fails, they
   * stay as they are, the user is told, and this resolves to false. A new note
   * that is not on the disk is closed at once: the next one may get the same
   * name, and must not be taken for it (#255).
   */
  async deleteForGood(path: string): Promise<boolean> {
    let whole = true;
    const { vault } = this;
    const note = this.openAt(path);
    const isNew = !!note?.draft;
    if (note && isNew) {
      this.cancelSave(path);
      note.deleted = true;
      this.dropOpenFile(note.path);
    }
    try {
      await this.enqueue(async () => {
        // A new note may have been saved, and got its final name, just now
        path = note?.path ?? path;
        if (!note?.draft) whole = await this.takingAway([path], () => deleteFile(path));
        if (!isNew) this.closeDeleted(path);
      }, path);
    } catch (e) {
      console.error("Failed to delete note:", e);
      if (note && isNew && this.isOpen(vault)) {
        note.deleted = false;
        this.reopen(note);
      }
      if (!this.hasLeft(vault)) void dialogStore.alert(`${basename(path)} could not be deleted: ${reason(e)}`);
      return false;
    }

    if (!whole && !this.hasLeft(vault)) void dialogStore.alert(STILL_ON_DISK);
    await this.forgetDeleted([path]);
    this.refreshBacklinks();
    this.persistSession();
    return true;
  }

  /** These files and folders are gone: the indexes, the tree and whoever listens hear of it, once. */
  private async forgetDeleted(gone: string[]) {
    const roots = new Set(gone.map(pathKey));
    for (const path of linkIndex.removeBelow(gone)) searchIndex.removeFile(path);
    // Put back, a note has the time it was edited, not this one
    for (const path of Object.keys(this.localEdits)) {
      if (rootAmong(roots, path) !== null) delete this.localEdits[path];
    }
    this.noteNames = linkIndex.getAllNoteNames();
    this.indexVersion++;
    await this.refreshTree();
    this.announceChange();
  }

  /**
   * Delete files or folders that the user has said are to go, and have sync
   * know that it was the user (`ownChanges`). Noted down before they go: if the
   * app ends in the middle, the rest is deleted at the next start. What `stays`
   * in spite of it, or all of it after an error, is taken off the list again.
   */
  private async takingAway<T>(
    paths: string[],
    remove: (paths: string[]) => Promise<T>,
    stays: (answer: T, i: number) => boolean = () => false,
  ): Promise<T> {
    const { vault } = this;
    const files = await this.filesAt(paths);
    const noteWhatWent = vault ? ownChanges.deleting(vault.path, files.flat()) : () => {};
    try {
      const answer = await remove(paths);
      noteWhatWent(files.filter((_, i) => !stays(answer, i)).flat());
      return answer;
    } catch (e) {
      noteWhatWent([]);
      throw e;
    }
  }

  /**
   * The files at each of these paths, vault-relative: the one itself or, for a
   * folder, those that are in it at this moment. Read from the disk: the list
   * on the screen may still show what another program has just taken out of it,
   * and the user has not said yes to losing that (#188).
   */
  private async filesAt(paths: string[]): Promise<string[][]> {
    const { vault } = this;
    if (!vault) return paths.map(() => []);
    const isFile = (path: string) => findEntry(this.tree, path)?.is_dir === false;
    const tree = paths.every(isFile)
      ? this.tree
      : await listFiles(vault.path).catch((e) => {
          console.error("[vault] what is in the folder could not be read:", e);
          return [];
        });
    const filesIn = (entry: VaultEntry): string[] =>
      entry.is_dir ? (entry.children ?? []).flatMap(filesIn) : [entry.path];
    return paths.map((path) => {
      const entry = findEntry(tree, path);
      return (entry ? filesIn(entry) : [path]).flatMap((file) => toRelative(vault.path, file) ?? []);
    });
  }

  /** On the write queue: rename or move on the disk, and have sync know that it was doc-md (`ownChanges`). */
  private async moveOnDisk(from: string, to: string) {
    const { vault } = this;
    await renameFile(from, to);
    const [old, now] = [from, to].map((path) => vault && toRelative(vault.path, path));
    if (vault && old && now) ownChanges.moved(vault.path, old, now);
  }

  /**
   * On the write queue, once the file or folder at `path` is gone: close its
   * notes. A save of theirs that is still waiting writes nothing.
   */
  private closeDeleted(path: string) {
    for (const file of this.openBelow(path)) {
      this.cancelSave(file.path);
      file.deleted = true;
      this.dropOpenFile(file.path);
    }
  }

  /**
   * Move notes, or whatever else is in the file list, folders too, to Recently
   * deleted, where they can be put back for 30 days (#174). One that cannot be
   * moved there stays where it is, open if it was open, and is in `failed`,
   * with the reason; the others still go. `ids` are what `restoreNotes` takes.
   * One that is gone already (a sync pass, another program) is in neither. The
   * caller tells the user.
   *
   * All of it is one step on the write queue, so no save of ours lands in
   * the middle and the next sync pass finds every note gone. The tree and
   * the indexes catch up once, at the end.
   *
   * Open notes are closed when their turn comes, before their last text is
   * saved: a copy to another drive takes its time, and what is typed meanwhile
   * would be in neither place. A new note that is not on the disk is closed at
   * once (#255). Until it is all over they count as `closing`, so the next new
   * one does not get their name, and doc-md does not end in the middle.
   */
  async deleteNotes(paths: string[]): Promise<{ ids: string[]; failed: NotDeleted[] }> {
    // Looked up now: a note may be closed while this waits its turn, and a
    // new one gets its file, and maybe another name
    const wanted = [...new Set(paths)].map((asked) => ({
      asked,
      note: this.openBelow(asked).find((file) => pathKey(file.path) === pathKey(asked)),
    }));
    const fresh = wanted.flatMap(({ note }) => (note?.draft ? note : []));
    for (const note of fresh) {
      this.closing.add(note);
      this.dropOpenFile(note.path);
    }
    const ids: string[] = [];
    const failed: NotDeleted[] = [];
    const gone: string[] = [];
    const closed = [...fresh];

    await this.enqueue(async () => {
      const move: { asked: string; notes: OpenFile[]; path: string }[] = [];
      const before = [...this.openFiles];
      const front = { file: this.activeFile, asked: this.asked };
      const stays = (path: string, notes: OpenFile[], why: string, forGood = false) => {
        failed.push({ path, why, forGood });
        const back = notes.filter((note) => closed.includes(note) && !this.openFiles.includes(note));
        for (const note of back) {
          this.reopen(note);
          if (note.dirty) this.scheduleSave(note.path);
        }
        if (back.length === 0) return;
        // Where they were, and in front only if nothing else was asked for
        this.openFiles = [
          ...before.filter((file) => this.openFiles.includes(file)),
          ...this.openFiles.filter((file) => !before.includes(file)),
        ];
        const { file } = front;
        if (file && back.includes(file) && front.asked === this.asked) this.activeFilePath = file.path;
      };
      for (const { asked, note } of wanted) {
        // Not on the disk, and nothing in it
        if (note && this.isNothing(note)) {
          this.closeDeleted(note.path);
          continue;
        }
        const notes = this.openBelow(note?.path ?? asked);
        for (const file of notes) {
          file.typing?.();
          if (!this.openFiles.includes(file)) continue;
          closed.push(file);
          this.closing.add(file);
          this.cancelSave(file.path);
          this.dropOpenFile(file.path);
        }
        try {
          // What was typed a moment ago is part of the note that is kept
          for (const file of notes) await this.persist(file);
          move.push({ asked, notes, path: note?.path ?? asked });
        } catch (e) {
          console.error("[vault] not deleted, its last text could not be saved:", e);
          stays(asked, notes, `what was typed last could not be saved (${reason(e)})`);
        }
      }
      if (move.length === 0) return;

      let trouble = "";
      const answers = await this.takingAway(
        move.map(({ path }) => path),
        (paths) => deletedPut(paths),
        (answers, i) => !answers[i]?.done && !answers[i]?.gone,
      ).catch((e) => {
        console.error("[vault] deleting failed:", e);
        trouble = reason(e);
        return [];
      });
      move.forEach(({ asked, notes, path }, i) => {
        const answer = answers[i];
        if (!answer?.done && !answer?.gone) {
          if (answer) console.error("[vault] a note was not deleted:", answer.error);
          stays(asked, notes, answer?.error ?? trouble, answer?.forGood);
          return;
        }
        if (answer.done) ids.push(answer.done);
        gone.push(path);
        this.closeDeleted(path);
      });
    }, ...paths).finally(() => {
      for (const note of closed) this.closing.delete(note);
    });

    if (gone.length > 0) await this.forgetDeleted(gone);
    this.refreshBacklinks();
    this.persistSession();
    return { ids, failed };
  }

  /** Put entries back from Recently deleted. `failed` names the ones that are still there. */
  async restoreNotes(ids: string[]): Promise<{ failed: string[] }> {
    const vault = this.vault;
    const answers = await this.enqueue(async () => {
      const answers = await deletedRestore(ids);
      // In the same step, so no sync pass can act on the notes before it knows
      const files = answers.flatMap((answer) => answer.files);
      if (vault) {
        putBack.add(vault.path, files);
        ownChanges.putBack(vault.path, files);
      }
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
   * Rename (or move) a note or a folder. Edits still waiting on auto-save are
   * written under the old name first, and the open notes go along. Never
   * replaces an existing file: the backend refuses. If it fails, the user is
   * told why, and this resolves to false.
   */
  async renameNote(oldPath: string, newPath: string): Promise<boolean> {
    const { vault } = this;
    // The user may have typed the folder it goes to
    const dir = vault && toRelative(vault.path, dirname(newPath));
    if (vault && dir) newPath = joinPath(dirAsOnDisk(this.tree, vault.path, dir), basename(newPath));
    const openFile = this.openAt(oldPath);
    const isNote = !(findEntry(this.tree, oldPath)?.is_dir ?? false) && noteExt(oldPath) !== "";
    let onDisk = true;
    try {
      for (const file of this.openBelow(oldPath)) if (!file.draft) await this.flush(file.path);
      await this.enqueue(async () => {
        // A new note may have been saved, and got its final name, just now
        oldPath = openFile?.path ?? oldPath;
        // Not on disk yet: only the name it will be saved under changes
        onDisk = !openFile?.draft;
        if (onDisk) await this.moveOnDisk(oldPath, newPath);
        this.followMove(oldPath, newPath);
        if (openFile?.draft) {
          openFile.titled = true;
          openFile.dirty = true;
          this.scheduleSave(openFile.path);
        }
      }, oldPath, newPath);
    } catch (e) {
      console.error("Failed to rename note:", e);
      if (!this.hasLeft(vault)) void dialogStore.alert(`${basename(oldPath)} could not be renamed: ${reason(e)}`);
      return false;
    }
    if (!onDisk) return true;

    if (isNote && noteExt(newPath) !== "") {
      await this.reindexMoved([[oldPath, newPath]]);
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
   * On the write queue, once the file or folder at `from` is at `to`: its open
   * notes go along, before anything else is written.
   */
  private followMove(from: string, to: string) {
    const moved = this.openBelow(from);
    this.makeWay(to, moved);
    for (const file of moved) this.retarget(file, to + file.path.slice(from.length));
  }

  /**
   * Have the indexes follow notes, and folders of notes, that were moved. Their
   * text is known, so nothing is read again.
   */
  private async reindexMoved(moves: [from: string, to: string][]) {
    const targets = new Map(moves.map(([from, to]) => [pathKey(from), to]));
    const roots = new Set(targets.keys());
    const newPathOf = (path: string) => {
      const root = rootAmong(roots, path);
      if (root === null) return null;
      // Counted from the end: `path` may be written another way than `from`
      return targets.get(root) + path.slice(path.length - (pathKey(path).length - root.length));
    };
    for (const [path, content] of [...linkIndex.contents()]) {
      const newPath = newPathOf(path);
      if (newPath === null) continue;
      linkIndex.removeFile(path);
      searchIndex.removeFile(path);
      const text = this.openAt(newPath)?.lastSynced ?? content;
      await linkIndex.indexFile(newPath, text);
      searchIndex.updateFile(newPath, basename(newPath), text);
    }
    for (const path of Object.keys(this.localEdits)) {
      const newPath = newPathOf(path);
      if (newPath === null) continue;
      this.localEdits[newPath] = this.localEdits[path];
      delete this.localEdits[path];
    }
    this.noteNames = linkIndex.getAllNoteNames();
    this.indexVersion++;
  }

  /**
   * Move files and folders into `folder` (absolute; the vault or a folder in
   * it), each under the name it has (#174). Nothing is ever replaced: one whose
   * name is taken there stays where it is and is named in `failed`, with the
   * reason; the others still go. What is in `folder` already is left alone.
   * The caller tells the user.
   *
   * All of it is one step on the write queue, and the tree and the indexes
   * catch up once, at the end.
   */
  async moveEntries(paths: string[], folder: string): Promise<{ moved: number; failed: { path: string; why: string }[] }> {
    const moves: [from: string, to: string][] = [];
    const failed: { path: string; why: string }[] = [];
    const wanted = [...new Set(paths)].filter((path) => pathKey(dirname(path)) !== pathKey(folder));
    await this.enqueue(async () => {
      for (const from of wanted) {
        const to = joinPath(folder, basename(from));
        try {
          if (rootAmong(new Set([pathKey(from)]), folder) !== null) throw new Error("a folder cannot go into itself");
          // Possible on a Mac and on Linux; `basename` would take a part of the name for all of it
          if (findEntry(this.tree, from)?.name.includes("\\")) throw new Error("there is a \\ in its name");
          // What was typed a moment ago is written under the old name
          for (const file of this.openBelow(from)) {
            if (file.draft) continue;
            file.typing?.();
            await this.persist(file);
          }
          await this.moveOnDisk(from, to);
        } catch (e) {
          console.error("[vault] not moved:", e);
          failed.push({ path: from, why: reason(e) });
          continue;
        }
        this.followMove(from, to);
        moves.push([from, to]);
      }
    }, ...paths);
    if (moves.length > 0) {
      await this.reindexMoved(moves);
      await this.refreshTree();
      // Notes that were not read yet are looked for in their old place
      if (!this.indexed) await this.buildIndex();
      this.refreshBacklinks();
      this.persistSession();
      this.announceChange();
    }
    return { moved: moves.length, failed };
  }

  /**
   * Rename a note to the title the user typed, in the same folder. The title
   * is made a legal file name and numbered if another note has it. Resolves
   * to the note's path afterwards (unchanged for an empty, unusable or
   * identical title), or null when the rename failed; the user is told.
   */
  async renameToTitle(path: string, rawTitle: string): Promise<string | null> {
    const stem = sanitizeTitle(rawTitle);
    if (!stem && rawTitle.trim()) void dialogStore.alert(`A note cannot be called "${rawTitle.trim()}".`);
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

    if (!vault || allPaths.length === 0) return;
    // Another program (or a sticky note, or a pasted image) changed the vault
    this.announceChange();

    const mdPaths = allPaths.filter(
      (p) => p.endsWith(".md") || p.endsWith(".markdown"),
    );

    console.log("[vault] fs-change:", kinds.join(","), allPaths.length, "paths,", mdPaths.length, "markdown");

    // Always refresh tree — folder creates/renames/deletes matter too
    const listed = (await this.refreshTree()) === null;
    if (this.vault !== vault) return;
    if (listed) await this.enqueue(() => this.followCapitals(vault));

    // Of a folder that was renamed, moved or deleted, only its own name is
    // reported, not the notes in it (#241)
    if (listed && mdPaths.length < allPaths.length) {
      const { changed, removed } = await linkIndex.syncWithTree(this.tree);
      if (this.vault !== vault) return;
      this.searchLikeIndex(changed, removed);
    }

    // Re-index the notes that were named
    const inTree = listed ? new Set(collectNotes(this.tree).map((note) => pathKey(note.path))) : null;
    for (const filePath of mdPaths) {
      try {
        // A disk that ignores capitals still opens a note by the name it had (#232)
        if (inTree && !inTree.has(pathKey(filePath))) throw new Error("not there any more");
        const content = await this.readNote(filePath);
        if (this.vault !== vault) return;

        // Update open file content if changed externally. Skip when the read
        // matches what we last wrote — that's the watcher echoing our own
        // save, and pushing it into the editor disturbs the user for nothing.
        const openFile = this.openAt(filePath);
        if (openFile && !openFile.dirty && content !== openFile.lastSynced) {
          openFile.content = content;
          openFile.lastSynced = content;
        }

        await linkIndex.indexFile(filePath, content);
        searchIndex.updateFile(filePath, basename(filePath), content);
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

  /** Have search follow what `linkIndex.syncWithTree` found. */
  private searchLikeIndex(changed: string[], removed: string[]) {
    for (const path of removed) searchIndex.removeFile(path);
    for (const path of changed) {
      searchIndex.updateFile(path, basename(path), linkIndex.getContent(path) ?? "");
    }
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

    this.searchLikeIndex(changed, removed);

    await this.enqueue(() => this.updateOpenNotes(vault));
    if (this.vault !== vault) return;

    if (changed.length || removed.length) {
      this.noteNames = linkIndex.getAllNoteNames();
      this.indexVersion++;
    }
    this.refreshBacklinks();
    this.persistSession();
  }

  /**
   * `refreshFromDisk` for the open notes. What was listed and read there is
   * older by now than what sync, a rename or the first save of a new note may
   * have written (#207). So it only says which notes to look at again, here on
   * the write queue, where none of these can happen meanwhile.
   */
  private async updateOpenNotes(vault: VaultConfig) {
    if (!(await this.followCapitals(vault))) return;
    // Deleted outside the app. Text typed since then is kept (the next save
    // writes the note back); otherwise the note closes
    for (const file of this.missing()) if (!file.dirty && !this.isAwaited(file.path)) this.dropOpenFile(file.path);
    await this.showAsOnDisk(
      this.openFiles.filter((f) => (linkIndex.getContent(f.path) ?? f.lastSynced) !== f.lastSynced),
    );
  }

  /** Open notes that are not where they were, by the last listing. */
  private missing(): OpenFile[] {
    return this.openFiles.filter((f) => !f.draft && !findEntry(this.tree, f.path));
  }

  /**
   * On the write queue: an open note that another program renamed, or whose
   * folder it renamed, only in its capitals goes along. Where these do not
   * tell names apart, the note can still be read and saved under the old name,
   * and a click in the tree would open it a second time (#232). False if the
   * vault could not be listed: "could not look" is not "gone".
   */
  private async followCapitals(vault: VaultConfig): Promise<boolean> {
    if (this.missing().length === 0) return true;
    if ((await this.refreshTree()) !== null || this.vault !== vault) return false;
    const notes = collectNotes(this.tree);
    for (const file of this.missing()) {
      const key = pathKey(file.path).toLowerCase();
      const now = notes.find((note) => pathKey(note.path).toLowerCase() === key);
      // Only a disk that does not tell capitals apart still has it under the old name
      if (!now || !(await readFile(file.path).then(() => true, () => false))) continue;
      const other = this.openAt(now.path);
      if (!other) this.retarget(file, now.path);
      else if (!file.dirty && !this.isAwaited(file.path)) {
        // Clicked in the tree under its new name meanwhile: once is enough (#256)
        if (this.activeFilePath === file.path) this.activeFilePath = other.path;
        this.dropOpenFile(file.path);
      }
    }
    this.persistSession();
    return this.vault === vault;
  }

  // ------------------------------------------------------------------- sync

  /**
   * Make one change that sync wants in the vault (a pulled note, a pulled
   * delete, a merge result), without ever costing the user text:
   *
   * - it runs on the write queue, so no save of ours can land in the middle;
   * - a note with unsaved text is left alone (`skipped`), and one with a card
   *   that is being typed is not deleted (#239);
   * - the file is only replaced or deleted if it is still the version the
   *   sync pass saw (checked by the backend, right before it writes);
   * - an open note without unsaved text is given the new text *before* the
   *   file is written, so anything typed from that moment sits on top of it;
   * - a rename in capitals takes the open notes along, unsaved text and all;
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

    if (change.kind === "respell") {
      const newPath = toAbsolute(vault.path, change.to);
      return this.enqueue(async (): Promise<ApplyResult> => {
        if (!wanted() || !(await syncRespell(change.path, change.to))) return "skipped";
        // No text changes, so what is typed but not saved goes along
        for (const file of this.openBelow(path)) this.retarget(file, newPath + file.path.slice(path.length));
        return "applied";
      }, path, newPath);
    }

    return this.enqueue(async (): Promise<ApplyResult> => {
      if (!wanted()) return "skipped";
      const open = openNote();
      if (open && (open.dirty || this.saveTimers.has(open.path))) return "skipped";

      if (change.kind === "delete") {
        if (this.isAwaited(path)) return "skipped";
        // Put back here since the pass looked: the next pass sends it
        if (putBack.get(vault.path).has(looseKey(change.path))) return "skipped";
        // A note is kept in Recently deleted for a while, here as well (#174)
        const keep = isNotePath(change.path) && !change.moved;
        return (await syncDelete(change.path, change.expect, keep)) ? "applied" : "skipped";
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
    if (this.ready) await this.refreshFromDisk();
    else this.addedEarly = true;
    this.announceChange();
  }

  // ------------------------------------------------------------------ notes

  /**
   * Create a note in `folder` (absolute dir path inside the vault; defaults
   * to the vault root — e.g. the file tree's per-folder "New note") and open
   * it. `name` is what the user typed: it may lead into a folder
   * ("Work/Plan"), and what no file name can have is taken out (#202). An
   * existing note is never written over: a taken name gets a number.
   * Resolves to the new note's path, or null on failure; the user is told.
   */
  async createNote(name: string, template?: string, folder?: string): Promise<string | null> {
    const { vault } = this;
    if (!vault) return null;
    const folders = legalPath(name, ".md");
    const last = folders.pop();
    if (!last) {
      void dialogStore.alert(`A note cannot be called "${name}".`);
      return null;
    }
    const typedDir = [toRelative(vault.path, folder ?? vault.path) ?? "", ...folders].join("/");
    try {
      const dir = await this.typedDir(vault, typedDir);
      const fileName = uniqueFileName(noteStem(last), noteExt(last), this.namesIn(dir));
      const filePath = await createFree(joinPath(dir, fileName), (path) =>
        applyTemplate(template ?? NEW_NOTE_TEMPLATE, getTemplateVars(noteStem(path))),
      );
      this.announceChange();
      await this.refreshTree();
      if (this.hasLeft(vault)) return null;
      await this.openFile(filePath, basename(filePath));
      return filePath;
    } catch (e) {
      console.error("Failed to create note:", e);
      if (!this.hasLeft(vault)) void dialogStore.alert(`"${name}" could not be created: ${reason(e)}`);
      return null;
    }
  }

  /** `dirAsOnDisk`, which has to know the folders: also right after the start, before they are listed (#206). */
  private async typedDir(vault: VaultConfig, typed: string): Promise<string> {
    if (this.listed) return dirAsOnDisk(this.tree, vault.path, typed);
    // Not through `refreshTree`: after a first listing that failed, it opens
    // the vault again, which begins with an empty tree (#243)
    const tree = await listFiles(vault.path).catch(() => null);
    if (tree && this.vault === vault && !this.listed && !this.gathering) void this.listAgain();
    return dirAsOnDisk(tree ?? this.tree, vault.path, typed);
  }

  /** Folder new quick notes go to (Settings → quick-notes folder; "" = the vault itself). */
  quickNoteDir(): string | null {
    if (!this.vault) return null;
    return dirAsOnDisk(this.tree, this.vault.path, settingsStore.settings.quickNoteFolder.trim());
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
    this.asked++;
    this.activeFilePath = path;
    this.refreshBacklinks();
    return this.openFiles[this.openFiles.length - 1];
  }

  /**
   * Apply an edit to a note's text (pin, archive, labels) and save it,
   * whether or not the note is open. Open notes are edited through their
   * buffer, so unsaved typing is kept. Resolves false if the save failed; the
   * user is told (#212).
   */
  async editNote(path: string, edit: (content: string) => string): Promise<boolean> {
    const { vault } = this;
    const file = this.openFiles.find((f) => f.path === path);
    try {
      if (file) {
        if (this.editOpen(file, edit)) await this.flush(file.path);
        return true;
      }
      await this.enqueue(async () => {
        const text = await this.rewrite(path, edit);
        if (text !== null) await this.reindex(path, text);
      }, path);
      return true;
    } catch (e) {
      if (file) {
        this.couldNotSave(file, e, true);
      } else {
        console.error("[vault] editNote failed:", e);
        if (!this.hasLeft(vault)) void dialogStore.alert(`${basename(path)} could not be changed: ${reason(e)}`);
      }
      return false;
    }
  }

  /**
   * Edit an open note in its buffer, so that unsaved typing is kept. True if
   * that changed anything, and it has to be saved.
   */
  private editOpen(file: OpenFile, edit: (content: string) => string): boolean {
    const next = edit(file.content);
    if (next === file.content) return false;
    file.content = next;
    file.dirty = true;
    return true;
  }

  /**
   * Apply one edit (pin, archive, a label) to many notes. A note that is not
   * changed is named in `failed`, and the caller tells the user; the others
   * still are. An open one that cannot be saved is changed on the screen: the
   * user hears here that this, and what else was typed in it, is not saved.
   * The indexes catch up once, at the end.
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
    // An open note shows the change at once; it is saved in its turn
    const edited = new Map<string, OpenFile>();
    for (const { path } of oldestFirst) {
      const file = this.openAt(path);
      if (!file) continue;
      try {
        this.editOpen(file, edit);
        edited.set(path, file);
      } catch {
        // A label list that cannot be changed safely: fails again in its turn
      }
    }

    await this.enqueue(async () => {
      const written: [string, string][] = [];
      for (const { path } of oldestFirst) {
        try {
          // One that was opened, or could not be closed, while this waited its turn
          const late = edited.has(path) ? undefined : this.openAt(path);
          if (late) this.editOpen(late, edit);
          const file = edited.get(path) ?? late;
          if (file) {
            await this.persist(file).catch((e) => this.couldNotSave(file, e, true));
          } else {
            const text = await this.rewrite(path, edit);
            if (text !== null) written.push([path, text]);
          }
        } catch (e) {
          console.error("[vault] editNotes: a note was not changed:", e);
          failed.push(path);
        }
      }
      if (written.length > 0) await this.reindexAll(written);
    }, ...paths);
    return { failed };
  }

  /**
   * On the write queue: change the text of a note that is not open. Resolves
   * to the new text, or to null if `edit` leaves it as it is. If somebody
   * else writes to it in between, `edit` gets their text (#203).
   */
  private async rewrite(path: string, edit: (content: string) => string): Promise<string | null> {
    for (;;) {
      const current = await readFile(path);
      const next = edit(current);
      if (next === current) return null;
      if ((await saveFile(path, next, current)).kind === "saved") return next;
    }
  }

  /** Create today's daily note if it is not there (no UI open). */
  private async ensureDailyNote(): Promise<{ filePath: string; fileName: string } | null> {
    if (!this.vault) return null;
    const folder = await this.typedDir(this.vault, settingsStore.settings.dailyNoteFolder.trim());
    const { filePath, fileName, title } = getDailyNotePath(folder, "");
    if (await createFile(filePath, applyTemplate(DAILY_NOTE_TEMPLATE, getTemplateVars(title)))) {
      this.announceChange();
      await this.refreshTree();
    }
    return { filePath, fileName };
  }

  async openDailyNote() {
    const { vault } = this;
    try {
      const note = await this.ensureDailyNote();
      if (note && !this.hasLeft(vault)) await this.openFile(note.filePath, note.fileName);
    } catch (e) {
      console.error("Failed to open daily note:", e);
      if (!this.hasLeft(vault)) void dialogStore.alert(`Today's daily note could not be created: ${reason(e)}`);
    }
  }

  /**
   * Append text to a note. Goes through the open buffer when there is one so
   * unsaved edits are preserved; otherwise read + concat + write. The FS
   * watcher's debounced refresh only touches non-dirty buffers, so this
   * never fights the editor.
   */
  async appendToNote(path: string, text: string) {
    const file = this.openAt(path);
    if (file) {
      file.content = file.content + text;
      file.dirty = true;
      await this.saveFile(file.path);
      return;
    }
    await this.enqueue(() => this.rewrite(path, (content) => content + text), path);
    this.announceChange();
  }

  /** Append to today's daily note (auto-created). Never opens or shows UI —
   * used by tray-resident capture with the main window hidden. */
  async appendToDailyNote(text: string) {
    let open: OpenFile | undefined;
    try {
      const note = await this.ensureDailyNote();
      if (!note) return;
      open = this.openAt(note.filePath);
      await this.appendToNote(note.filePath, text);
    } catch (e) {
      // It is in the open note, only not on the disk yet (#257)
      if (open) return this.couldNotSave(open, e, true);
      console.error("Failed to append to daily note:", e);
      void dialogStore.alert(`Nothing could be added to today's daily note: ${reason(e)}`);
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
      void dialogStore.alert(`${basename(templatePath)} could not be read: ${reason(e)}`);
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
      return reason(e);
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
    const problem = await this.tryOpen(path, name, true);
    if (problem !== null) void dialogStore.alert(`${name} could not be opened: ${problem}`);
  }

  /**
   * The same without a message: resolves to what went wrong, or null. In
   * front only if `front`, and if nothing else was asked for while it was read.
   */
  private async tryOpen(path: string, name: string, front: boolean): Promise<string | null> {
    path = stripUnc(path);
    const asked = front ? ++this.asked : -1;
    const existing = this.openAt(path);
    if (existing) {
      if (front) this.activeFilePath = existing.path;
      this.refreshBacklinks();
      this.persistSession();
      return null;
    }

    const { vault } = this;
    try {
      const content = await this.readNote(path);
      // Another vault was opened: this note is not one of its notes
      if (!this.isOpen(vault)) return null;
      if (!this.openAt(path)) this.openFiles.push({ path, name, content, dirty: false, lastSynced: content });
      if (asked === this.asked) this.activeFilePath = this.openAt(path)?.path ?? null;
      this.refreshBacklinks();
      this.persistSession();
      return null;
    } catch (e) {
      console.error("[vault] openFile error:", e);
      // Refused because another vault is being opened: not worth a word (#201)
      return this.hasLeft(vault) ? null : reason(e);
    }
  }

  /** Open a note as the only open one: the phone shows one note at a time. */
  async openOnly(path: string, name: string) {
    const closeAllBut = (front: string | null) => {
      for (const other of [...this.openFiles]) if (other.path !== front) this.closeFile(other.path);
    };
    closeAllBut(this.openAt(path)?.path ?? null);
    await this.openFile(path, name);
    // Another one may have been tapped meanwhile
    closeAllBut(this.activeFilePath);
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
      this.closing.add(file);
      this.enqueue(() => this.persist(file), path)
        .catch((e) => {
          console.error("[vault] save on close failed:", e);
          if (!this.isOpen(vault)) return;
          this.reopen(file);
          file.saveFailed = true;
          void dialogStore.alert(`Could not save ${file.name}: ${reason(e)}. It is open again, with what you typed.`);
        })
        .finally(() => this.closing.delete(file));
    }
    this.dropOpenFile(path);
    this.refreshBacklinks();
    this.persistSession();
  }

  /** `vault` is still the open one, perhaps listed again since (`listAgain`). */
  private isOpen(vault: VaultConfig | null): boolean {
    return this.vault?.path === vault?.path;
  }

  /** Another vault is being opened, or is open by now: nothing about `vault` is worth a message any more. */
  private hasLeft(vault: VaultConfig | null): boolean {
    return this.handingOver || !this.isOpen(vault);
  }

  /** Put a closed note back, as it was: it could not be saved. */
  private reopen(file: OpenFile) {
    const inFront = this.activeFilePath;
    if (this.openAt(file.path)) this.moveAside(file);
    this.activeFilePath = inFront;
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
