// @vitest-environment jsdom
// Names that change in nothing but their capitals, on a disk that does not tell
// these apart (#184, #230, #232), and folders that doc-md would hide (#233).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { vaultStore } from "./vault.svelte";
import { settingsStore } from "./settings.svelte";
import { dialogStore } from "./dialogs.svelte";
import { emitMockEvent, mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { mockSync } from "../services/mockSync";
import { bindSyncVault, syncStatus } from "../services/syncBackend";
import { linkIndex } from "../services/indexer";
import { searchIndex } from "../services/search";
import { listenEvent } from "../services/events";
import { triggerCapture } from "../services/screenshot";

const V = MOCK_VAULT_PATH;
const PLAN = `${V}\\plan.md`;
const RENAMED = `${V}\\Plan.md`;
const TEXT = "# Plan\n\nzebra #animals [[Ideas]]\n";

const name = (path: string) => path.split("\\").pop()!;
const open = (path: string) => vaultStore.openFile(path, name(path));
const opened = () => vaultStore.openFiles.map((file) => file.path);
const found = () => searchIndex.search("zebra").map((hit) => hit.path);
const files = () => mockBackend.allFiles().map((file) => file.path);

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  vaultStore.vault = null;
  vaultStore.tree = [];
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  mockBackend.setExternal(PLAN, TEXT);
  await vaultStore.init();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (dialogStore.current) dialogStore.cancel();
  await vaultStore.openVault(V);
});

describe("a rename in capitals that sync brings from another device (#184)", () => {
  const respell = (path: string, to: string, wanted = () => true) =>
    vaultStore.applySynced({ kind: "respell", path, to }, wanted);

  beforeEach(async () => bindSyncVault((await syncStatus()).vaultId));

  it("open notes go along, with text that is not saved yet and one that is not on the disk", async () => {
    const groceries = `${V}\\inbox\\Groceries.md`;
    await open(groceries);
    vaultStore.updateContent(groceries, "typed just now\n");
    vaultStore.scheduleSave(groceries);
    const draft = vaultStore.createDraft(`${V}\\inbox`)!;
    const draftName = draft.name;

    expect(await respell("inbox", "Inbox")).toBe("applied");

    expect(opened()).toEqual([`${V}\\Inbox\\Groceries.md`, `${V}\\Inbox\\${draftName}`]);
    expect(await vaultStore.saveAll()).toEqual([]);
    expect(await mockBackend.readFile(`${V}\\Inbox\\Groceries.md`)).toBe("typed just now\n");
    expect(files().filter((path) => path.startsWith(`${V}\\inbox\\`))).toEqual([]);
  });

  it("afterwards the note is listed and found under its new name, once", async () => {
    await open(PLAN);
    expect(await respell("plan.md", "Plan.md")).toBe("applied");
    await vaultStore.refreshAfterSync(["Plan.md"], ["plan.md"]);
    expect(found()).toEqual([RENAMED]);
    expect(opened()).toEqual([RENAMED]);
    expect(vaultStore.activeFilePath).toBe(RENAMED);
  });

  it("nothing happens if the disk refuses, or the user has disconnected meanwhile", async () => {
    await open(PLAN);
    vi.spyOn(mockSync, "respell").mockResolvedValueOnce(false);
    expect(await respell("plan.md", "Plan.md")).toBe("skipped");
    expect(await respell("plan.md", "Plan.md", () => false)).toBe("skipped");
    expect(opened()).toEqual([PLAN]);
    expect(files()).toContain(PLAN);
  });
});

