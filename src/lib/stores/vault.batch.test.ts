// @vitest-environment jsdom
// Deleting, putting back, moving and editing many notes in one go (#174), on
// the phone and on the computer alike.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { addLabel } from "../mobile/selection";
import { vaultStore } from "./vault.svelte";
import { settingsStore } from "./settings.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { linkIndex } from "../services/indexer";
import { searchIndex } from "../services/search";
import { compareCards } from "../services/noteCards";
import { isPinned, setFlag } from "../services/frontmatter";
import { findEntry } from "../services/vaultTree";
import { putBackPaths } from "../services/putBack";
import { looseKey } from "../sync/plan";
import { dialogStore } from "./dialogs.svelte";

const V = MOCK_VAULT_PATH;
const WELCOME = `${V}\\Welcome.md`;
const IDEAS = `${V}\\Ideas.md`;
const BOOKS = `${V}\\inbox\\Book list.md`;
const GROCERIES = `${V}\\inbox\\Groceries.md`;
const INBOX = `${V}\\inbox`;

const onDisk = (path: string) => mockBackend.readFile(path);
const exists = (path: string) => onDisk(path).then(() => true, () => false);
const byPath = (a: { path: string }, b: { path: string }) => a.path.localeCompare(b.path);
/** Which ones were not deleted. */
const pathsOf = (failed: { path: string }[]) => failed.map(({ path }) => path);
const modifiedOf = (path: string) => vaultStore.notes.find((n) => n.path === path)?.modified;

/** Something else is being written; call the result when it is done. Done at the latest after the test. */
let done = () => {};
function busy(): () => void {
  const written = new Promise<void>((resolve) => (done = resolve));
  void vaultStore.queued(() => written);
  return done;
}

/** Open Ideas.md from a slow disk: its text has been read, and arrives when `arrives` is called. */
async function openSlowly() {
  const real = mockBackend.readFile.bind(mockBackend);
  let arrives!: () => void;
  const held = new Promise<void>((resolve) => (arrives = resolve));
  vi.spyOn(mockBackend, "readFile").mockImplementationOnce(async (path) => {
    const text = await real(path);
    await held;
    return text;
  });
  const opening = vaultStore.openOnly(IDEAS, "Ideas.md");
  await vi.waitFor(() => expect(mockBackend.readFile).toHaveBeenCalled());
  return { arrives, opening };
}

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  vaultStore.vault = null;
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  await vaultStore.init();
});

