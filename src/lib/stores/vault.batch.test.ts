// @vitest-environment jsdom
// Deleting, putting back and editing many notes in one go (#174). The phone
// shell: that is where deletes go to Recently deleted for now.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { addLabel } from "../mobile/selection";
import { vaultStore } from "./vault.svelte";
import { settingsStore } from "./settings.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { linkIndex } from "../services/indexer";
import { searchIndex } from "../services/search";
import { compareCards } from "../services/noteCards";
import { isPinned, setFlag } from "../services/frontmatter";

const V = MOCK_VAULT_PATH;
const WELCOME = `${V}\\Welcome.md`;
const IDEAS = `${V}\\Ideas.md`;
const BOOKS = `${V}\\inbox\\Book list.md`;
const GROCERIES = `${V}\\inbox\\Groceries.md`;

const onDisk = (path: string) => mockBackend.readFile(path);
const exists = (path: string) => onDisk(path).then(() => true, () => false);
const modifiedOf = (path: string) => vaultStore.notes.find((n) => n.path === path)?.modified;

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  window.history.replaceState(null, "", "/?mobile=1");
  vaultStore.vault = null;
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  await vaultStore.init();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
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
      return paths.map((p) => (p === IDEAS ? { done: null, error: "disk full" } : answers.shift()!));
    });
    const { ids, failed } = await vaultStore.deleteNotes([IDEAS, BOOKS]);
    expect(failed).toEqual([IDEAS]);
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
    expect(failed).toEqual([IDEAS, BOOKS]);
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
    expect(failed).toEqual([IDEAS]);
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

  it("deleting one note goes the same way", async () => {
    const outright = vi.spyOn(mockBackend, "deleteFile");
    expect(await vaultStore.deleteNote(IDEAS)).toBe(true);
    expect(outright).not.toHaveBeenCalled();
    expect(await mockBackend.deletedList()).toHaveLength(1);
  });

  it("on the computer nothing changes yet", async () => {
    window.history.replaceState(null, "", "/");
    expect(await vaultStore.deleteNote(IDEAS)).toBe(true);
    expect(await mockBackend.deletedList()).toEqual([]);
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

  it("an open note is changed through its text on the screen", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(IDEAS, "unsaved typing");
    await vaultStore.editNotes([IDEAS, BOOKS], pin);
    expect(vaultStore.activeFile?.content).toBe("---\npinned: true\n---\n\nunsaved typing");
    expect(await onDisk(IDEAS)).toBe("---\npinned: true\n---\n\nunsaved typing");
  });
});
