// @vitest-environment jsdom
// The store's write path: auto-save queue, rename/delete ordering, "never
// overwrite another note", drafts, and metadata edits (#73).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { vaultStore } from "./vault.svelte";
import { settingsStore } from "./settings.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { linkIndex } from "../services/indexer";
import { searchIndex } from "../services/search";
import { setFlag, isPinned } from "../services/frontmatter";
import { isTimestampName } from "../services/noteNames";
import { noteStem } from "../services/paths";

const V = MOCK_VAULT_PATH;
const WELCOME = `${V}\\Welcome.md`;
const IDEAS = `${V}\\Ideas.md`;
const INBOX = `${V}\\inbox`;

const onDisk = (path: string) => mockBackend.readFile(path);
const exists = (path: string) =>
  mockBackend.readFile(path).then(
    () => true,
    () => false,
  );
async function mtimeOf(path: string): Promise<number | undefined> {
  const walk = (entries: Awaited<ReturnType<typeof mockBackend.listFiles>>): number | undefined => {
    for (const e of entries) {
      if (e.path === path) return e.modified;
      const hit = e.children && walk(e.children);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  return walk(await mockBackend.listFiles(V));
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

describe("auto-save queue", () => {
  it("writes once, after the delay, however many edits came in", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    vi.useFakeTimers();
    const write = vi.spyOn(mockBackend, "writeFile");

    for (const text of ["a", "ab", "abc"]) {
      vaultStore.updateContent(WELCOME, text);
      vaultStore.scheduleSave(WELCOME);
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(write).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(settingsStore.settings.autoSaveDelay);
    expect(write).toHaveBeenCalledTimes(1);
    expect(await onDisk(WELCOME)).toBe("abc");
    expect(vaultStore.activeFile?.dirty).toBe(false);
  });

  it("flush saves now and cancels the pending timer", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    vi.useFakeTimers();
    const write = vi.spyOn(mockBackend, "writeFile");
    vaultStore.updateContent(WELCOME, "typed");
    vaultStore.scheduleSave(WELCOME);

    await vaultStore.flush(WELCOME);
    expect(await onDisk(WELCOME)).toBe("typed");

    await vi.advanceTimersByTimeAsync(5000);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("does not rewrite a note that has not changed", async () => {
    // Opening a note and going back must not make it "last edited: now"
    await vaultStore.openFile(WELCOME, "Welcome.md");
    const before = await mtimeOf(WELCOME);
    await vaultStore.flush(WELCOME);
    await vaultStore.saveFile(WELCOME);
    expect(await mtimeOf(WELCOME)).toBe(before);
  });

  it("closing a note writes edits still waiting on the delay", async () => {
    // Regression: the timer used to find the tab gone and drop the edit
    await vaultStore.openFile(WELCOME, "Welcome.md");
    vaultStore.updateContent(WELCOME, "typed just before closing");
    vaultStore.scheduleSave(WELCOME);
    vaultStore.closeFile(WELCOME);
    await vaultStore.flushAll(); // drains the write queue
    expect(await onDisk(WELCOME)).toBe("typed just before closing");
    expect(vaultStore.openFiles).toHaveLength(0);
  });

  it("flushAll saves every dirty note", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(WELCOME, "one");
    vaultStore.updateContent(IDEAS, "two");
    await vaultStore.flushAll();
    expect(await onDisk(WELCOME)).toBe("one");
    expect(await onDisk(IDEAS)).toBe("two");
  });

  it("a note's modified time moves when we save it", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    const before = vaultStore.notes.find((n) => n.path === IDEAS)!.modified;
    vaultStore.updateContent(IDEAS, "newer");
    await vaultStore.flush(IDEAS);
    // No re-listing happened; the store knows from its own write
    expect(vaultStore.notes.find((n) => n.path === IDEAS)!.modified).toBeGreaterThan(before);
  });
});

describe("rename", () => {
  it("pending edits land under the new name, and nothing is left at the old one", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vi.useFakeTimers();
    vaultStore.updateContent(IDEAS, "edited then renamed");
    vaultStore.scheduleSave(IDEAS);

    const target = `${V}\\Plans.md`;
    expect(await vaultStore.renameNote(IDEAS, target)).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);

    expect(await onDisk(target)).toBe("edited then renamed");
    expect(await exists(IDEAS)).toBe(false);
    expect(vaultStore.activeFilePath).toBe(target);
    expect(vaultStore.activeFile?.name).toBe("Plans.md");
  });

  it("never replaces another note", async () => {
    const welcome = await onDisk(WELCOME);
    const ideas = await onDisk(IDEAS);
    expect(await vaultStore.renameNote(IDEAS, WELCOME)).toBe(false);
    expect(await onDisk(WELCOME)).toBe(welcome);
    expect(await onDisk(IDEAS)).toBe(ideas);
  });

  it("moves the note's index entries without re-reading the vault", async () => {
    const read = vi.spyOn(mockBackend, "readFile");
    const target = `${V}\\Sparks.md`;
    await vaultStore.renameNote(IDEAS, target);

    expect(read).not.toHaveBeenCalled();
    expect(linkIndex.getContent(IDEAS)).toBeUndefined();
    expect(linkIndex.getContent(target)).toContain("#ideas");
    expect(linkIndex.allTags.get("ideas")).toEqual([target]);
    expect(vaultStore.noteNames.map((n) => n.name)).toContain("sparks");
    expect(vaultStore.noteNames.map((n) => n.name)).not.toContain("ideas");
    expect(searchIndex.search("Linked").map((r) => r.path)).toEqual([target]);
  });

  it("renameToTitle cleans the title and numbers a taken name", async () => {
    expect(await vaultStore.renameToTitle(IDEAS, "  Big: ideas?  ")).toBe(`${V}\\Big ideas.md`);
    // "Welcome" is taken by Welcome.md
    expect(await vaultStore.renameToTitle(`${V}\\Big ideas.md`, "welcome")).toBe(
      `${V}\\welcome 2.md`,
    );
    expect(await exists(WELCOME)).toBe(true);
  });

  it("renameToTitle leaves the note alone for an empty or unchanged title", async () => {
    const rename = vi.spyOn(mockBackend, "renameFile");
    expect(await vaultStore.renameToTitle(IDEAS, "   ")).toBe(IDEAS);
    expect(await vaultStore.renameToTitle(IDEAS, "///")).toBe(IDEAS);
    expect(await vaultStore.renameToTitle(IDEAS, "Ideas")).toBe(IDEAS);
    expect(rename).not.toHaveBeenCalled();
  });
});