afterEach(() => {
  done();
  while (dialogStore.current) dialogStore.cancel();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("deleteNotes", () => {
  it("moves the notes to Recently deleted and forgets them everywhere", async () => {
    const { ids, failed } = await vaultStore.deleteNotes([IDEAS, BOOKS]);
    expect(ids).toHaveLength(2);
    expect(failed).toEqual([]);
    for (const path of [IDEAS, BOOKS]) {
      expect(await exists(path)).toBe(false);
      expect(linkIndex.getContent(path)).toBeUndefined();
      expect(vaultStore.notes.map((n) => n.path)).not.toContain(path);
    }
    expect(searchIndex.searchPaths("Piranesi")).toEqual([]);
    expect((await mockBackend.deletedList()).map((n) => n.path).sort()).toEqual(["Ideas.md", "inbox/Book list.md"]);
  });

  it("lists the vault and tells listeners once, however many notes go", async () => {
    const list = vi.spyOn(mockBackend, "listFiles");
    const heard = vi.fn();
    const stop = vaultStore.onLocalChange(heard);
    await vaultStore.deleteNotes([IDEAS, BOOKS, WELCOME]);
    stop();
    expect(list).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("never deletes a note outright: one that cannot be moved stays, the others go", async () => {
    const real = mockBackend.deletedPut.bind(mockBackend);
    const outright = vi.spyOn(mockBackend, "deleteFile");
    vi.spyOn(mockBackend, "deletedPut").mockImplementation(async (paths) => {
      const answers = await real(paths.filter((p) => p !== IDEAS));
      return paths.map((p) => (p === IDEAS ? { done: null, error: "disk full", gone: false, forGood: false, files: [] } : answers.shift()!));
    });
    const { ids, failed } = await vaultStore.deleteNotes([IDEAS, BOOKS]);
    expect(pathsOf(failed)).toEqual([IDEAS]);
    expect(ids).toHaveLength(1);
    expect(await exists(IDEAS)).toBe(true);
    expect(linkIndex.getContent(IDEAS)).toContain("Linked from");
    expect(vaultStore.notes.map((n) => n.path)).toContain(IDEAS);
    expect(await exists(BOOKS)).toBe(false);
    expect(outright).not.toHaveBeenCalled();
  });

  it("when the backend answers nothing at all, every note stays", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(mockBackend, "deletedPut").mockRejectedValue(new Error("no app data folder"));
    const { ids, failed } = await vaultStore.deleteNotes([IDEAS, BOOKS]);
    expect(ids).toEqual([]);
    expect(pathsOf(failed)).toEqual([IDEAS, BOOKS]);
    expect(await exists(IDEAS)).toBe(true);
    expect(vaultStore.notes.map((n) => n.path)).toContain(BOOKS);
  });

  it("keeps text typed a moment ago: it is saved first, so it can come back", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(IDEAS, "typed just now");
    vaultStore.scheduleSave(IDEAS);
    const { ids } = await vaultStore.deleteNotes([IDEAS]);
    expect(vaultStore.openFiles).toHaveLength(0);
    expect(await exists(IDEAS)).toBe(false);
    await vaultStore.restoreNotes(ids);
    expect(await onDisk(IDEAS)).toBe("typed just now");
  });

  it("a note whose last text cannot be saved stays open and is not deleted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(IDEAS, "typed just now");
    vi.spyOn(mockBackend, "writeFile").mockRejectedValue(new Error("disk full"));
    const { failed } = await vaultStore.deleteNotes([IDEAS]);
    expect(pathsOf(failed)).toEqual([IDEAS]);
    expect(await exists(IDEAS)).toBe(true);
    expect(vaultStore.openFiles[0]?.content).toBe("typed just now");
  });

  it("a save that was waiting, or a note closed meanwhile, cannot bring it back", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vi.useFakeTimers();
    vaultStore.updateContent(IDEAS, "one");
    vaultStore.scheduleSave(IDEAS);
    const deleting = vaultStore.deleteNotes([IDEAS]);
    vaultStore.updateContent(IDEAS, "two");
    vaultStore.closeFile(IDEAS);
    await deleting;
    await vi.advanceTimersByTimeAsync(5000);
    await vaultStore.flushAll();
    expect(await exists(IDEAS)).toBe(false);
  });

  it("the same for text that arrives while the note is being moved", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    const real = mockBackend.deletedPut.bind(mockBackend);
    vi.spyOn(mockBackend, "deletedPut").mockImplementation(async (paths) => {
      vaultStore.updateContent(IDEAS, "late");
      vaultStore.closeFile(IDEAS);
      return real(paths);
    });
    await vaultStore.deleteNotes([IDEAS]);
    await vaultStore.flushAll();
    expect(await exists(IDEAS)).toBe(false);
  });

  it("an unsaved new note: an empty one just goes, one with text is kept", async () => {
    const empty = vaultStore.createDraft(`${V}\\inbox`)!;
    expect(await vaultStore.deleteNotes([empty.path])).toEqual({ ids: [], failed: [] });
    expect(vaultStore.openFiles).toHaveLength(0);

    const draft = vaultStore.createDraft(`${V}\\inbox`)!;
    vaultStore.updateContent(draft.path, "a thought");
    const { ids } = await vaultStore.deleteNotes([draft.path]);
    expect(ids).toHaveLength(1);
    expect((await mockBackend.deletedList())[0].text).toBe("a thought");
  });

  it("a new note with nothing but a title is one, too, also before its first save (#213)", async () => {
    const draft = vaultStore.createDraft(`${V}\\inbox`)!;
    await vaultStore.renameToTitle(draft.path, "Dentist Thursday");
    const { ids, failed } = await vaultStore.deleteNotes([draft.path]);
    expect({ kept: ids.length, failed }).toEqual({ kept: 1, failed: [] });
    expect((await mockBackend.deletedList()).map((n) => n.path)).toEqual(["inbox/Dentist Thursday.md"]);
    await vaultStore.flushAll();
    expect(await exists(`${V}\\inbox\\Dentist Thursday.md`)).toBe(false);
  });

  it("a new note leaves the screen at once, and the next one keeps out of its way (#255)", async () => {
    const written = busy();
    const draft = vaultStore.createDraft(`${V}\\inbox`)!;
    vaultStore.updateContent(draft.path, "a thought");
    const deleting = vaultStore.deleteNotes([draft.path]);
    expect(vaultStore.openFiles).toHaveLength(0);
    const next = vaultStore.createDraft(`${V}\\inbox`)!;
    vaultStore.updateContent(next.path, "another one");
    written();
    expect((await deleting).failed).toEqual([]);
    expect(vaultStore.activeFile?.content).toBe("another one");
    await vaultStore.saveAll();
    expect(await onDisk(vaultStore.activeFilePath!)).toBe("another one");
    expect((await mockBackend.deletedList()).map((n) => n.text)).toEqual(["a thought"]);
  });

  it("nor does it take the next one along, when its name was taken meanwhile", async () => {
    const written = busy();
    const draft = vaultStore.createDraft(`${V}\\inbox`)!;
    vaultStore.updateContent(draft.path, "to be deleted");
    // From another device, in the same minute, and not listed yet
    mockBackend.setExternal(draft.path, "from the Mac");
    const deleting = vaultStore.deleteNotes([draft.path]);
    const next = vaultStore.createDraft(`${V}\\inbox`)!;
    vaultStore.updateContent(next.path, "the next thought");
    written();
    expect((await deleting).failed).toEqual([]);
    expect(vaultStore.openFiles.map((f) => f.content)).toEqual(["the next thought"]);
    await vaultStore.saveAll();
    const texts = await Promise.all(mockBackend.allFiles().map((f) => onDisk(f.path).catch(() => "a picture")));
    expect(texts.filter((text) => ["from the Mac", "the next thought", "to be deleted"].includes(text)).sort()).toEqual([
      "from the Mac",
      "the next thought",
    ]);
    expect((await mockBackend.deletedList()).map((n) => n.text)).toEqual(["to be deleted"]);
  });

  it("keeps what is being typed on a board, too", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.openFiles[0].typing = () => {
      vaultStore.openFiles[0].typing = undefined;
      vaultStore.updateContent(IDEAS, "typed on a card");
    };
    await vaultStore.deleteNotes([IDEAS]);
    expect((await mockBackend.deletedList())[0].text).toBe("typed on a card");
  });

  it("a note that is gone already is not said to be where it was", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await mockBackend.deleteFile(IDEAS); // by a sync pass that is still running
    const { ids, failed } = await vaultStore.deleteNotes([IDEAS, BOOKS]);
    expect({ kept: ids.length, failed }).toEqual({ kept: 1, failed: [] });
    expect(vaultStore.notes.map((n) => n.path)).not.toContain(IDEAS);
    expect(linkIndex.getContent(IDEAS)).toBeUndefined();
  });

  it("a new note that cannot be saved comes back with its text, once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const draft = vaultStore.createDraft(`${V}\\inbox`)!;
    vaultStore.updateContent(draft.path, "a thought");
    vi.spyOn(mockBackend, "writeFile").mockRejectedValue(new Error("disk full"));
    expect(await vaultStore.deleteNotes([draft.path])).toEqual({
      ids: [],
      failed: [{ path: draft.path, why: "what was typed last could not be saved (disk full)", forGood: false }],
    });
    expect(vaultStore.openFiles.map((f) => f.content)).toEqual(["a thought"]);
    expect(vaultStore.activeFile?.content).toBe("a thought");
    vi.restoreAllMocks();
    await vaultStore.saveAll();
    expect(await onDisk(vaultStore.activeFilePath!)).toBe("a thought");
  });

  it("nor twice, when it was being closed at that moment", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const draft = vaultStore.createDraft(`${V}\\inbox`)!;
    vaultStore.updateContent(draft.path, "a thought");
    vi.spyOn(mockBackend, "writeFile").mockRejectedValue(new Error("disk full"));
    vaultStore.closeFile(draft.path);
    expect(pathsOf((await vaultStore.deleteNotes([draft.path])).failed)).toEqual([draft.path]);
    expect(vaultStore.openFiles.map((f) => f.content)).toEqual(["a thought"]);
  });

  it("a note that is just being opened is not on the screen after it was deleted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { arrives, opening } = await openSlowly();
    await vaultStore.deleteNotes([IDEAS]);
    arrives();
    await opening;
    expect(vaultStore.openFiles).toEqual([]);
  });

  it("a note that somebody else changed meanwhile goes as it is on the disk, with what was typed here", async () => {
    await mockBackend.writeFile(IDEAS, "one\n\ntwo\n\nthree");
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(IDEAS, "one\n\ntwo\n\nthree, typed");
    await mockBackend.writeFile(IDEAS, "one, synced\n\ntwo\n\nthree");
    await vaultStore.deleteNotes([IDEAS]);
    expect((await mockBackend.deletedList())[0].text).toBe("one, synced\n\ntwo\n\nthree, typed");
  });

  it("says why a note stayed, and if it could be deleted for good", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(mockBackend, "deletedPut").mockImplementation(async (paths) =>
      paths.map((path) => ({ done: null, error: "the disk is full", gone: false, forGood: path === IDEAS, files: [] })),
    );
    expect((await vaultStore.deleteNotes([IDEAS, BOOKS])).failed).toEqual([
      { path: IDEAS, why: "the disk is full", forGood: true },
      { path: BOOKS, why: "the disk is full", forGood: false },
    ]);
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(IDEAS, "typed");
    vi.spyOn(mockBackend, "writeFile").mockRejectedValue(new Error("read-only"));
    expect((await vaultStore.deleteNotes([IDEAS])).failed).toEqual([
      { path: IDEAS, why: "what was typed last could not be saved (read-only)", forGood: false },
    ]);
  });
});

