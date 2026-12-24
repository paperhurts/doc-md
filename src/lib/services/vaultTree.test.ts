import { describe, it, expect } from "vitest";
import {
  findEntry,
  childNames,
  collectNotes,
  collectFolders,
  folderAsOnDisk,
  attachmentDirAsOnDisk,
} from "./vaultTree";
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
  it("spells a folder the way the disk does, as far down as it exists", () => {
    const disk: VaultEntry[] = [
      {
        name: "Keep",
        path: "/v/Keep",
        is_dir: true,
        children: [{ name: "Old", path: "/v/Keep/Old", is_dir: true, children: [] }],
      },
      { name: "Attachments", path: "/v/Attachments", is_dir: true, children: [] },
      // A letter plus a combining accent, as some disks store "é"
      { name: "Cafe\u0301", path: "/v/Cafe\u0301", is_dir: true, children: [] },
      { name: "notes.md", path: "/v/notes.md", is_dir: false },
    ];
    // Other capitals: the disk's spelling wins, or the name would be refused as "spelled differently"
    expect(folderAsOnDisk(disk, "keep")).toBe("Keep");
    expect(folderAsOnDisk(disk, "KEEP/old")).toBe("Keep/Old");
    // The part that does not exist yet stays as asked for
    expect(folderAsOnDisk(disk, "attachments/keep")).toBe("Attachments/keep");
    expect(folderAsOnDisk(disk, "brand/new")).toBe("brand/new");
    // The same accent written the other way
    expect(folderAsOnDisk(disk, "Caf\u00e9/x")).toBe("Cafe\u0301/x");
    // A file of that name is not a folder to go into
    expect(folderAsOnDisk(disk, "Notes.md/x")).toBe("Notes.md/x");
    expect(folderAsOnDisk([], "keep")).toBe("keep");
    // "./keep" is the same folder under a second path (#206)
    expect(folderAsOnDisk(disk, "./keep/./old")).toBe("Keep/Old");
    expect(folderAsOnDisk(disk, ".")).toBe("");
  });

  it("gives no new folder a name that doc-md hides, and uses one that is there as it is (#233)", () => {
    const disk: VaultEntry[] = ["a: b", "Journal"].map((name) => ({ name, path: `/v/${name}`, is_dir: true, children: [] }));
    expect(folderAsOnDisk(disk, ".journal")).toBe("Journal");
    expect(folderAsOnDisk(disk, "target")).toBe("target_");
    expect(folderAsOnDisk(disk, "a: b/node_modules/.x")).toBe("a: b/node_modules_/x");
    expect(folderAsOnDisk(disk, "../../etc")).toBe("etc");
    expect(folderAsOnDisk(disk, "c: d")).toBe("c d");
    expect(attachmentDirAsOnDisk([], ".journal")).toBe("journal");
    expect(attachmentDirAsOnDisk([], "..")).toBe("attachments");
  });

  it("gives the attachment folder from Settings, spelled the way the disk does (#75)", () => {
    const disk: VaultEntry[] = [
      {
        name: "Attachments",
        path: "/v/Attachments",
        is_dir: true,
        children: [{ name: "Keep", path: "/v/Attachments/Keep", is_dir: true, children: [] }],
      },
      { name: "media", path: "/v/media", is_dir: true, children: [] },
    ];
    // On the phone capitals count: "attachments" beside "Attachments" would be
    // two folders there and one on a Mac
    expect(attachmentDirAsOnDisk(disk, "attachments")).toBe("Attachments");
    expect(attachmentDirAsOnDisk(disk, "ATTACHMENTS/keep")).toBe("Attachments/Keep");
    expect(attachmentDirAsOnDisk(disk, "Media/Pics")).toBe("media/Pics");
    // Either slash, and stray ones, as someone might type it in Settings
    expect(attachmentDirAsOnDisk(disk, "\\media\\pics/")).toBe("media/pics");
    // Nothing set: the default name
    expect(attachmentDirAsOnDisk(disk, "")).toBe("Attachments");
    expect(attachmentDirAsOnDisk([], " / ")).toBe("attachments");
    expect(attachmentDirAsOnDisk([], "pictures")).toBe("pictures");
    expect(attachmentDirAsOnDisk(disk, "./media")).toBe("media");
    expect(attachmentDirAsOnDisk([], ".")).toBe("attachments");
  });
});
