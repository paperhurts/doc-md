// @vitest-environment jsdom
// What was typed is not lost to something else that happens at that moment:
// the note is closed and opened again (#197), sync is downloading, doc-md
// ends (#191), or a file is there but cannot be read (#198).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { vaultStore } from "./vault.svelte";
import { settingsStore } from "./settings.svelte";
import { dialogStore } from "./dialogs.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { mockSync } from "../services/mockSync";
import { bindSyncVault, syncStatus } from "../services/syncBackend";
import { getDailyNotePath } from "../services/templates";

const V = MOCK_VAULT_PATH;
const WELCOME = `${V}\\Welcome.md`;
const IDEAS = `${V}\\Ideas.md`;

const onDisk = (path: string) => mockBackend.readFile(path);
const opened = () => vaultStore.openFiles.map((file) => file.path);
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Whatever a failed test left waiting must not hold up the next one. */
const releases: (() => void)[] = [];

/** Something slow is on the write queue until `release`. */
function busy() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  releases.push(release);
  void vaultStore.queued(() => held);
  return release;
}

function type(path: string, text: string) {
  vaultStore.updateContent(path, text);
}

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  vaultStore.vault = null;
  vaultStore.tree = [];
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  await vaultStore.init();
});

afterEach(async () => {
  releases.splice(0).forEach((release) => release());
  vi.restoreAllMocks();
  while (dialogStore.current) dialogStore.cancel();
  await vaultStore.openVault(V);
});

describe("a note that is opened while it is being written (#197)", () => {
  it("closed and opened again before it was saved: it has everything that was typed", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    const release = busy();
    type(WELCOME, "FIRST");
    vaultStore.closeFile(WELCOME);
    const reopening = vaultStore.openFile(WELCOME, "Welcome.md");
    await settle();
    release();
    await reopening;

    expect(vaultStore.activeFile?.content).toBe("FIRST");
    type(WELCOME, vaultStore.activeFile!.content + " SECOND");
    await vaultStore.saveAll();
    expect(await onDisk(WELCOME)).toBe("FIRST SECOND");
  });

  it("the same when that save fails: it is open once, with what was typed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await vaultStore.openFile(WELCOME, "Welcome.md");
    const release = busy();
    vi.spyOn(mockBackend, "writeFile").mockRejectedValue("No space left on device");
    type(WELCOME, "FIRST");
    vaultStore.closeFile(WELCOME);
    const reopening = vaultStore.openFile(WELCOME, "Welcome.md");
    await settle();
    release();
    await reopening;
    expect(opened()).toEqual([WELCOME]);
    expect(vaultStore.activeFile?.content).toBe("FIRST");
    expect(vaultStore.activeFile?.dirty).toBe(true);
  });

  it("pinned in the list and opened at once: the pin is in what is shown", async () => {
    const release = busy();
    const pinning = vaultStore.editNote(WELCOME, (text) => `pinned\n${text}`);
    const opening = vaultStore.openFile(WELCOME, "Welcome.md");
    await settle();
    release();
    await Promise.all([pinning, opening]);
    expect(vaultStore.activeFile?.content).toMatch(/^pinned\n/);
  });

  it("pinned while it is being opened: the same", async () => {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    releases.push(answer);
    const read = mockBackend.readFile.bind(mockBackend);
    const reading = vi.spyOn(mockBackend, "readFile").mockImplementationOnce(async (path) => {
      const before = await read(path);
      await held;
      return before;
    });
    const opening = vaultStore.openFile(WELCOME, "Welcome.md");
    await vi.waitFor(() => expect(reading).toHaveBeenCalled());
    await vaultStore.editNote(WELCOME, (text) => `pinned\n${text}`);
    answer();
    await opening;
    expect(vaultStore.activeFile?.content).toMatch(/^pinned\n/);
  });
});

