// @vitest-environment jsdom
// Reopening notes after a reload (#84) and catching up with outside changes
// when the phone app returns to the foreground (#73).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { vaultStore } from "./vault.svelte";
import { settingsStore } from "./settings.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { linkIndex } from "../services/indexer";
import { searchIndex } from "../services/search";

const V = MOCK_VAULT_PATH;
const WELCOME = `${V}\\Welcome.md`;
const IDEAS = `${V}\\Ideas.md`;
const GROCERIES = `${V}\\inbox\\Groceries.md`;

/** What a webview reload or an app restart does: all in-memory state is gone. */
async function reload() {
  vaultStore.vault = null;
  vaultStore.tree = [];
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  await vaultStore.init();
}

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  await reload();
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("reopening notes after a reload (#84)", () => {
  it("starts with nothing open when nothing was open", async () => {
    await reload();
    expect(vaultStore.openFiles).toHaveLength(0);
    expect(vaultStore.activeFilePath).toBeNull();
  });

  it("brings back the same notes with the same active one", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await vaultStore.openFile(GROCERIES, "Groceries.md");
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.setActiveFile(GROCERIES);

    await reload();

    expect(vaultStore.openFiles.map((f) => f.path)).toEqual([WELCOME, GROCERIES, IDEAS]);
    expect(vaultStore.activeFilePath).toBe(GROCERIES);
    expect(vaultStore.activeFile?.content).toContain("Oat milk");
    expect(vaultStore.activeFile?.dirty).toBe(false);
  });

  it("skips notes deleted while the app was closed, without an error", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await vaultStore.openFile(IDEAS, "Ideas.md"); // active
    await mockBackend.deleteFile(IDEAS);
    const error = vi.spyOn(console, "error");

    await reload();

    expect(vaultStore.openFiles.map((f) => f.path)).toEqual([WELCOME]);
    // The active note is gone: no empty tab, no stale pointer
    expect(vaultStore.activeFilePath).toBe(WELCOME);
    expect(error).not.toHaveBeenCalled();

    // ...and the gone note is forgotten for next time
    await reload();
    expect(vaultStore.openFiles.map((f) => f.path)).toEqual([WELCOME]);
  });

  it("follows closes, renames and deletes", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await vaultStore.openFile(IDEAS, "Ideas.md");
    await vaultStore.openFile(GROCERIES, "Groceries.md");

    vaultStore.closeFile(WELCOME);
    await vaultStore.renameNote(IDEAS, `${V}\\Sparks.md`);
    await vaultStore.deleteForGood(GROCERIES);

    await reload();
    expect(vaultStore.openFiles.map((f) => f.path)).toEqual([`${V}\\Sparks.md`]);
    expect(vaultStore.activeFilePath).toBe(`${V}\\Sparks.md`);
  });

  it("a draft is remembered only once it is a real file", async () => {
    const draft = vaultStore.createDraft(`${V}\\inbox`)!;
    await reload();
    expect(vaultStore.openFiles).toHaveLength(0);

    const again = vaultStore.createDraft(`${V}\\inbox`)!;
    vaultStore.updateContent(again.path, "now it exists");
    await vaultStore.flush(again.path);
    await reload();
    expect(vaultStore.activeFile?.content).toBe("now it exists");
    expect(draft.path).toBe(again.path); // same minute, name was never taken
  });

  it("on the phone, one note at a time, and that note comes back", async () => {
    window.history.replaceState(null, "", "/?mobile=1");
    await vaultStore.openOnly(WELCOME, "Welcome.md");
    await vaultStore.openOnly(GROCERIES, "Groceries.md");
    expect(vaultStore.openFiles.map((f) => f.path)).toEqual([GROCERIES]);

    await reload();
    expect(vaultStore.openFiles.map((f) => f.path)).toEqual([GROCERIES]);
    expect(vaultStore.activeFilePath).toBe(GROCERIES);

    // Back to the home grid, then a reload: stay on the grid
    vaultStore.closeFile(GROCERIES);
    await reload();
    expect(vaultStore.openFiles).toHaveLength(0);
  });

  it("backlinks for the reopened note are there once the index is built", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    await reload();
    expect(vaultStore.backlinks.map((b) => b.name)).toContain("Welcome");
  });
});