describe("a rename in capitals, and what the watcher says about it (#232)", () => {
  /** The disk finds a file however its name is spelled. */
  function oneSpelling() {
    const real = (path: string) => files().find((file) => file.toLowerCase() === path.toLowerCase()) ?? path;
    const read = mockBackend.readFile.bind(mockBackend);
    vi.spyOn(mockBackend, "readFile").mockImplementation((path) => read(real(path)));
  }

  /** The watcher names each of these; doc-md has taken them in when this resolves. */
  async function reported(...paths: string[]) {
    const read = vi.mocked(mockBackend.readFile);
    read.mockClear();
    for (const path of paths) emitMockEvent("fs-change", { kind: "modify", paths: [path] });
    await vi.waitFor(() => expect(read).toHaveBeenCalledWith(paths[paths.length - 1]), { timeout: 2000 });
    await vi.waitFor(() => expect(found().length).toBeGreaterThan(0));
    await vaultStore.queued(async () => {});
  }

  it("the note is in search, tags and backlinks once, and opens as one tab", async () => {
    oneSpelling();
    await open(PLAN);
    expect(await vaultStore.renameNote(PLAN, RENAMED)).toBe(true);
    // Windows and macOS report the old name as well
    await reported(PLAN, RENAMED);

    expect(found()).toEqual([RENAMED]);
    expect(linkIndex.getBacklinks("Ideas").map((link) => link.path).filter((path) => /plan/i.test(path))).toEqual([RENAMED]);
    expect([...(linkIndex.allTags.get("animals") ?? [])]).toEqual([RENAMED]);
    for (const path of found()) await open(path);
    expect(opened()).toEqual([RENAMED]);
  });

  it("renamed by another program, alone or with its folder: an open note goes along with what is typed in it", async () => {
    oneSpelling();
    const [old, now] = [`${V}\\inbox\\Groceries.md`, `${V}\\Inbox\\Groceries.md`];
    for (const path of [PLAN, old]) await open(path);
    vaultStore.updateContent(old, "typed just now\n");
    await mockBackend.renameFile(PLAN, RENAMED);
    await mockBackend.renameFile(`${V}\\inbox`, `${V}\\Inbox`);
    emitMockEvent("fs-change", { kind: "modify", paths: [`${V}\\inbox`, `${V}\\Inbox`, PLAN, RENAMED] });

    await vi.waitFor(() => expect(opened()).toEqual([RENAMED, now]), { timeout: 2000 });
    expect(vaultStore.activeFile).toMatchObject({ path: now, content: "typed just now\n", dirty: true });
    expect(await vaultStore.saveAll()).toEqual([]);
    expect(await mockBackend.readFile(now)).toBe("typed just now\n");
    expect(files()).not.toContain(old);
  });

  it("open under both names: they do not become two tabs with one path", async () => {
    oneSpelling();
    await open(PLAN);
    mockBackend.setExternal(RENAMED, TEXT);
    await mockBackend.deleteFile(PLAN);
    await open(RENAMED);
    expect(opened()).toEqual([PLAN, RENAMED]);
    await vaultStore.refreshFromDisk();
    expect(opened()).toEqual([RENAMED]);
  });

  it("clicked under its new name while doc-md looks whether it is the same: open once (#256)", async () => {
    oneSpelling();
    await open(PLAN);
    await mockBackend.renameFile(PLAN, RENAMED);
    const read = vi.mocked(mockBackend.readFile);
    const plain = read.getMockImplementation()!;
    let clicked: Promise<void> | undefined;
    read.mockImplementation(async (path) => {
      if (path === PLAN && !clicked) await (clicked = open(RENAMED));
      return plain(path);
    });
    await vaultStore.refreshFromDisk();
    expect(clicked).toBeDefined();
    expect(opened()).toEqual([RENAMED]);
    expect(vaultStore.activeFilePath).toBe(RENAMED);
  });

  it("the same when the watcher reports it, with text that is not saved yet: it is in the note (#256)", async () => {
    oneSpelling();
    await open(PLAN);
    vaultStore.updateContent(PLAN, "typed just now\n");
    await mockBackend.renameFile(PLAN, RENAMED);
    const read = vi.mocked(mockBackend.readFile);
    const plain = read.getMockImplementation()!;
    let clicked: Promise<void> | undefined;
    read.mockImplementation(async (path) => {
      if (path === PLAN && !clicked) await (clicked = open(RENAMED));
      return plain(path);
    });
    emitMockEvent("fs-change", { kind: "modify", paths: [PLAN, RENAMED] });
    await vi.waitFor(() => expect(clicked).toBeDefined(), { timeout: 2000 });
    await vaultStore.queued(async () => {});
    expect(new Set(opened()).size).toBe(opened().length);
    expect(vaultStore.openFiles.some((file) => file.content === "typed just now\n")).toBe(true);
  });

  it.each(["without", "with"])("clicked before doc-md gets to looking, %s unsaved text: one tab in the end (#256)", async (unsaved) => {
    oneSpelling();
    // Windows finds the file by either name, also for writing
    const write = mockBackend.saveFile.bind(mockBackend);
    vi.spyOn(mockBackend, "saveFile").mockImplementation((path, ...rest) => write(path === PLAN ? RENAMED : path, ...rest));
    await open(PLAN);
    if (unsaved === "with") vaultStore.updateContent(PLAN, "typed just now\n");
    await mockBackend.renameFile(PLAN, RENAMED);
    const ideas = `${V}\\Ideas.md`;
    for (const path of [RENAMED, ideas]) await open(path);
    // Back to the tab with the old name: the note stays in front, not the last tab
    vaultStore.activeFilePath = PLAN;
    for (let round = 0; round < 2; round++) {
      emitMockEvent("fs-change", { kind: "modify", paths: [PLAN, RENAMED] });
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(await vaultStore.saveAll()).toEqual([]);
    }
    expect(opened()).toEqual([RENAMED, ideas]);
    expect(vaultStore.activeFilePath).toBe(RENAMED);
    expect(vaultStore.activeFile?.content).toBe(unsaved === "with" ? "typed just now\n" : TEXT);
  });

  it("it is open again when doc-md is started the next time (#256)", async () => {
    oneSpelling();
    await open(PLAN);
    await mockBackend.renameFile(PLAN, RENAMED);
    emitMockEvent("fs-change", { kind: "modify", paths: [PLAN, RENAMED] });
    await vi.waitFor(() => expect(opened()).toEqual([RENAMED]), { timeout: 2000 });
    vaultStore.vault = null;
    vaultStore.openFiles = [];
    vaultStore.activeFilePath = null;
    await vaultStore.init();
    expect(opened()).toEqual([RENAMED]);
  });

  it("where capitals count, another note is not taken for the one that is open", async () => {
    mockBackend.setExternal(RENAMED, "another note\n");
    await open(PLAN);
    await mockBackend.deleteFile(PLAN);
    emitMockEvent("fs-change", { kind: "remove", paths: [PLAN, RENAMED] });
    await vi.waitFor(() => expect(found()).toEqual([]), { timeout: 2000 });
    await vaultStore.queued(async () => {});
    expect(opened()).toEqual([PLAN]);
  });

  it("a folder that another program renames: its notes are found where they are now", async () => {
    mockBackend.setExternal(`${V}\\Work\\stripes.md`, "zebra\n");
    await vaultStore.refreshFromDisk();
    await mockBackend.renameFile(`${V}\\Work`, `${V}\\Office`);
    emitMockEvent("fs-change", { kind: "modify", paths: [`${V}\\Work`, `${V}\\Office`] });
    await vi.waitFor(() => expect(found().sort()).toEqual([`${V}\\Office\\stripes.md`, PLAN]), { timeout: 2000 });
  });

  it("a change to a note is taken in, also if the vault could not be listed just then", async () => {
    oneSpelling();
    vi.spyOn(mockBackend, "listFiles").mockRejectedValue(new Error("busy"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockBackend.setExternal(PLAN, "zebra and lion\n");
    await reported(PLAN);
    await vi.waitFor(() => expect(searchIndex.search("lion").map((hit) => hit.path)).toEqual([PLAN]));
  });
});

describe("a note never gets the name of another one", () => {
  it("not of one that is still being closed, and may be put back (#242)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const inbox = `${V}\\inbox`;
    // The disk is nearly full: only a short text still fits
    const save = mockBackend.saveFile.bind(mockBackend);
    vi.spyOn(mockBackend, "saveFile").mockImplementation(async (path, text, seen) => {
      if (text.length > 100) throw new Error("No space left on device");
      return save(path, text, seen);
    });
    const first = vaultStore.createDraft(inbox)!;
    vaultStore.updateContent(first.path, "Call the plumber");
    await vaultStore.flush(first.path);
    // Not listed yet, as in a large vault
    vaultStore.tree = [];
    const long = "and tell him about the leak ".repeat(10);
    vaultStore.updateContent(first.path, long);
    vaultStore.closeFile(first.path);
    const second = vaultStore.createDraft(inbox)!;
    vaultStore.updateContent(second.path, "Buy tape");
    await vi.waitFor(() => expect(vaultStore.openFiles).toHaveLength(2));
    await vaultStore.flush(vaultStore.activeFilePath!);

    const [one, other] = opened();
    expect(one).not.toBe(other);
    vaultStore.closeFile(vaultStore.openFiles.find((file) => file.content === "Buy tape")!.path);
    await vaultStore.queued(async () => {});
    expect(vaultStore.openFiles.map((file) => file.content)).toEqual([long]);
  });

  it("nor its folder another spelling, also after a first listing that failed (#243)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await mockBackend.deleteFile(`${V}\\daily`);
    mockBackend.setExternal(`${V}\\Daily\\2026-01-01.md`, "old day\n");
    vi.spyOn(mockBackend, "listFiles").mockRejectedValueOnce(new Error("The network path was not found"));
    await vaultStore.init();
    expect(vaultStore.listed).toBe(false);
    await vaultStore.openDailyNote();
    expect(vaultStore.activeFilePath).toMatch(/\\Daily\\[^\\]+$/);
    // And the vault is listed again
    await vi.waitFor(() => expect(vaultStore.listed).toBe(true));
  });
});

