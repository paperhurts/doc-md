// @vitest-environment jsdom
// Notes that somebody else writes to, moves or deletes while they are open
// here: a sticky note, sync, another program (#203, #207), or the user, in the
// file tree or by going on typing (#205, #208). And names that lead somewhere
// else than they seem to (#202, #206).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { vaultStore } from "./vault.svelte";
import { settingsStore } from "./settings.svelte";
import { dialogStore } from "./dialogs.svelte";
import { emitMockEvent, mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { mockSync } from "../services/mockSync";
import { bindSyncVault, syncStatus } from "../services/syncBackend";
import { getDailyNotePath } from "../services/templates";
import { gitBlobSha } from "../sync/gitBlob";

const V = MOCK_VAULT_PATH;
const OTHER = "C:\\other-vault";
const WELCOME = `${V}\\Welcome.md`;
const IDEAS = `${V}\\Ideas.md`;
const INBOX = `${V}\\inbox`;
const GROCERIES = `${INBOX}\\Groceries.md`;
const NOTE = "one\ntwo\nthree\nfour\nfive\n";

const onDisk = (path: string) => mockBackend.readFile(path);
const exists = (path: string) => mockBackend.getBytes(path) !== undefined;
const opened = () => vaultStore.openFiles.map((file) => file.path);
const fileAt = (path: string) => vaultStore.openFiles.find((file) => file.path === path);
const message = () => dialogStore.current?.title ?? "";
const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const open = (path: string) => vaultStore.openFile(path, path.split("\\").pop()!);

/** Whatever a failed test left waiting must not hold up the next one. */
const releases: (() => void)[] = [];

function gate() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  releases.push(release);
  return { held, release };
}

/** Something slow is on the write queue until `release`. */
function busy() {
  const { held, release } = gate();
  void vaultStore.queued(() => held);
  return release;
}

/** Hold the next call of a backend command back, before or after it did its work. */
function hold(command: "listFiles" | "readFile" | "readFiles" | "writeFile" | "renameFile" | "deleteFile" | "setCurrentVault", when: "before" | "after") {
  const { held, release } = gate();
  const real = mockBackend[command].bind(mockBackend) as (...args: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(mockBackend, command as "listFiles").mockImplementationOnce((async (...args: unknown[]) => {
    if (when === "before") await held;
    const answer = await real(...args);
    if (when === "after") await held;
    return answer;
  }) as never);
  return { release, asked: () => vi.waitFor(() => expect(spy).toHaveBeenCalled()) };
}

/** Type into an open note, the way the editor does. */
function type(path: string, text: string) {
  vaultStore.updateContent(path, text);
  vaultStore.scheduleSave(path);
}

/** Another program writes a file, and the watcher says so. */
function changedOutside(path: string, text: string) {
  mockBackend.setExternal(path, text);
  emitMockEvent("fs-change", { kind: "modify", paths: [path] });
}

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  vaultStore.vault = null;
  vaultStore.tree = [];
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  mockBackend.setExternal(WELCOME, NOTE);
  await vaultStore.init();
});

afterEach(async () => {
  releases.splice(0).forEach((release) => release());
  vi.restoreAllMocks();
  while (dialogStore.current) dialogStore.cancel();
  await vaultStore.openVault(V);
});