describe("while the notes are on their way out (a copy to another drive takes its time)", () => {
  /** Recently deleted takes its time. `go` lets it end: as it does, or with this reason for every path. */
  function slowly() {
    const real = mockBackend.deletedPut.bind(mockBackend);
    let go!: (error?: string) => void;
    const held = new Promise<string | undefined>((resolve) => (go = resolve));
    done = go;
    const put = vi.spyOn(mockBackend, "deletedPut").mockImplementation(async (paths) => {
      const error = await held;
      if (error === undefined) return real(paths);
      return paths.map(() => ({ done: null, error, gone: false, forGood: false, files: [] }));
    });
    return { go, started: () => vi.waitFor(() => expect(put).toHaveBeenCalled()) };
  }

  it("nothing can be typed into them any more: it would be in neither place", async () => {
    await vaultStore.openFile(BOOKS, "Book list.md");
    vaultStore.updateContent(BOOKS, "typed before");
    const { go, started } = slowly();
    const deleting = vaultStore.deleteNotes([INBOX]);
    await started();
    expect(vaultStore.openFiles).toEqual([]);
    expect(vaultStore.hasUnsaved(), "doc-md does not end in the middle of it").toBe(true);
    go();
    const { ids } = await deleting;
    expect(vaultStore.hasUnsaved()).toBe(false);
    await vaultStore.restoreNotes(ids);
    expect(await onDisk(BOOKS)).toBe("typed before");
  });

  it("nor while their last text is being saved", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(IDEAS, "typed before");
    const real = mockBackend.writeFile.bind(mockBackend);
    const open: number[] = [];
    vi.spyOn(mockBackend, "writeFile").mockImplementation(async (path, content) => {
      open.push(vaultStore.openFiles.length);
      return real(path, content);
    });
    await vaultStore.deleteNotes([IDEAS]);
    expect(open).toEqual([0]);
  });

  it("one that stays is open again as it was: its place, its text, and in front", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const path of [WELCOME, IDEAS, BOOKS]) await vaultStore.openFile(path, path.split("\\").pop()!);
    vaultStore.setActiveFile(IDEAS);
    const { go, started } = slowly();
    const deleting = vaultStore.deleteNotes([IDEAS]);
    await started();
    expect(vaultStore.openFiles.map((f) => f.path)).toEqual([WELCOME, BOOKS]);
    go("it is in use");
    await deleting;
    expect(vaultStore.openFiles.map((f) => f.path)).toEqual([WELCOME, IDEAS, BOOKS]);
    expect(vaultStore.activeFilePath).toBe(IDEAS);
    vaultStore.updateContent(IDEAS, "and it can be written to");
    await vaultStore.saveAll();
    expect(await onDisk(IDEAS)).toBe("and it can be written to");
  });

  it("but it does not take the place of what was opened meanwhile", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await vaultStore.openFile(IDEAS, "Ideas.md");
    const { go, started } = slowly();
    const deleting = vaultStore.deleteNotes([IDEAS]);
    await started();
    await vaultStore.openFile(WELCOME, "Welcome.md");
    go("it is in use");
    await deleting;
    expect(vaultStore.openFiles.map((f) => f.path)).toEqual([IDEAS, WELCOME]);
    expect(vaultStore.activeFilePath).toBe(WELCOME);
  });

  it("one in a folder on its way out cannot be opened in the middle of it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { go, started } = slowly();
    const deleting = vaultStore.deleteNotes([INBOX]);
    await started();
    const opening = vaultStore.openFile(BOOKS, "Book list.md");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(vaultStore.openFiles).toEqual([]);
    go();
    await Promise.all([deleting, opening]);
    expect(vaultStore.openFiles).toEqual([]);
    expect(dialogStore.current?.title).toContain("Book list.md could not be opened");
  });
});