describe("saving does not wait for the network (#191, #197)", () => {
  it("what is typed while sync downloads a picture is saved at once", async () => {
    bindSyncVault((await syncStatus()).vaultId);
    await vaultStore.openFile(WELCOME, "Welcome.md");
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    releases.push(release);
    const download = vi
      .spyOn(mockSync, "downloadBlob")
      .mockImplementation(() => held.then(() => ({ kind: "applied" as const })));
    const change = (path: string) =>
      vaultStore.applySynced({ kind: "download", path, sha: "a".repeat(40), expect: null, modified: 1 });
    const pictures = [change("one.png"), change("two.png")];
    await vi.waitFor(() => expect(download).toHaveBeenCalled());

    type(WELCOME, "typed meanwhile");
    expect(await vaultStore.saveAll()).toEqual([]);
    expect(await onDisk(WELCOME)).toBe("typed meanwhile");
    // Still one at a time: each is held in memory whole
    expect(download).toHaveBeenCalledTimes(1);
    release();
    expect(await Promise.all(pictures)).toEqual(["applied", "applied"]);
  });
});

describe("a download that is not text (#197)", () => {
  it("does not replace a note that is open: it could not be shown, and the next save would write over it", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    const downloads = vi.spyOn(mockSync, "downloadBlob");
    const change = { kind: "download", path: "Welcome.md", sha: "0".repeat(40), expect: null } as const;
    expect(await vaultStore.applySynced(change, () => true)).toBe("skipped");
    expect(downloads).not.toHaveBeenCalled();
  });
});

describe("saveAll, the last thing before doc-md ends or another vault is opened (#191)", () => {
  it("covers notes that are closed while it waits", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await vaultStore.openFile(IDEAS, "Ideas.md");
    const release = busy();
    const saving = vaultStore.saveAll();
    await settle();
    type(WELCOME, "one");
    vaultStore.closeFile(WELCOME);
    type(IDEAS, "two");
    vaultStore.closeFile(IDEAS);
    release();
    expect(await saving).toEqual([]);
    expect(await onDisk(WELCOME)).toBe("one");
    expect(await onDisk(IDEAS)).toBe("two");
  });

  it("a note that was closed counts as unsaved until it is on disk", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    expect(vaultStore.hasUnsaved()).toBe(false);
    const release = busy();
    type(WELCOME, "typed, then closed");
    vaultStore.closeFile(WELCOME);
    expect(vaultStore.hasUnsaved()).toBe(true);
    release();
    await vaultStore.saveAll();
    expect(vaultStore.hasUnsaved()).toBe(false);
  });

  it("a line added to a note that is still being saved comes after what was typed there", async () => {
    const { filePath } = getDailyNotePath(V, settingsStore.settings.dailyNoteFolder);
    await vaultStore.openDailyNote();
    const release = busy();
    type(filePath, "typed\n");
    vaultStore.closeFile(filePath);
    const adding = vaultStore.appendToDailyNote("captured\n");
    await settle();
    release();
    await adding;
    await vaultStore.saveAll();
    expect(await onDisk(filePath)).toBe("typed\ncaptured\n");
  });

  it("does not wait for the end of an import, which always has a next note to write", async () => {
    let going = true;
    releases.push(() => (going = false));
    const importing = (async () => {
      while (going) await vaultStore.queued(() => new Promise<void>((resolve) => setTimeout(resolve)));
    })();
    await vaultStore.openFile(WELCOME, "Welcome.md");
    type(WELCOME, "typed during an import");
    expect(await vaultStore.saveAll()).toEqual([]);
    expect(await onDisk(WELCOME)).toBe("typed during an import");
    going = false;
    await importing;
  });
});

describe("a note that could not be saved when it was closed (#191)", () => {
  it("is in front again if nothing else is: the phone shows only the note in front", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const draft = vaultStore.createDraft(V)!;
    const writing = vi.spyOn(mockBackend, "writeFile").mockRejectedValue("No space left on device");
    type(draft.path, "a thought");
    vaultStore.closeFile(draft.path);
    await vi.waitFor(() => expect(dialogStore.current?.kind).toBe("alert"));
    expect(vaultStore.activeFile?.content).toBe("a thought");
    writing.mockRestore();
  });

  it("does not take the name of a new note that was started since", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const release = busy();
    const first = vaultStore.createDraft(V)!;
    type(first.path, "the first thought");
    vaultStore.closeFile(first.path);
    const second = vaultStore.createDraft(V)!; // in the same minute
    type(second.path, "the second");
    const writing = vi.spyOn(mockBackend, "writeFile").mockRejectedValue("No space left on device");
    release();
    await vi.waitFor(() => expect(dialogStore.current?.kind).toBe("alert"));
    expect(new Set(opened()).size).toBe(2);
    writing.mockRestore();
    expect(await vaultStore.saveAll()).toEqual([]);
    const texts = await Promise.all(opened().map(onDisk));
    expect(texts.sort()).toEqual(["the first thought", "the second"]);
  });
});