describe("a note that somebody else saved while text was waiting here (#203)", () => {
  it("other lines: both changes are in the note, and on the screen", async () => {
    await open(WELCOME);
    type(WELCOME, NOTE.replace("one", "one, typed here"));
    changedOutside(WELCOME, NOTE.replace("five", "five, from a sticky note"));
    expect(await vaultStore.saveAll()).toEqual([]);
    const both = "one, typed here\ntwo\nthree\nfour\nfive, from a sticky note\n";
    expect(await onDisk(WELCOME)).toBe(both);
    expect(vaultStore.activeFile).toMatchObject({ content: both, dirty: false });
    expect(dialogStore.current).toBeNull();
  });

  it("the same line: the typed text stays, the other version is kept, and the user is told where", async () => {
    await open(WELCOME);
    type(WELCOME, NOTE.replace("one", "mine"));
    const theirs = NOTE.replace("one", "theirs");
    changedOutside(WELCOME, theirs);
    await vaultStore.saveAll();
    expect(await onDisk(WELCOME)).toBe(NOTE.replace("one", "mine"));
    const copy = (await mockBackend.listFiles(V)).find((e) => e.name.startsWith("Welcome (conflict from"))!;
    expect(await onDisk(copy.path)).toBe(theirs);
    expect(message()).toContain(copy.name);
  });

  it("on the phone, which has no file watcher, that copy is listed at once", async () => {
    await open(WELCOME);
    type(WELCOME, NOTE.replace("one", "mine"));
    mockBackend.setExternal(WELCOME, NOTE.replace("one", "theirs"));
    await vaultStore.saveAll();
    const copy = () => vaultStore.notes.find((note) => note.path.includes("(conflict from"));
    await vi.waitFor(() => expect(copy()).toBeDefined());
  });

  it("a key that falls into the save does not cost the other change", async () => {
    await open(WELCOME);
    type(WELCOME, NOTE.replace("one", "one A"));
    changedOutside(WELCOME, NOTE.replace("five", "five THEIRS"));
    const writing = hold("writeFile", "after");
    const saving = vaultStore.flush(WELCOME);
    await writing.asked();
    type(WELCOME, NOTE.replace("one", "one AB"));
    writing.release();
    await saving;
    expect(await vaultStore.saveAll()).toEqual([]);
    expect(await onDisk(WELCOME)).toBe("one AB\ntwo\nthree\nfour\nfive THEIRS\n");
    expect(vaultStore.activeFile?.content).toBe("one AB\ntwo\nthree\nfour\nfive THEIRS\n");
  });

  it("closed with unsaved text while a version from another device waits its turn: nothing is lost", async () => {
    bindSyncVault((await syncStatus()).vaultId);
    await open(WELCOME);
    const release = busy();
    const pulling = vaultStore.applySynced({
      kind: "writeText",
      path: "Welcome.md",
      text: NOTE.replace("five", "five, from the phone"),
      expect: gitBlobSha(NOTE),
      modified: 1,
    });
    type(WELCOME, NOTE.replace("one", "one, typed here"));
    vaultStore.closeFile(WELCOME);
    release();
    await pulling;
    await vaultStore.saveAll();
    expect(await onDisk(WELCOME)).toBe("one, typed here\ntwo\nthree\nfour\nfive, from the phone\n");
  });

  it("a file that cannot be read any more is not written over, and the note counts as unsaved", async () => {
    await open(WELCOME);
    mockBackend.putBytes(WELCOME, new Uint8Array([0xff, 0x41]));
    type(WELCOME, "typed");
    expect(await vaultStore.saveAll()).toEqual(["Welcome.md"]);
    expect(mockBackend.getBytes(WELCOME)).toEqual(new Uint8Array([0xff, 0x41]));
    expect(vaultStore.activeFile).toMatchObject({ content: "typed", dirty: true });
  });

  it.each([
    ["pinned", () => vaultStore.editNote(WELCOME, (text) => `pinned\n${text}`), "pinned\ntheirs\n"],
    ["added to", () => vaultStore.appendToNote(WELCOME, "added\n"), "theirs\nadded\n"],
  ])("%s without being open: the same", async (_, change, expected) => {
    const read = mockBackend.readFile.bind(mockBackend);
    vi.spyOn(mockBackend, "readFile").mockImplementationOnce(async (path) => {
      const text = await read(path);
      mockBackend.setExternal(WELCOME, "theirs\n");
      return text;
    });
    await change();
    expect(await onDisk(WELCOME)).toBe(expected);
  });
});