describe("deleteForGood", () => {
  it.each([true, false])("says so when a part of it is still on the disk (all of it gone: %s)", async (whole) => {
    const real = mockBackend.deleteFile.bind(mockBackend);
    vi.spyOn(mockBackend, "deleteFile").mockImplementation(async (path) => (await real(path)) && whole);
    expect(await vaultStore.deleteForGood(INBOX)).toBe(true);
    expect(vaultStore.notes.map((n) => n.path)).not.toContain(BOOKS);
    expect(dialogStore.current?.title ?? "nothing").toContain(whole ? "nothing" : "still on the disk");
  });
});

describe("deleteNotes with a folder", () => {
  it("everything in it goes, is forgotten everywhere, and comes back whole", async () => {
    const before = mockBackend.allFiles();
    const text = await onDisk(BOOKS);
    vaultStore.updateContent(BOOKS, text); // not open: nothing happens
    const { ids, failed } = await vaultStore.deleteNotes([INBOX, IDEAS]);
    expect({ kept: ids.length, failed }).toEqual({ kept: 2, failed: [] });
    expect(findEntry(vaultStore.tree, INBOX)).toBeNull();
    expect([...linkIndex.contents()].map(([path]) => path).filter((path) => path.startsWith(INBOX))).toEqual([]);
    expect(searchIndex.searchPaths("Piranesi")).toEqual([]);
    expect(vaultStore.notes.some((n) => n.path.startsWith(INBOX))).toBe(false);

    expect(await vaultStore.restoreNotes(ids)).toEqual({ failed: [] });
    expect(mockBackend.allFiles().sort(byPath)).toEqual(before.sort(byPath));
    expect(linkIndex.getContent(BOOKS)).toBe(text);
    expect(searchIndex.searchPaths("Piranesi")).toContain(BOOKS);
  });

  it("a folder beside it whose name starts the same is another one", async () => {
    await mockBackend.writeFile(`${V}\\inbox 2\\Other.md`, "other");
    await vaultStore.refreshFromDisk();
    await vaultStore.deleteNotes([INBOX]);
    expect(linkIndex.getContent(`${V}\\inbox 2\\Other.md`)).toBe("other");
    expect(await exists(`${V}\\inbox 2\\Other.md`)).toBe(true);
  });

  it("open notes in it are saved first and then closed; others stay open", async () => {
    await vaultStore.openFile(BOOKS, "Book list.md");
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(BOOKS, "typed just now");
    const draft = vaultStore.createDraft(INBOX, "a new one")!;
    const { ids } = await vaultStore.deleteNotes([INBOX]);
    expect(vaultStore.openFiles.map((f) => f.path)).toEqual([IDEAS]);
    await vaultStore.restoreNotes(ids);
    expect(await onDisk(BOOKS)).toBe("typed just now");
    expect(await onDisk(draft.path)).toBe("a new one");
  });

  it("one that cannot be saved: the folder stays, with all its notes open", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await vaultStore.openFile(BOOKS, "Book list.md");
    vaultStore.updateContent(BOOKS, "typed just now");
    vi.spyOn(mockBackend, "writeFile").mockRejectedValue(new Error("disk full"));
    const { ids, failed } = await vaultStore.deleteNotes([INBOX, IDEAS]);
    expect({ kept: ids.length, failed: pathsOf(failed) }).toEqual({ kept: 1, failed: [INBOX] });
    expect(vaultStore.openFiles.map((f) => f.content)).toEqual(["typed just now"]);
    expect(await exists(GROCERIES)).toBe(true);
  });

  it("sync hears of every single file that came back", async () => {
    const { ids } = await vaultStore.deleteNotes([INBOX]);
    await vaultStore.restoreNotes(ids);
    const back = putBackPaths(V);
    for (const path of vaultStore.notes.map((n) => n.path).filter((path) => path.startsWith(INBOX))) {
      expect([...back]).toContain(looseKey(path.slice(V.length + 1).replace(/\\/g, "/")));
    }
    expect(back.size).toBeGreaterThan(3);
  });

  it("an edit made here does not stick to a note that comes back", async () => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => (now += 1000));
    await vaultStore.openFile(BOOKS, "Book list.md");
    vaultStore.updateContent(BOOKS, `${await onDisk(BOOKS)} `);
    await vaultStore.saveFile(BOOKS);
    const saved = mockBackend.allFiles().find((f) => f.path === BOOKS)!.modified;
    expect(modifiedOf(BOOKS), "shown as edited now").not.toBe(saved);
    const { ids } = await vaultStore.deleteNotes([INBOX]);
    await vaultStore.restoreNotes(ids);
    expect(modifiedOf(BOOKS)).toBe(saved);
  });
});