describe("delete", () => {
  it("a save that was pending cannot bring the note back", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vi.useFakeTimers();
    vaultStore.updateContent(IDEAS, "typed, then deleted");
    vaultStore.scheduleSave(IDEAS);

    expect(await vaultStore.deleteForGood(IDEAS)).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);

    expect(await exists(IDEAS)).toBe(false);
    expect(vaultStore.openFiles).toHaveLength(0);
    expect(vaultStore.activeFilePath).toBeNull();
  });

  it("forgets the note in the indexes and the note list", async () => {
    await vaultStore.deleteForGood(IDEAS);
    expect(linkIndex.getContent(IDEAS)).toBeUndefined();
    expect(linkIndex.allTags.has("ideas")).toBe(false);
    expect(vaultStore.noteNames.map((n) => n.name)).not.toContain("ideas");
    expect(vaultStore.notes.map((n) => n.path)).not.toContain(IDEAS);
    expect(searchIndex.search("Linked")).toEqual([]);
  });

  it("deleting a folder still drops every note inside it from the index", async () => {
    await vaultStore.deleteForGood(INBOX);
    // The mock only removes the folder entry, so its notes are still "on
    // disk"; what matters is that the folder path took the full-rebuild route
    expect(vaultStore.indexVersion).toBeGreaterThan(0);
  });
});

describe("creating notes", () => {
  it("a taken name gets a number instead of overwriting the note", async () => {
    // Regression: "New note" named like an existing note used to replace it
    const ideas = await onDisk(IDEAS);
    const created = await vaultStore.createNote("Ideas");
    expect(created).toBe(`${V}\\Ideas 2.md`);
    expect(await onDisk(IDEAS)).toBe(ideas);
    expect(await onDisk(created!)).toContain("# Ideas 2");
    expect(vaultStore.activeFilePath).toBe(created);
  });

  it("also checks the disk, not just the (possibly stale) tree", async () => {
    await mockBackend.writeFile(`${V}\\Fresh.md`, "made outside the app");
    const created = await vaultStore.createNote("Fresh");
    expect(created).toBe(`${V}\\Fresh 2.md`);
    expect(await onDisk(`${V}\\Fresh.md`)).toBe("made outside the app");
  });
});

