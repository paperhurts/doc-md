// @vitest-environment jsdom
// One file has one path (#144). The backend lists a vault under the path it was
// opened with (`build_tree` in commands/files.rs, which has the tests for
// links, network shares and the long Windows form), so what the tree hands to
// the store is what an open note is known by.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { vaultStore } from "./vault.svelte";
import { settingsStore } from "./settings.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { searchIndex } from "../services/search";
import { findEntry } from "../services/vaultTree";
import { dirname, joinPath } from "../services/paths";
import type { VaultEntry } from "../types";

const V = MOCK_VAULT_PATH;
const IDEAS = `${V}\\Ideas.md`;
const SPARKS = `${V}\\Sparks.md`;
const exists = (path: string) =>
  mockBackend.readFile(path).then(
    () => true,
    () => false,
  );

/** What the file tree hands to the store for a note: the entry as listed. */
function treeEntry(path: string): VaultEntry {
  const entry = findEntry(vaultStore.tree, path);
  if (!entry) throw new Error(`not in the tree: ${path}`);
  return entry;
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
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a note from the tree", () => {
  it("the open note and its tree entry have one and the same path", async () => {
    const entry = treeEntry(IDEAS);
    await vaultStore.openFile(entry.path, entry.name);
    // The file tree marks the open note by comparing exactly these two
    expect(treeEntry(IDEAS).path).toBe(vaultStore.activeFilePath);
  });

  it("deleting an open note from the tree closes its tab, and a waiting save cannot bring it back", async () => {
    const entry = treeEntry(IDEAS);
    await vaultStore.openFile(entry.path, entry.name);
    vi.useFakeTimers();
    vaultStore.updateContent(IDEAS, "typed, then deleted");
    vaultStore.scheduleSave(IDEAS);

    expect(await vaultStore.deleteForGood(entry.path)).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);

    expect(vaultStore.openFiles).toHaveLength(0);
    expect(vaultStore.activeFilePath).toBeNull();
    expect(await exists(IDEAS)).toBe(false);
  });

  it("renaming an open note from the tree moves its tab, and the next save goes to the new name", async () => {
    const entry = treeEntry(IDEAS);
    await vaultStore.openFile(entry.path, entry.name);

    const target = joinPath(dirname(entry.path), "Sparks.md");
    expect(await vaultStore.renameNote(entry.path, target)).toBe(true);
    expect(vaultStore.openFiles.map((f) => f.path)).toEqual([SPARKS]);
    expect(vaultStore.activeFilePath).toBe(SPARKS);

    vaultStore.updateContent(SPARKS, "typed after the rename");
    await vaultStore.flush(SPARKS);
    expect(await mockBackend.readFile(SPARKS)).toBe("typed after the rename");
    expect(await exists(IDEAS)).toBe(false);
  });

  it("a note that was edited is in the search results once", async () => {
    const entry = treeEntry(IDEAS);
    await vaultStore.openFile(entry.path, entry.name);
    // A word that is in the note before the edit and after it: the index
    // was built from the tree, the save re-indexes under the open note's path
    vaultStore.updateContent(IDEAS, "# Ideas\n\nLinked from [[Welcome]], and edited.\n");
    await vaultStore.flush(IDEAS);

    expect(searchIndex.search("Linked").map((r) => r.path)).toEqual([IDEAS]);
  });
});