describe("moveEntries", () => {
  const DAILY = `${V}\\daily`;

  it("moves files and folders in one go: open notes, links, search and dates go along", async () => {
    const text = await onDisk(BOOKS);
    const modified = modifiedOf(BOOKS);
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(IDEAS, "typed just now");
    const list = vi.spyOn(mockBackend, "listFiles");
    const read = vi.spyOn(mockBackend, "readFiles");
    const heard = vi.fn();
    const stop = vaultStore.onLocalChange(heard);
    expect(await vaultStore.moveEntries([INBOX, IDEAS], DAILY)).toEqual({ moved: 2, failed: [] });
    stop();
    // Heard twice: the typed text was saved, and then all of it was moved
    expect([list, read, heard].map((spy) => spy.mock.calls.length)).toEqual([1, 0, 2]);

    const [books, ideas] = [`${DAILY}\\inbox\\Book list.md`, `${DAILY}\\Ideas.md`];
    expect(await onDisk(books)).toBe(text);
    expect(modifiedOf(books)).toBe(modified);
    expect(await onDisk(ideas)).toBe("typed just now");
    expect(vaultStore.activeFilePath).toBe(ideas);
    expect(linkIndex.getContent(ideas)).toBe("typed just now");
    expect(linkIndex.getContent(books)).toBe(text);
    expect(searchIndex.searchPaths("Piranesi")).toEqual([books]);
    expect([await exists(IDEAS), linkIndex.getContent(BOOKS)]).toEqual([false, undefined]);

    vaultStore.updateContent(ideas, "and typed after it");
    await vaultStore.flush(ideas);
    expect(await onDisk(ideas)).toBe("and typed after it");
    expect(await exists(IDEAS)).toBe(false);
  });

  it("replaces nothing: a taken name stays where it is, with the reason, and the others go", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await mockBackend.writeFile(`${DAILY}\\Ideas.md`, "another one");
    const text = await onDisk(IDEAS);
    const { moved, failed } = await vaultStore.moveEntries([IDEAS, WELCOME], DAILY);
    expect(moved).toBe(1);
    expect(failed).toEqual([{ path: IDEAS, why: '"Ideas.md" already exists' }]);
    expect([await onDisk(IDEAS), await onDisk(`${DAILY}\\Ideas.md`)]).toEqual([text, "another one"]);
    expect(linkIndex.getContent(IDEAS)).toBe(text);
  });

  it("never a folder into itself or into one inside it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const rename = vi.spyOn(mockBackend, "renameFile");
    for (const target of [INBOX, `${INBOX}\\deeper`]) {
      expect((await vaultStore.moveEntries([INBOX], target)).failed).toEqual([
        { path: INBOX, why: "a folder cannot go into itself" },
      ]);
    }
    expect(rename).not.toHaveBeenCalled();
  });

  it("what is there already is left alone, and to the top of the vault it can go as well", async () => {
    const list = vi.spyOn(mockBackend, "listFiles");
    expect(await vaultStore.moveEntries([BOOKS, GROCERIES], INBOX)).toEqual({ moved: 0, failed: [] });
    expect(list).not.toHaveBeenCalled();
    expect(await vaultStore.moveEntries([BOOKS, IDEAS], V)).toEqual({ moved: 1, failed: [] });
    expect(await exists(`${V}\\Book list.md`)).toBe(true);
  });

  it("a note whose last text cannot be saved stays where it is", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(IDEAS, "typed");
    vi.spyOn(mockBackend, "writeFile").mockRejectedValue(new Error("disk full"));
    expect((await vaultStore.moveEntries([IDEAS], DAILY)).failed).toEqual([{ path: IDEAS, why: "disk full" }]);
    expect(vaultStore.activeFile?.content).toBe("typed");
    expect(vaultStore.activeFilePath).toBe(IDEAS);
  });
});