describe("auto-save that fails while the user types (#211)", () => {
  it("says so once, and again only after a save that worked", async () => {
    settingsStore.update({ autoSaveDelay: 1 });
    await open(WELCOME);
    const writing = vi.spyOn(mockBackend, "writeFile").mockRejectedValue("No space left on device");
    type(WELCOME, "a");
    await vi.waitFor(() => expect(message()).toContain("No space left"));
    expect(message()).toContain("Welcome.md");
    dialogStore.cancel();
    type(WELCOME, "ab");
    await settle(30);
    expect(dialogStore.current).toBeNull();

    writing.mockRestore();
    type(WELCOME, "abc");
    await vi.waitFor(() => expect(vaultStore.activeFile?.dirty).toBe(false));
    vi.spyOn(mockBackend, "writeFile").mockRejectedValue("No space left on device");
    type(WELCOME, "abcd");
    await vi.waitFor(() => expect(message()).toContain("No space left"));
  });
});

describe("a folder that is renamed or deleted while a note in it is open (#205)", () => {
  const NOTES = `${V}\\notes`;

  it("renamed: the note is open under the new path, and saved there", async () => {
    await open(GROCERIES);
    await open(`${INBOX}\\Book list.md`);
    const draft = vaultStore.createDraft(INBOX)!;
    vaultStore.setActiveFile(GROCERIES);
    type(GROCERIES, "typed before");
    expect(await vaultStore.renameNote(INBOX, NOTES)).toBe(true);
    const name = draft.path.split("\\").pop();
    expect(opened()).toEqual([`${NOTES}\\Groceries.md`, `${NOTES}\\Book list.md`, `${NOTES}\\${name}`]);
    expect(vaultStore.activeFilePath).toBe(`${NOTES}\\Groceries.md`);
    expect(await onDisk(`${NOTES}\\Groceries.md`)).toBe("typed before");

    type(`${NOTES}\\Groceries.md`, "typed after");
    type(`${NOTES}\\${name}`, "a new note");
    await vaultStore.saveAll();
    expect(await onDisk(`${NOTES}\\Groceries.md`)).toBe("typed after");
    expect(exists(GROCERIES)).toBe(false);
    expect((await mockBackend.listFiles(V)).map((e) => e.name)).not.toContain("inbox");
  });

  it("a folder with nearly the same name is another one", async () => {
    const neighbour = `${V}\\inbox 2\\Plan.md`;
    mockBackend.setExternal(neighbour, "plan\n");
    await vaultStore.refreshTree();
    await open(neighbour);
    await vaultStore.renameNote(INBOX, NOTES);
    await vaultStore.deleteForGood(NOTES);
    expect(opened()).toEqual([neighbour]);
  });

  it("deleted: the notes in it are closed, and nothing brings them back", async () => {
    await open(WELCOME);
    await open(GROCERIES);
    type(GROCERIES, "typed just before");
    vaultStore.createDraft(INBOX);
    expect(await vaultStore.deleteForGood(INBOX)).toBe(true);
    expect(opened()).toEqual([WELCOME]);
    await settle();
    await vaultStore.saveAll();
    expect((await mockBackend.listFiles(V)).map((e) => e.name)).not.toContain("inbox");
  });

  it.each([
    ["renamed", "renameFile", () => vaultStore.renameNote(INBOX, NOTES)],
    ["deleted", "deleteFile", () => vaultStore.deleteForGood(INBOX)],
  ] as const)("cannot be %s: the note stays open, with its text", async (_, command, change) => {
    await open(GROCERIES);
    type(GROCERIES, "typed just before");
    vi.spyOn(mockBackend, command).mockRejectedValue("The file is in use");
    expect(await change()).toBe(false);
    expect(fileAt(GROCERIES)?.content).toBe("typed just before");
    await vaultStore.saveAll();
    expect(await onDisk(GROCERIES)).toBe("typed just before");
  });
});

