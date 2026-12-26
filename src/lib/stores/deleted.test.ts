// @vitest-environment jsdom
// Undo and the Recently deleted list (#174).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { deletedStore, UNDO_MS } from "./deleted.svelte";
import { vaultStore } from "./vault.svelte";
import { settingsStore } from "./settings.svelte";
import { dialogStore } from "./dialogs.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";

const V = MOCK_VAULT_PATH;
const IDEAS = `${V}\\Ideas.md`;
const WELCOME = `${V}\\Welcome.md`;
const BOOKS = `${V}\\inbox\\Book list.md`;
const exists = (path: string) => mockBackend.readFile(path).then(() => true, () => false);
const DAY = 86_400_000;

deletedStore.start();

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  deletedStore.resetForTests();
  while (dialogStore.current) dialogStore.cancel();
  window.history.replaceState(null, "", "/?mobile=1");
  vaultStore.vault = null;
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  await vaultStore.init();
  await deletedStore.settled();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("Undo", () => {
  it("puts back everything the last delete took", async () => {
    expect(await deletedStore.deleteNotes([IDEAS, BOOKS])).toEqual([]);
    expect(deletedStore.undoCount).toBe(2);
    await deletedStore.undo();
    expect(deletedStore.undoCount).toBe(0);
    expect((await exists(IDEAS)) && (await exists(BOOKS))).toBe(true);
    expect(dialogStore.current).toBeNull();
  });

  it("is about the last delete only; the one before stays in the list", async () => {
    await deletedStore.deleteNotes([IDEAS]);
    await deletedStore.deleteNotes([BOOKS]);
    expect(deletedStore.undoCount).toBe(1);
    await deletedStore.undo();
    expect(await exists(BOOKS)).toBe(true);
    expect(await exists(IDEAS)).toBe(false);
    await deletedStore.load();
    expect(deletedStore.notes?.map((n) => n.path)).toEqual(["Ideas.md"]);
  });

  it("goes away by itself, counted from the last delete, and the notes stay in the list", async () => {
    vi.useFakeTimers();
    await deletedStore.deleteNotes([IDEAS]);
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1000);
    await deletedStore.deleteNotes([BOOKS]);
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1000);
    expect(deletedStore.undoCount).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(deletedStore.undoCount).toBe(0);
    expect(await mockBackend.deletedList()).toHaveLength(2);
  });

  it("tapped twice, it puts back once", async () => {
    const restore = vi.spyOn(mockBackend, "deletedRestore");
    await deletedStore.deleteNotes([IDEAS]);
    await Promise.all([deletedStore.undo(), deletedStore.undo()]);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(dialogStore.current).toBeNull();
  });

  it("offers nothing when nothing was deleted, and names what stayed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(mockBackend, "deletedPut").mockRejectedValue(new Error("no"));
    expect(await deletedStore.deleteNotes([IDEAS])).toEqual([IDEAS]);
    expect(deletedStore.undoCount).toBe(0);
  });

  it("says so when a note could not be put back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await deletedStore.deleteNotes([IDEAS]);
    vi.spyOn(mockBackend, "deletedRestore").mockResolvedValue([{ done: null, error: "no" }]);
    void deletedStore.undo();
    await vi.waitFor(() => expect(dialogStore.current?.title).toContain("could not be put back"));
  });
});

describe("the list", () => {
  it("shows the last deleted first, and follows putting back and deleting for good", async () => {
    await deletedStore.deleteNotes([IDEAS]);
    await deletedStore.deleteNotes([BOOKS]);
    await deletedStore.deleteNotes([WELCOME]);
    await deletedStore.load();
    expect(deletedStore.notes?.map((n) => n.path)).toEqual(["Welcome.md", "inbox/Book list.md", "Ideas.md"]);
    const id = (path: string) => deletedStore.notes!.find((n) => n.path === path)!.id;

    await deletedStore.putBack([id("Ideas.md")]);
    expect(deletedStore.notes?.map((n) => n.path)).toEqual(["Welcome.md", "inbox/Book list.md"]);
    expect(await exists(IDEAS)).toBe(true);

    await deletedStore.removeForGood([id("Welcome.md")]);
    expect(deletedStore.notes?.map((n) => n.path)).toEqual(["inbox/Book list.md"]);
    expect(await mockBackend.deletedList()).toHaveLength(1);
    expect(await exists(WELCOME)).toBe(false);
  });

  it("Undo is not offered for notes that were put back or deleted for good from the list", async () => {
    await deletedStore.deleteNotes([IDEAS, BOOKS]);
    await deletedStore.load();
    const [first, second] = deletedStore.notes!;
    await deletedStore.putBack([first.id]);
    expect(deletedStore.undoCount).toBe(1);
    await deletedStore.removeForGood([second.id]);
    expect(deletedStore.undoCount).toBe(0);
  });

  it("a note that is gone already is no failure, one that stays is", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await deletedStore.deleteNotes([IDEAS]);
    await deletedStore.load();
    await deletedStore.removeForGood(["1798100000000-000999"]);
    expect(dialogStore.current).toBeNull();
    vi.spyOn(mockBackend, "deletedRemove").mockResolvedValue(0);
    void deletedStore.removeForGood([deletedStore.notes![0].id]);
    await vi.waitFor(() => expect(dialogStore.current?.title).toContain("1 note could not be deleted for good"));
  });

  it("a list that cannot be read is not an empty list", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(mockBackend, "deletedList").mockRejectedValue(new Error("no"));
    await deletedStore.load();
    expect(deletedStore.notes).toBeNull();
    expect(deletedStore.unreadable).toBe(true);
  });
});

describe("thirty days", () => {
  it("what is older goes once the notes are open, the rest stays", async () => {
    mockBackend.setDeleted("Old.md", "x", Date.now() - 31 * DAY);
    mockBackend.setDeleted("Fresh.md", "x", Date.now() - 29 * DAY);
    await vaultStore.init();
    await deletedStore.settled();
    expect((await mockBackend.deletedList()).map((n) => n.path)).toEqual(["Fresh.md"]);
  });
});