describe("a name with a backslash (possible on a Mac and on Linux)", () => {
  it("is not moved: it would get another name", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const path = `${V}\\AC\\DC.md`;
    vaultStore.tree = [...vaultStore.tree, { name: "AC\\DC.md", path, is_dir: false }];
    const rename = vi.spyOn(mockBackend, "renameFile");
    expect((await vaultStore.moveEntries([path], INBOX)).failed).toEqual([{ path, why: "there is a \\ in its name" }]);
    expect(rename).not.toHaveBeenCalled();
  });
});

describe("restoreNotes", () => {
  it("brings back the text, the date, the search and the links", async () => {
    const text = await onDisk(IDEAS);
    const modified = modifiedOf(IDEAS);
    const { ids } = await vaultStore.deleteNotes([IDEAS]);
    const heard = vi.fn();
    const stop = vaultStore.onLocalChange(heard);
    expect(await vaultStore.restoreNotes(ids)).toEqual({ failed: [] });
    stop();
    expect(await onDisk(IDEAS)).toBe(text);
    expect(modifiedOf(IDEAS)).toBe(modified);
    expect(linkIndex.getContent(IDEAS)).toBe(text);
    expect(searchIndex.searchPaths("Linked")).toContain(IDEAS);
    expect(await mockBackend.deletedList()).toEqual([]);
    expect(heard).toHaveBeenCalled();
  });

  it("a note edited here and then deleted comes back with its own date, not the date of the delete", async () => {
    await vaultStore.editNote(IDEAS, (c) => setFlag(c, "pinned", true));
    mockBackend.setExternal(IDEAS, await onDisk(IDEAS), 1_700_000_000_000);
    const { ids } = await vaultStore.deleteNotes([IDEAS]);
    await vaultStore.restoreNotes(ids);
    expect(modifiedOf(IDEAS)).toBe(1_700_000_000_000);
  });

  it("replaces nothing: a taken name gets a number", async () => {
    const { ids } = await vaultStore.deleteNotes([IDEAS]);
    await mockBackend.writeFile(IDEAS, "a new one");
    await vaultStore.restoreNotes(ids);
    expect(await onDisk(IDEAS)).toBe("a new one");
    expect(await onDisk(`${V}\\Ideas 2.md`)).toContain("Linked from");
    expect(linkIndex.getContent(`${V}\\Ideas 2.md`)).toContain("Linked from");
  });

  it("a note whose labels cannot be changed safely is named, and the others are changed", async () => {
    const odd = "---\ntags: [a, b] # both\n---\n\nx";
    await mockBackend.writeFile(WELCOME, odd);
    const { failed } = await vaultStore.editNotes([IDEAS, WELCOME], (content) => addLabel(content, "trip"));
    expect(failed).toEqual([WELCOME]);
    expect(await mockBackend.readFile(WELCOME)).toBe(odd);
    expect(await mockBackend.readFile(IDEAS)).toContain("tags: [trip]");
  });

  it("a note put back while the notes are still being read is in the grid afterwards", async () => {
    const { ids } = await vaultStore.deleteNotes([IDEAS]);
    const read = mockBackend.readFiles.bind(mockBackend);
    vi.spyOn(mockBackend, "readFiles").mockImplementationOnce(async (paths) => {
      await vaultStore.restoreNotes(ids); // after the vault was listed, before it is indexed
      return read(paths);
    });
    await vaultStore.openVault(V); // as at a start: nothing is ready until this is done
    expect(await exists(IDEAS)).toBe(true);
    expect(vaultStore.notes.map((n) => n.path)).toContain(IDEAS);
    expect(linkIndex.getContent(IDEAS)).toContain("Linked from");
  });

  it("says which could not be put back", async () => {
    const { ids } = await vaultStore.deleteNotes([IDEAS]);
    expect(await vaultStore.restoreNotes([ids[0], "1798100000000-000999"])).toEqual({
      failed: ["1798100000000-000999"],
    });
    expect(await exists(IDEAS)).toBe(true);
  });
});