describe("a file that is there but cannot be read (#198)", () => {
  const daily = () => getDailyNotePath(V, settingsStore.settings.dailyNoteFolder).filePath;
  const text = "a whole day of notes";

  /** Not valid UTF-8, say. */
  function unreadable(path: string) {
    const read = mockBackend.readFile.bind(mockBackend);
    return vi.spyOn(mockBackend, "readFile").mockImplementation((asked) =>
      asked === path ? Promise.reject("Read error: stream did not contain valid UTF-8") : read(asked),
    );
  }

  it.each([
    ["opened", () => vaultStore.openDailyNote()],
    ["added to", () => vaultStore.appendToDailyNote("![](shot.png)")],
  ])("today's daily note, %s: it stays as it is, and the user is told", async (_, go) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await mockBackend.writeFile(daily(), text);
    const reading = unreadable(daily());
    await go();
    reading.mockRestore();
    expect(await onDisk(daily())).toBe(text);
    expect(dialogStore.current?.title).toContain("UTF-8");
  });

  it("a new note does not take its name", async () => {
    const taken = `${V}\\Plan.md`;
    await mockBackend.writeFile(taken, text); // the tree does not list it yet
    const reading = unreadable(taken);
    expect(await vaultStore.createNote("Plan.md")).toBe(`${V}\\Plan 2.md`);
    reading.mockRestore();
    expect(await onDisk(taken)).toBe(text);
  });

  it("neither does a note that was started before it was there", async () => {
    const draft = vaultStore.createDraft(V)!;
    const name = draft.path;
    await mockBackend.writeFile(name, text);
    const reading = unreadable(name);
    type(name, "mine");
    await vaultStore.saveAll();
    reading.mockRestore();
    expect(await onDisk(name)).toBe(text);
    expect(await onDisk(vaultStore.activeFilePath!)).toBe("mine");
  });
});