describe("a note that is deleted or renamed while it is being saved (#208)", () => {
  it("a delete that fails keeps what was typed, and says why", async () => {
    await open(WELCOME);
    type(WELCOME, "typed just before");
    vi.spyOn(mockBackend, "deleteFile").mockRejectedValue("The file is in use");
    expect(await vaultStore.deleteForGood(WELCOME)).toBe(false);
    expect(vaultStore.activeFile).toMatchObject({ path: WELCOME, content: "typed just before" });
    expect(message()).toContain("The file is in use");
  });

  it("what is typed while it is being deleted does not bring it back", async () => {
    await open(WELCOME);
    const removing = hold("deleteFile", "before");
    const deleting = vaultStore.deleteForGood(WELCOME);
    await removing.asked();
    type(WELCOME, "one more key");
    const saving = vaultStore.flush(WELCOME);
    removing.release();
    expect(await deleting).toBe(true);
    await saving;
    expect(exists(WELCOME)).toBe(false);
    expect(opened()).toEqual([]);
  });

  it("what is typed during a rename is saved without another key", async () => {
    settingsStore.update({ autoSaveDelay: 20 });
    await open(IDEAS);
    const renaming = hold("renameFile", "after");
    const renamed = vaultStore.renameNote(IDEAS, `${V}\\Plans.md`);
    await renaming.asked();
    type(IDEAS, "typed meanwhile");
    renaming.release();
    expect(await renamed).toBe(true);
    await vi.waitFor(async () => expect(await onDisk(`${V}\\Plans.md`)).toBe("typed meanwhile"));
    expect(exists(IDEAS)).toBe(false);
  });

  it.each([
    ["the note", WELCOME],
    ["its folder", INBOX],
  ])("its tab is closed while %s is being deleted: it does not come back", async (_, deleted) => {
    const note = deleted === INBOX ? GROCERIES : deleted;
    await open(note);
    type(note, "typed just before");
    const removing = hold("deleteFile", "before");
    const deleting = vaultStore.deleteForGood(deleted);
    await removing.asked();
    vaultStore.closeFile(note);
    removing.release();
    expect(await deleting).toBe(true);
    await vaultStore.saveAll();
    expect(exists(note)).toBe(false);
  });

  it("its tab is closed while it is being renamed: what was typed is in the renamed note", async () => {
    const plans = `${V}\\Plans.md`;
    await open(IDEAS);
    const renaming = hold("renameFile", "after");
    const renamed = vaultStore.renameNote(IDEAS, plans);
    await renaming.asked();
    type(IDEAS, "typed meanwhile");
    vaultStore.closeFile(IDEAS);
    const writing = hold("writeFile", "before");
    renaming.release();
    await writing.asked();
    // Opened again under its new name before that is written (#197)
    const reopening = open(plans);
    await settle();
    writing.release();
    expect(await renamed).toBe(true);
    await reopening;
    expect(fileAt(plans)?.content).toBe("typed meanwhile");
    expect(await onDisk(plans)).toBe("typed meanwhile");
    expect(exists(IDEAS)).toBe(false);
  });

  it("a new note deleted during its first save, whose file cannot be deleted: it is there again (#255)", async () => {
    const draft = vaultStore.createDraft(V)!;
    type(draft.path, "delete me");
    const writing = hold("writeFile", "before");
    const saving = vaultStore.flush(draft.path).catch(() => {});
    await writing.asked();
    vi.spyOn(mockBackend, "deleteFile").mockRejectedValueOnce(new Error("The file is in use"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const deleting = vaultStore.deleteForGood(draft.path);
    expect(vaultStore.openFiles).toHaveLength(0);
    writing.release();
    await saving;
    expect(await deleting).toBe(false);
    expect(vaultStore.activeFile).toMatchObject({ content: "delete me", dirty: false });
    vaultStore.updateContent(vaultStore.activeFilePath!, "and goes on");
    await vaultStore.saveAll();
    expect(await onDisk(vaultStore.activeFilePath!)).toBe("and goes on");
  });

  it("a new note deleted during its first save does not come back", async () => {
    const draft = vaultStore.createDraft(V)!;
    type(draft.path, "delete me");
    const writing = hold("writeFile", "before");
    const saving = vaultStore.flush(draft.path);
    await writing.asked();
    const deleting = vaultStore.deleteForGood(draft.path);
    writing.release();
    await Promise.all([saving, deleting]);
    expect(await deleting).toBe(true);
    expect(exists(draft.path)).toBe(false);
    expect(vaultStore.openFiles).toHaveLength(0);
  });

  it.each([
    ["deleted", (path: string) => vaultStore.deleteForGood(path), undefined],
    ["renamed", (path: string) => vaultStore.renameNote(path, `${V}\\Stamps.md`), "mine"],
  ])("a new note that is %s while it is saved under another name: the note that took its name stays", async (_, change, stamps) => {
    const draft = vaultStore.createDraft(V)!;
    const wanted = draft.path;
    mockBackend.setExternal(wanted, "from another program");
    type(wanted, "mine");
    const saving = vaultStore.flush(wanted);
    expect(await change(wanted)).toBe(true);
    await saving;
    expect(await onDisk(wanted)).toBe("from another program");
    expect(await onDisk(`${V}\\Stamps.md`).catch(() => undefined)).toBe(stamps);
    expect(exists(wanted.replace(".md", " 2.md"))).toBe(false);
  });

  it("a new note given a title during its first save has that name", async () => {
    const draft = vaultStore.createDraft(V)!;
    const before = draft.path;
    type(before, "text");
    const writing = hold("writeFile", "before");
    const saving = vaultStore.flush(before);
    await writing.asked();
    const naming = vaultStore.renameToTitle(before, "Stamps");
    writing.release();
    await saving;
    expect(await naming).toBe(`${V}\\Stamps.md`);
    await vaultStore.saveAll();
    expect(await onDisk(`${V}\\Stamps.md`)).toBe("text");
    expect(exists(before)).toBe(false);
  });
});

describe("two open notes never have one path (#219)", () => {
  /** Two open notes; the file of the first is deleted by another program, and the second gets its name. */
  async function takeItsName(typed?: string) {
    await open(WELCOME);
    await open(IDEAS);
    if (typed) vaultStore.updateContent(WELCOME, typed);
    await mockBackend.deleteFile(WELCOME);
    expect(await vaultStore.renameNote(IDEAS, WELCOME)).toBe(true);
  }

  it("a rename to the name it has already leaves the note open", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    const text = vaultStore.openFiles[0].content;
    expect(await vaultStore.renameNote(IDEAS, IDEAS)).toBe(true);
    expect(vaultStore.openFiles.map((f) => [f.path, f.content])).toEqual([[IDEAS, text]]);
    expect(await mockBackend.readFile(IDEAS)).toBe(text);
  });

  it("the note that had the name is closed: its file is gone", async () => {
    const ideas = await onDisk(IDEAS);
    await takeItsName();
    expect(opened()).toEqual([WELCOME]);
    expect(vaultStore.activeFile?.content).toBe(ideas);
  });

  it("with unsaved text it stays, and is saved under a free name", async () => {
    const ideas = await onDisk(IDEAS);
    await takeItsName("typed in Welcome");
    const other = `${V}\\Welcome 2.md`;
    expect(opened()).toEqual([other, WELCOME]);
    await vaultStore.saveAll();
    expect(await onDisk(WELCOME)).toBe(ideas);
    expect(await onDisk(other)).toBe("typed in Welcome");
  });

  it("a new note does not get the name of one that has just been saved, and is not listed yet", async () => {
    const first = vaultStore.createDraft(V)!;
    type(first.path, "first");
    const listing = hold("listFiles", "before");
    const saving = vaultStore.flush(first.path);
    await listing.asked();
    const second = vaultStore.createDraft(V)!;
    expect(second.path).not.toBe(first.path);
    listing.release();
    await saving;
  });
});

describe("the vault is read again while something else happens (#207)", () => {
  it("does not put older text back into a note that sync has just updated", async () => {
    bindSyncVault((await syncStatus()).vaultId);
    await open(WELCOME);
    mockBackend.setExternal(WELCOME, "older\n", Date.now() + 5000);
    const reading = hold("readFiles", "after");
    const refreshing = vaultStore.refreshFromDisk();
    await reading.asked();
    const pulled = await vaultStore.applySynced({
      kind: "writeText",
      path: "Welcome.md",
      text: "from the phone\n",
      expect: gitBlobSha("older\n"),
      modified: 1,
    });
    expect(pulled).toBe("applied");
    reading.release();
    await refreshing;
    expect(vaultStore.activeFile?.content).toBe("from the phone\n");
  });

  it.each([
    ["started", async () => vaultStore.createDraft(V)!.path],
    ["renamed", async () => (await open(IDEAS), IDEAS)],
  ])("does not close a note that was %s meanwhile", async (what, begin) => {
    mockBackend.setExternal(WELCOME, "something to read\n", Date.now() + 5000);
    const reading = hold("readFiles", "after");
    const refreshing = vaultStore.refreshFromDisk();
    await reading.asked();
    const path = await begin();
    // The new list is still on its way
    const listing = hold("listFiles", "before");
    type(path, "typed");
    const changing = what === "renamed" ? vaultStore.renameNote(path, `${V}\\Plans.md`) : vaultStore.flush(path);
    await listing.asked();
    reading.release();
    await settle();
    listing.release();
    await Promise.all([refreshing, changing]);
    expect(vaultStore.openFiles.map((file) => file.content)).toEqual(["typed"]);
  });

  it("does not close a note that is just being renamed", async () => {
    await open(IDEAS);
    const listing = hold("listFiles", "before");
    const refreshing = vaultStore.refreshFromDisk();
    await listing.asked();
    const renaming = hold("renameFile", "after");
    const renamed = vaultStore.renameNote(IDEAS, `${V}\\Plans.md`);
    await renaming.asked(); // on the disk it has the new name, here not yet
    listing.release();
    await settle(20);
    renaming.release();
    await Promise.all([refreshing, renamed]);
    expect(opened()).toEqual([`${V}\\Plans.md`]);
  });

  it("does not replace what is typed at that moment", async () => {
    await open(WELCOME);
    mockBackend.setExternal(WELCOME, NOTE.replace("five", "five THEIRS"), Date.now() + 5000);
    const reading = hold("readFile", "after");
    const refreshing = vaultStore.refreshFromDisk();
    await reading.asked();
    type(WELCOME, NOTE.replace("one", "one MINE"));
    reading.release();
    await refreshing;
    expect(vaultStore.activeFile?.content).toBe(NOTE.replace("one", "one MINE"));
    await vaultStore.saveAll();
    expect(await onDisk(WELCOME)).toBe("one MINE\ntwo\nthree\nfour\nfive THEIRS\n");
  });

  it("does not show another note in a new one whose name was taken", async () => {
    const draft = vaultStore.createDraft(V)!;
    mockBackend.setExternal(draft.path, "from another program");
    await vaultStore.refreshFromDisk();
    expect(vaultStore.activeFile).toMatchObject({ draft: true, content: "" });
  });

  it("does not close a note because the vault cannot be listed just now", async () => {
    const draft = vaultStore.createDraft(V)!;
    type(draft.path, "typed");
    const refuse = vi.spyOn(mockBackend, "listFiles").mockRejectedValue("The network path was not found");
    await vaultStore.flush(draft.path);
    await vaultStore.refreshFromDisk();
    refuse.mockRestore();
    expect(opened()).toEqual([draft.path]);
  });
});

describe("a vault that is listed after all, with a note open (#193)", () => {
  /** Open the vault with a list that fails, and today's note in front. */
  async function withoutAList() {
    await open(IDEAS);
    await open(WELCOME);
    vi.spyOn(mockBackend, "listFiles").mockRejectedValueOnce("Read dir error");
    await vaultStore.openVault(V);
    expect(vaultStore.listed).toBe(false);
    await open(GROCERIES);
  }

  it("shows what another program wrote to that note meanwhile", async () => {
    await withoutAList();
    mockBackend.setExternal(GROCERIES, "added elsewhere\n");
    await vaultStore.listAgain();
    expect(fileAt(GROCERIES)?.content).toBe("added elsewhere\n");
  });

  it("keeps the note in front while the ones of last time are opened", async () => {
    await withoutAList();
    const fronts = new Set<string | null>();
    const read = mockBackend.readFile.bind(mockBackend);
    vi.spyOn(mockBackend, "readFile").mockImplementation(async (path) => {
      const text = await read(path);
      setTimeout(() => fronts.add(vaultStore.activeFilePath));
      await settle();
      return text;
    });
    await vaultStore.listAgain();
    expect(opened().sort()).toEqual([GROCERIES, IDEAS, WELCOME].sort());
    expect([...fronts]).toEqual([GROCERIES]);
  });
});

describe("which note is in front", () => {
  it("the one clicked last, however long the one before took to open (#197)", async () => {
    const reading = hold("readFile", "after");
    const first = open(WELCOME);
    await reading.asked();
    await open(IDEAS);
    reading.release();
    await first;
    expect(vaultStore.activeFilePath).toBe(IDEAS);
    expect(opened().sort()).toEqual([IDEAS, WELCOME]);
  });

  it("one that was open already, if that was clicked after", async () => {
    await open(GROCERIES);
    await open(IDEAS);
    const reading = hold("readFile", "after");
    const first = open(WELCOME);
    await reading.asked();
    vaultStore.setActiveFile(GROCERIES);
    reading.release();
    await first;
    expect(vaultStore.activeFilePath).toBe(GROCERIES);
  });

  it("a new note, if it was started after the click", async () => {
    const reading = hold("readFile", "after");
    const first = open(WELCOME);
    await reading.asked();
    const draft = vaultStore.createDraft(V)!;
    reading.release();
    await first;
    expect(vaultStore.activeFilePath).toBe(draft.path);
  });

  it("on the phone, only that one stays open", async () => {
    const reading = hold("readFile", "after");
    const first = vaultStore.openOnly(WELCOME, "Welcome.md");
    await reading.asked();
    await vaultStore.openOnly(IDEAS, "Ideas.md");
    reading.release();
    await first;
    expect(opened()).toEqual([IDEAS]);
  });
});

describe("what is under way in a vault that is being left (#201)", () => {
  const refusal = "Path is outside the vault";

  it.each([
    ["a note that was clicked", "readFile", () => open(WELCOME)],
    ["Ctrl+D", "createFile", () => vaultStore.openDailyNote()],
    ["a new note", "createFile", () => vaultStore.createNote("Plan")],
  ] as const)("%s: no message about it", async (_, command, go) => {
    mockBackend.setExternal(`${OTHER}\\Elsewhere.md`, "x");
    const { held, release } = gate();
    vi.spyOn(mockBackend, command).mockImplementationOnce(() => held.then(() => Promise.reject(refusal)));
    const going = go();
    expect(await vaultStore.openVault(OTHER)).toBeNull();
    release();
    await going;
    expect(dialogStore.current).toBeNull();
    expect(opened()).toEqual([]);
  });
});

describe("the daily note's folder, however it is written (#206)", () => {
  const { fileName } = getDailyNotePath(V);

  it.each([
    ["daily", `${V}\\daily\\${fileName}`],
    ["daily/", `${V}\\daily\\${fileName}`],
    ["\\daily\\", `${V}\\daily\\${fileName}`],
    ["Daily", `${V}\\daily\\${fileName}`],
    ["", `${V}\\${fileName}`],
    [".", `${V}\\${fileName}`],
    ["./daily", `${V}\\daily\\${fileName}`],
    ["inbox/daily", `${INBOX}\\daily\\${fileName}`],
  ])("%s: it is the note in the list", async (dailyNoteFolder, path) => {
    settingsStore.update({ dailyNoteFolder });
    await vaultStore.openDailyNote();
    expect(opened()).toEqual([path]);
    expect(vaultStore.notes.map((note) => note.path)).toContain(path);
  });

  it("asked for before the vault is listed: the same", async () => {
    await mockBackend.deleteFile(`${V}\\daily`);
    mockBackend.setExternal(`${V}\\Daily\\2020-01-01.md`, "x");
    vaultStore.vault = null;
    const listing = hold("listFiles", "before");
    const opening = vaultStore.init();
    await listing.asked();
    await vaultStore.openDailyNote();
    listing.release();
    await opening;
    expect(opened()).toEqual([`${V}\\Daily\\${fileName}`]);
  });

  it("the folder for quick notes is the one that is there, too", () => {
    settingsStore.update({ quickNoteFolder: "Inbox/" });
    expect(vaultStore.quickNoteDir()).toBe(INBOX);
  });

  it("a note that is moved into a folder is where the list has it", async () => {
    await open(IDEAS);
    expect(await vaultStore.renameNote(IDEAS, `${V}\\Inbox\\Plans.md`)).toBe(true);
    expect(opened()).toEqual([`${INBOX}\\Plans.md`]);
    expect(vaultStore.notes.map((note) => note.path)).toContain(`${INBOX}\\Plans.md`);
  });

  it("a note is open once, however its path is written", async () => {
    await open(GROCERIES);
    await vaultStore.openFile(`${V}\\inbox/Groceries.md`, "Groceries.md");
    expect(opened()).toEqual([GROCERIES]);
    expect(dialogStore.current).toBeNull();
  });
});

describe("the name of a new note (#202)", () => {
  it.each([
    ["Meeting: plan", `${V}\\Meeting plan.md`],
    ["what?.md", `${V}\\what.md`],
    ["C# notes", `${V}\\C# notes.md`],
    ["Work/Q1: goals", `${V}\\Work\\Q1 goals.md`],
    ["Inbox\\Plan", `${INBOX}\\Plan.md`],
    ["../Plan", `${V}\\Plan.md`],
    // Not a folder that no list shows (#217); a note of that name is no problem
    ["target/Plan", `${V}\\target_\\Plan.md`],
    ["target", `${V}\\target.md`],
  ])("%s", async (name, path) => {
    expect(await vaultStore.createNote(name)).toBe(path);
    expect(opened()).toEqual([path]);
    expect(vaultStore.notes.map((note) => note.path)).toContain(path);
  });

  it("in the folder that was clicked, also if that has a name nobody would type", async () => {
    const folder = `${V}\\Notes `;
    await mockBackend.createDirectory(folder);
    await vaultStore.refreshTree();
    expect(await vaultStore.createNote("Plan", undefined, folder)).toBe(`${folder}\\Plan.md`);
    expect(await vaultStore.createNote("sub/Plan", undefined, folder)).toBe(`${folder}\\sub\\Plan.md`);
  });

  it("a rename that is refused: the user is told why", async () => {
    const access = vi.spyOn(mockBackend, "renameFile").mockRejectedValue("Rename error: Access is denied.");
    expect(await vaultStore.renameNote(INBOX, `${V}\\Notes`)).toBe(false);
    expect(message()).toBe("inbox could not be renamed: Rename error: Access is denied.");
    dialogStore.cancel();
    access.mockRestore();
    expect(await vaultStore.renameNote(IDEAS, WELCOME)).toBe(false);
    expect(message()).toBe('Ideas.md could not be renamed: "Welcome.md" already exists');
    dialogStore.cancel();
    // On the phone, where the title is the name
    expect(await vaultStore.renameToTitle(IDEAS, "???")).toBe(IDEAS);
    expect(message()).toContain("???");
  });

  it("nothing usable, or refused by the system: the user is told", async () => {
    expect(await vaultStore.createNote("???")).toBeNull();
    expect(message()).toContain("???");
    dialogStore.cancel();
    vi.spyOn(mockBackend, "createFile").mockRejectedValue("Write error: Access is denied.");
    expect(await vaultStore.createNote("Plan")).toBeNull();
    expect(message()).toContain("Access is denied");
  });
});
