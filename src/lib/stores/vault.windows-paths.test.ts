// @vitest-environment jsdom
// Windows spells the same file two ways (#144). The Rust side lists the vault
// from a canonicalized root, so every path in the tree arrives with the
// extended-length prefix (`\\?\C:\vault\a.md`), while an open note carries the
// path without it. These tests make the mock vault answer the way Windows
// does and check that the store still treats both spellings as one file.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { vaultStore } from "./vault.svelte";
import { settingsStore } from "./settings.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { searchIndex } from "../services/search";
import { collectFiles, findEntry, plainPaths } from "../services/vaultTree";
import { dirname, joinPath } from "../services/paths";
import type { VaultEntry } from "../types";

const V = MOCK_VAULT_PATH;
const IDEAS = `${V}\\Ideas.md`;
const SPARKS = `${V}\\Sparks.md`;
const PREFIX = "\\\\?\\";

const withPrefix = (path: string) => (path.startsWith(PREFIX) ? path : PREFIX + path);
const withoutPrefix = (path: string) => (path.startsWith(PREFIX) ? path.slice(PREFIX.length) : path);
const prefixed = (entries: VaultEntry[]): VaultEntry[] =>
  entries.map((e) => ({
    ...e,
    path: withPrefix(e.path),
    children: e.children && prefixed(e.children),
  }));

const exists = (path: string) =>
  mockBackend.readFile(path).then(
    () => true,
    () => false,
  );

/**
 * Make the mock vault behave like the Windows backend: the tree comes back
 * with the prefix on every path, and a command is happy with either spelling.
 */
function actLikeWindows() {
  const real = {
    listFiles: mockBackend.listFiles.bind(mockBackend),
    readFile: mockBackend.readFile.bind(mockBackend),
    writeFile: mockBackend.writeFile.bind(mockBackend),
    deleteFile: mockBackend.deleteFile.bind(mockBackend),
    renameFile: mockBackend.renameFile.bind(mockBackend),
  };
  vi.spyOn(mockBackend, "listFiles").mockImplementation(async (dir) =>
    prefixed(await real.listFiles(withoutPrefix(dir))),
  );
  vi.spyOn(mockBackend, "readFile").mockImplementation((p) => real.readFile(withoutPrefix(p)));
  vi.spyOn(mockBackend, "writeFile").mockImplementation((p, text) => real.writeFile(withoutPrefix(p), text));
  vi.spyOn(mockBackend, "deleteFile").mockImplementation((p) => real.deleteFile(withoutPrefix(p)));
  vi.spyOn(mockBackend, "renameFile").mockImplementation((from, to) =>
    real.renameFile(withoutPrefix(from), withoutPrefix(to)),
  );
}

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
  actLikeWindows();
  await vaultStore.init();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("plainPaths", () => {
  it("takes the prefix off every entry, nested ones too", () => {
    const tree: VaultEntry[] = [
      {
        name: "inbox",
        path: "\\\\?\\C:\\vault\\inbox",
        is_dir: true,
        children: [{ name: "a.md", path: "\\\\?\\C:\\vault\\inbox\\a.md", is_dir: false, modified: 5 }],
      },
      { name: "b.md", path: "\\\\?\\C:\\vault\\b.md", is_dir: false },
    ];
    expect(plainPaths(tree)).toEqual([
      {
        name: "inbox",
        path: "C:\\vault\\inbox",
        is_dir: true,
        children: [{ name: "a.md", path: "C:\\vault\\inbox\\a.md", is_dir: false, modified: 5 }],
      },
      { name: "b.md", path: "C:\\vault\\b.md", is_dir: false },
    ]);
  });

  it("leaves paths that have no prefix as they are", () => {
    const tree: VaultEntry[] = [
      { name: "a.md", path: "/Users/sid/vault/a.md", is_dir: false },
      { name: "b.md", path: "C:\\vault\\b.md", is_dir: false },
    ];
    expect(plainPaths(tree)).toEqual(tree);
  });
});

describe("a vault listed the way Windows lists it", () => {
  it("is kept without the prefix", () => {
    const files = collectFiles(vaultStore.tree);
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((p) => p.startsWith(PREFIX))).toEqual([]);
    expect(files).toContain(IDEAS);
  });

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

    expect(await vaultStore.deleteNote(entry.path)).toBe(true);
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