describe("editNotes", () => {
  const pin = (c: string) => setFlag(c, "pinned", true);

  it("changes every note, and tells listeners once", async () => {
    const version = vaultStore.indexVersion;
    const heard = vi.fn();
    const stop = vaultStore.onLocalChange(heard);
    expect(await vaultStore.editNotes([IDEAS, BOOKS, WELCOME], pin)).toEqual({ failed: [] });
    stop();
    for (const path of [IDEAS, BOOKS, WELCOME]) {
      expect(isPinned(await onDisk(path))).toBe(true);
      expect(isPinned(linkIndex.getContent(path)!)).toBe(true);
    }
    expect(heard).toHaveBeenCalledTimes(1);
    expect(vaultStore.indexVersion).toBe(version + 1);
  });

  it("does not write a note that has nothing to change", async () => {
    const write = vi.spyOn(mockBackend, "writeFile");
    await vaultStore.editNotes([GROCERIES, IDEAS], pin);
    expect(write.mock.calls.map(([path]) => path)).toEqual([IDEAS]);
  });

  it("the notes keep their order among themselves", async () => {
    const order = () =>
      [...vaultStore.notes].sort((a, b) => compareCards(a as never, b as never)).map((n) => n.path);
    const wanted = [IDEAS, WELCOME, BOOKS];
    const before = order().filter((p) => wanted.includes(p));
    await vaultStore.editNotes(wanted, pin);
    expect(order().slice(0, 3)).toEqual(before);
  });

  it("one that fails does not stop the others", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const real = mockBackend.writeFile.bind(mockBackend);
    vi.spyOn(mockBackend, "writeFile").mockImplementation(async (path, text) => {
      if (path === WELCOME) throw new Error("no");
      return real(path, text);
    });
    expect(await vaultStore.editNotes([IDEAS, WELCOME, BOOKS], pin)).toEqual({ failed: [WELCOME] });
    expect(isPinned(await onDisk(IDEAS))).toBe(true);
    expect(isPinned(await onDisk(BOOKS))).toBe(true);
    expect(isPinned(linkIndex.getContent(WELCOME)!)).toBe(false);
  });

  it("somebody else writes to a note in between: both changes are in it (#203)", async () => {
    const real = mockBackend.saveFile.bind(mockBackend);
    vi.spyOn(mockBackend, "saveFile").mockImplementationOnce(async (path, text, seen) => {
      await mockBackend.writeFile(IDEAS, "from another device");
      return real(path, text, seen);
    });
    expect(await vaultStore.editNotes([IDEAS, BOOKS], pin)).toEqual({ failed: [] });
    const both = "---\npinned: true\n---\n\nfrom another device";
    expect(await onDisk(IDEAS)).toBe(both);
    expect(linkIndex.getContent(IDEAS)).toBe(both);
  });

  it("leaves it to the caller to say which notes were not changed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(mockBackend, "writeFile").mockRejectedValue(new Error("disk full"));
    expect(await vaultStore.editNotes([IDEAS], pin)).toEqual({ failed: [IDEAS] });
    expect(dialogStore.current).toBeNull();
  });

  it("an open note that cannot be saved is changed on the screen, and the user hears that it is not saved (#257)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(IDEAS, "typed just now");
    vi.spyOn(mockBackend, "writeFile").mockRejectedValue(new Error("disk full"));
    expect(await vaultStore.editNotes([IDEAS], pin)).toEqual({ failed: [] });
    expect(isPinned(vaultStore.openFiles[0].content)).toBe(true);
    expect(dialogStore.current?.title).toMatch(/^Ideas\.md could not be saved: .*What you typed is still here/);
  });

  it.each([true, false])("a label list that cannot be changed safely does not stop the others (note open: %s)", async (open) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockBackend.setExternal(IDEAS, "---\ntags: [a, b] # mine\n---\n\ntext\n");
    if (open) await vaultStore.openOnly(IDEAS, "Ideas.md");
    const label = (content: string) => addLabel(content, "new");
    expect(await vaultStore.editNotes([IDEAS, BOOKS], label)).toEqual({ failed: [IDEAS] });
    expect(await onDisk(BOOKS)).toContain("new");
    expect(linkIndex.getContent(BOOKS)).toContain("new");
    expect(dialogStore.current).toBeNull();
  });

  it("a note that is just being opened shows the change", async () => {
    const { arrives, opening } = await openSlowly();
    await vaultStore.editNotes([IDEAS], pin);
    arrives();
    await opening;
    expect(isPinned(vaultStore.openFiles[0].content)).toBe(true);
  });

  it("a note that was opened while this waited its turn is changed as well", async () => {
    const written = busy();
    const editing = vaultStore.editNotes([IDEAS], pin);
    vaultStore.openFiles.push({ path: IDEAS, name: "Ideas.md", content: "typed", dirty: true, lastSynced: await onDisk(IDEAS) });
    written();
    expect(await editing).toEqual({ failed: [] });
    expect(await onDisk(IDEAS)).toBe("---\npinned: true\n---\n\ntyped");
    expect(vaultStore.openFiles[0].dirty).toBe(false);
  });

  it("an open note is changed through its text on the screen", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(IDEAS, "unsaved typing");
    await vaultStore.editNotes([IDEAS, BOOKS], pin);
    expect(vaultStore.activeFile?.content).toBe("---\npinned: true\n---\n\nunsaved typing");
    expect(await onDisk(IDEAS)).toBe("---\npinned: true\n---\n\nunsaved typing");
  });
});