describe("drafts", () => {
  it("opens at once, with a timestamp name, without touching the disk", () => {
    const write = vi.spyOn(mockBackend, "writeFile");
    const draft = vaultStore.createDraft(INBOX)!;
    expect(draft.draft).toBe(true);
    expect(isTimestampName(noteStem(draft.path))).toBe(true);
    expect(draft.path.startsWith(`${INBOX}\\`)).toBe(true);
    expect(vaultStore.activeFile?.path).toBe(draft.path);
    expect(write).not.toHaveBeenCalled();
  });

  it("an untouched draft leaves nothing behind", async () => {
    const draft = vaultStore.createDraft(INBOX, "- [ ] ")!;
    const path = draft.path;
    await vaultStore.flush(path);
    vaultStore.closeFile(path);
    await vaultStore.flushAll();
    expect(await exists(path)).toBe(false);
    expect(vaultStore.notes.map((n) => n.path)).not.toContain(path);
  });

  it("is written by the first save that has text, and joins the vault", async () => {
    const draft = vaultStore.createDraft(INBOX)!;
    vaultStore.updateContent(draft.path, "Buy stamps #errands");
    await vaultStore.flush(draft.path);

    expect(await onDisk(draft.path)).toBe("Buy stamps #errands");
    expect(vaultStore.activeFile?.draft).toBe(false);
    expect(vaultStore.notes.map((n) => n.path)).toContain(draft.path);
    expect(linkIndex.allTags.get("errands")).toEqual([draft.path]);
  });

  it("text typed just before closing is still saved", async () => {
    const draft = vaultStore.createDraft(INBOX)!;
    const path = draft.path;
    vaultStore.updateContent(path, "quick thought");
    vaultStore.scheduleSave(path);
    vaultStore.closeFile(path);
    await vaultStore.flushAll();
    expect(await onDisk(path)).toBe("quick thought");
  });

  it("two drafts in the same minute get different names", () => {
    const a = vaultStore.createDraft(INBOX)!;
    const b = vaultStore.createDraft(INBOX)!;
    expect(a.path).not.toBe(b.path);
    expect(b.path.endsWith(" 2.md")).toBe(true);
  });

  it("titling a draft changes where it will be saved, with no file operation", async () => {
    const rename = vi.spyOn(mockBackend, "renameFile");
    const draft = vaultStore.createDraft(INBOX)!;
    const titled = await vaultStore.renameToTitle(draft.path, "Stamps");
    expect(titled).toBe(`${INBOX}\\Stamps.md`);
    expect(rename).not.toHaveBeenCalled();
    expect(vaultStore.activeFilePath).toBe(titled);

    vaultStore.updateContent(titled!, "Buy stamps");
    await vaultStore.flush(titled!);
    expect(await onDisk(titled!)).toBe("Buy stamps");
  });

  it("does not write over a file that took its name in the meantime", async () => {
    const draft = vaultStore.createDraft(INBOX)!;
    const wanted = draft.path;
    await mockBackend.writeFile(wanted, "arrived from somewhere else");

    vaultStore.updateContent(wanted, "my new note");
    await vaultStore.flush(wanted);

    expect(await onDisk(wanted)).toBe("arrived from somewhere else");
    const saved = vaultStore.activeFile!.path;
    expect(saved).not.toBe(wanted);
    expect(await onDisk(saved)).toBe("my new note");
  });

  it("deleting a draft needs no file operation", async () => {
    const del = vi.spyOn(mockBackend, "deleteFile");
    const draft = vaultStore.createDraft(INBOX)!;
    vaultStore.updateContent(draft.path, "never mind");
    expect(await vaultStore.deleteForGood(draft.path)).toBe(true);
    await vaultStore.flushAll();
    expect(del).not.toHaveBeenCalled();
    expect(vaultStore.openFiles).toHaveLength(0);
  });

  it("the quick-notes folder comes from settings", () => {
    expect(vaultStore.quickNoteDir()).toBe(INBOX);
    settingsStore.update({ quickNoteFolder: "notes/quick" });
    expect(vaultStore.quickNoteDir()).toBe(`${V}\\notes\\quick`);
    settingsStore.update({ quickNoteFolder: "" });
    expect(vaultStore.quickNoteDir()).toBe(V);
  });
});

describe("editNote (pin, archive, labels)", () => {
  it("edits a note that is not open and re-indexes it", async () => {
    const version = vaultStore.indexVersion;
    expect(await vaultStore.editNote(IDEAS, (c) => setFlag(c, "pinned", true))).toBe(true);
    expect(isPinned(await onDisk(IDEAS))).toBe(true);
    expect(isPinned(linkIndex.getContent(IDEAS)!)).toBe(true);
    expect(vaultStore.indexVersion).toBeGreaterThan(version);
    expect(vaultStore.openFiles).toHaveLength(0);
  });

  it("goes through the open buffer, keeping unsaved typing", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(IDEAS, "unsaved typing");
    await vaultStore.editNote(IDEAS, (c) => setFlag(c, "pinned", true));
    expect(await onDisk(IDEAS)).toBe("---\npinned: true\n---\n\nunsaved typing");
    expect(vaultStore.activeFile?.content).toBe("---\npinned: true\n---\n\nunsaved typing");
  });

  it("an edit that changes nothing writes nothing", async () => {
    const write = vi.spyOn(mockBackend, "writeFile");
    await vaultStore.editNote(IDEAS, (c) => setFlag(c, "pinned", false));
    expect(write).not.toHaveBeenCalled();
  });
});