describe("refreshFromDisk (app back in the foreground)", () => {
  it("picks up a note changed outside the app, reading only that note", async () => {
    mockBackend.setExternal(IDEAS, "# Ideas\n\nRewritten in the Files app #fresh");
    const readOne = vi.spyOn(mockBackend, "readFile");
    const readMany = vi.spyOn(mockBackend, "readFiles");
    const version = vaultStore.indexVersion;

    await vaultStore.refreshFromDisk();

    // One backend call, for that note alone (#168: the index reads in batches)
    expect(readMany.mock.calls.map((c) => c[0])).toEqual([[IDEAS]]);
    expect(readOne).not.toHaveBeenCalled();
    expect(linkIndex.getContent(IDEAS)).toContain("Rewritten");
    expect(linkIndex.allTags.get("fresh")).toEqual([IDEAS]);
    expect(linkIndex.allTags.has("ideas")).toBe(false);
    expect(searchIndex.search("Rewritten").map((r) => r.path)).toEqual([IDEAS]);
    expect(vaultStore.indexVersion).toBeGreaterThan(version);
  });

  it("reads nothing when nothing changed", async () => {
    const read = vi.spyOn(mockBackend, "readFile");
    const version = vaultStore.indexVersion;
    await vaultStore.refreshFromDisk();
    expect(read).not.toHaveBeenCalled();
    expect(vaultStore.indexVersion).toBe(version);
  });

  it("finds new notes and forgets deleted ones", async () => {
    mockBackend.setExternal(`${V}\\inbox\\Shared.md`, "Shared from Safari #clip");
    await mockBackend.deleteFile(IDEAS);

    await vaultStore.refreshFromDisk();

    const paths = vaultStore.notes.map((n) => n.path);
    expect(paths).toContain(`${V}\\inbox\\Shared.md`);
    expect(paths).not.toContain(IDEAS);
    expect(linkIndex.allTags.get("clip")).toEqual([`${V}\\inbox\\Shared.md`]);
    expect(linkIndex.getContent(IDEAS)).toBeUndefined();
    expect(vaultStore.noteNames.map((n) => n.name)).not.toContain("ideas");
  });

  it("updates an open note that has no unsaved text", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    mockBackend.setExternal(IDEAS, "changed elsewhere");
    await vaultStore.refreshFromDisk();
    expect(vaultStore.activeFile?.content).toBe("changed elsewhere");
    expect(vaultStore.activeFile?.dirty).toBe(false);
  });

  it("saves unsaved typing first, so it is never replaced by what is on disk", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(IDEAS, "typed on the phone");
    await vaultStore.refreshFromDisk();
    expect(vaultStore.activeFile?.content).toBe("typed on the phone");
    expect(await mockBackend.readFile(IDEAS)).toBe("typed on the phone");
  });

  it("closes an open note that was deleted outside the app", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    await mockBackend.deleteFile(IDEAS);
    await vaultStore.refreshFromDisk();
    expect(vaultStore.openFiles).toHaveLength(0);
    expect(vaultStore.activeFilePath).toBeNull();
  });

  it("our own save does not count as an outside change", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(IDEAS, "saved by us");
    await vaultStore.flush(IDEAS);
    const version = vaultStore.indexVersion;

    await vaultStore.refreshFromDisk();

    expect(vaultStore.activeFile?.content).toBe("saved by us");
    expect(vaultStore.indexVersion).toBe(version);
  });

  it("overlapping refreshes do not double-count tags", async () => {
    mockBackend.setExternal(IDEAS, "now with #twice");
    await Promise.all([vaultStore.refreshFromDisk(), vaultStore.refreshFromDisk()]);
    expect(linkIndex.allTags.get("twice")).toEqual([IDEAS]);
  });
});