describe("folders from Settings that doc-md would hide (#233)", () => {
  it.each([
    ["target", "target_"],
    ["Work/target", "Work\\target_"],
    ["node_modules", "node_modules_"],
    [".journal", "journal"],
    ["../outside", "outside"],
    ["inbox/.", "inbox"],
  ])("daily notes and quick notes in %s", async (typed, folder) => {
    settingsStore.update({ dailyNoteFolder: typed, quickNoteFolder: typed });
    await vaultStore.openDailyNote();
    expect(vaultStore.activeFilePath).toMatch(new RegExp(`^${`${V}\\${folder}\\`.replace(/[\\.]/g, "\\$&")}[^\\\\]+$`));
    expect(vaultStore.notes.map((note) => note.path)).toContain(vaultStore.activeFilePath);
    expect(vaultStore.quickNoteDir()).toBe(`${V}\\${folder}`);
  });

  it("screenshots go to a folder that is listed, spelled as the disk spells it", async () => {
    mockBackend.setExternal(`${V}\\Media\\a.png`, "");
    await vaultStore.refreshFromDisk();
    for (const [typed, folder] of [["target", "target_"], ["media", "Media"]]) {
      settingsStore.update({ attachmentFolder: typed });
      const captured = new Promise<{ relPath: string }>((resolve) => void listenEvent("screenshot-captured", resolve));
      await triggerCapture();
      expect((await captured).relPath).toMatch(new RegExp(`^${folder}/screenshot-`));
    }
  });
});