describe("a save that fails", () => {
  const full = () =>
    vi.spyOn(mockBackend, "writeFile").mockRejectedValue(new Error("Write error: No space left on device"));

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("a note that is pinned or labelled without being open: the user is told (#212)", async () => {
    const before = await onDisk(WELCOME);
    full();
    expect(await vaultStore.editNote(WELCOME, (text) => `${text}more`)).toBe(false);
    expect(await onDisk(WELCOME)).toBe(before);
    expect(dialogStore.current?.title).toContain("Welcome.md could not be changed: Write error: No space");
  });

  it("the same with one that is open: what was typed is still there", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    full();
    expect(await vaultStore.editNote(WELCOME, () => "pinned")).toBe(false);
    expect(vaultStore.activeFile).toMatchObject({ content: "pinned", dirty: true });
    expect(dialogStore.current?.title).toContain("Welcome.md could not be saved: Write error: No space");
  });

  it.each([
    ["the window goes to the tray", () => vaultStore.saveAll()],
    ["the phone puts the app away", () => vaultStore.flushAll()],
    ["a sync pass is over", () => vaultStore.refreshAfterSync(["Ideas.md"], [])],
  ])("when %s: it is tried again, and the user is told once (#238)", async (_, saveEverything) => {
    settingsStore.update({ autoSaveDelay: 20 });
    await vaultStore.openFile(WELCOME, "Welcome.md");
    const write = full();
    type(WELCOME, "typed last");
    vaultStore.scheduleSave(WELCOME);
    await saveEverything();
    await vi.waitFor(() => expect(dialogStore.current?.title).toContain("Welcome.md could not be saved"));
    dialogStore.cancel();
    write.mockClear();
    await saveEverything();
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    await settle();
    expect(dialogStore.current).toBeNull();
  });

  it("only for a moment, while everything is saved: nobody has to do anything (#238)", async () => {
    settingsStore.update({ autoSaveDelay: 20 });
    await vaultStore.openFile(WELCOME, "Welcome.md");
    vi.spyOn(mockBackend, "writeFile").mockRejectedValueOnce(new Error("The file is in use"));
    type(WELCOME, "typed last");
    vaultStore.scheduleSave(WELCOME);
    expect(await vaultStore.saveAll()).toEqual(["Welcome.md"]);
    await vi.waitFor(async () => expect(await onDisk(WELCOME)).toBe("typed last"));
    expect(dialogStore.current).toBeNull();
  });

  it("when doc-md ends or another vault is opened: these name the note themselves (#238)", async () => {
    settingsStore.update({ autoSaveDelay: 20 });
    await vaultStore.openFile(WELCOME, "Welcome.md");
    const write = full();
    type(WELCOME, "typed last");
    expect(await vaultStore.finish()).toEqual(["Welcome.md"]);
    write.mockClear();
    await vi.waitFor(() => expect(write).toHaveBeenCalled());
    await settle();
    expect(dialogStore.current).toBeNull();
    expect(await vaultStore.openVault("C:\\other-vault")).toContain("Could not save Welcome.md");
  });

  it("when the note is closed: it is said then, and not again by what saves everything (#257)", async () => {
    settingsStore.update({ autoSaveDelay: 20 });
    await vaultStore.openFile(WELCOME, "Welcome.md");
    const write = full();
    type(WELCOME, "typed last");
    vaultStore.closeFile(WELCOME);
    await vi.waitFor(() => expect(dialogStore.current?.title).toContain("Could not save Welcome.md"));
    dialogStore.cancel();
    write.mockClear();
    await vaultStore.flushAll();
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    await settle();
    expect(dialogStore.current).toBeNull();
  });

  it("is said again if the text was taken back in between (#257)", async () => {
    settingsStore.update({ autoSaveDelay: 1 });
    await vaultStore.openFile(WELCOME, "Welcome.md");
    const before = vaultStore.activeFile!.content;
    full();
    for (const text of ["one", before, "two"]) {
      type(WELCOME, text);
      vaultStore.scheduleSave(WELCOME);
      await vi.waitFor(() => expect(dialogStore.current !== null || !vaultStore.activeFile!.dirty).toBe(true));
      expect(dialogStore.current?.title ?? "", text).toMatch(text === before ? /^$/ : /Welcome\.md could not be saved/);
      dialogStore.cancel();
    }
  });

  it("something is added to the daily note, which is open: it is there, and that is what is said (#257)", async () => {
    await vaultStore.openDailyNote();
    const { filePath } = getDailyNotePath(V, settingsStore.settings.dailyNoteFolder);
    const write = full();
    await vaultStore.appendToDailyNote("![](shot.png)\n");
    expect(vaultStore.activeFile).toMatchObject({ path: filePath, dirty: true });
    expect(vaultStore.activeFile!.content).toContain("shot.png");
    expect(dialogStore.current?.title).toMatch(/\.md could not be saved: Write error: No space/);
    dialogStore.cancel();
    vaultStore.closeFile(filePath);
    await settle();
    write.mockRestore();
    await vaultStore.saveAll();
    vaultStore.closeFile(filePath);
    dialogStore.cancel();
    full();
    await vaultStore.appendToDailyNote("more");
    expect(dialogStore.current?.title).toContain("Nothing could be added to today's daily note");
  });

  it("asked for by the user: they are told every time (#215)", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    full();
    for (const text of ["one", "two"]) {
      type(WELCOME, text);
      await vaultStore.saveNow(WELCOME);
      expect(dialogStore.current?.title, text).toContain("Welcome.md could not be saved");
      dialogStore.cancel();
    }
    expect(dialogStore.current).toBeNull();
  });
});

describe("a key typed and taken back while another program writes (#223)", () => {
  it("the note shows what the file holds", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    const before = vaultStore.activeFile!.content;
    type(WELCOME, `${before}x`);
    mockBackend.setExternal(WELCOME, "theirs");
    type(WELCOME, before);
    await vaultStore.saveFile(WELCOME);
    expect(vaultStore.activeFile).toMatchObject({ content: "theirs", lastSynced: "theirs", dirty: false });
  });
});
