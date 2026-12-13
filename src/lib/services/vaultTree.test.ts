import { describe, it, expect } from "vitest";
import { findEntry, childNames, collectNotes, collectFolders } from "./vaultTree";
import type { VaultEntry } from "../types";

const tree: VaultEntry[] = [
  {
    name: "inbox",
    path: "/v/inbox",
    is_dir: true,
    children: [
      { name: "Milk.md", path: "/v/inbox/Milk.md", is_dir: false, modified: 7 },
      { name: "photo.png", path: "/v/inbox/photo.png", is_dir: false, modified: 8 },
      {
        name: "old",
        path: "/v/inbox/old",
        is_dir: true,
        children: [{ name: "Eggs.md", path: "/v/inbox/old/Eggs.md", is_dir: false, modified: 3 }],
      },
    ],
  },
  {
    name: "attachments",
    path: "/v/attachments",
    is_dir: true,
    children: [{ name: "a.png", path: "/v/attachments/a.png", is_dir: false }],
  },
  { name: "empty", path: "/v/empty", is_dir: true },
  { name: "Welcome.markdown", path: "/v/Welcome.markdown", is_dir: false },
];

describe("vaultTree", () => {
  it("collects markdown files from the whole tree with their times", () => {
    expect(collectNotes(tree)).toEqual([
      { path: "/v/inbox/Milk.md", name: "Milk.md", modified: 7 },
      { path: "/v/inbox/old/Eggs.md", name: "Eggs.md", modified: 3 },
      { path: "/v/Welcome.markdown", name: "Welcome.markdown", modified: 0 },
    ]);
  });

  it("finds an entry at any depth", () => {
    expect(findEntry(tree, "/v/inbox/old/Eggs.md")?.name).toBe("Eggs.md");
    expect(findEntry(tree, "/v/inbox")?.is_dir).toBe(true);
    expect(findEntry(tree, "/v/nope.md")).toBeNull();
  });

  it("matches across a UNC prefix and mixed separators", () => {
    const win: VaultEntry[] = [
      { name: "a.md", path: "\\\\?\\C:\\vault\\a.md", is_dir: false },
    ];
    expect(findEntry(win, "C:\\vault\\a.md")?.name).toBe("a.md");
    expect(findEntry(win, "C:/vault/a.md")?.name).toBe("a.md");
  });

  it("lists the names directly inside a folder or the vault root", () => {
    expect(childNames(tree, "/v", "/v")).toEqual(["inbox", "attachments", "empty", "Welcome.markdown"]);
    expect(childNames(tree, "/v", "/v/inbox")).toEqual(["Milk.md", "photo.png", "old"]);
    expect(childNames(tree, "/v", "/v/empty")).toEqual([]);
    expect(childNames(tree, "/v", "/v/not-there")).toEqual([]);
  });

  it("lists folders that hold notes, with depth and counts", () => {
    expect(collectFolders(tree)).toEqual([
      { path: "/v/inbox", name: "inbox", depth: 0, notes: 2 },
      { path: "/v/inbox/old", name: "old", depth: 1, notes: 1 },
    ]);
  });
});
