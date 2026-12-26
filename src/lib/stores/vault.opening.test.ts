// @vitest-environment jsdom
// What may go wrong around the moment a vault is opened: text that is not
// saved yet (#191), changes made by another program meanwhile (#192), a
// folder that cannot be listed (#193), notes deleted meanwhile (#194).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { vaultStore } from "./vault.svelte";
import { settingsStore } from "./settings.svelte";
import { dialogStore } from "./dialogs.svelte";
import { emitMockEvent, mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { linkIndex } from "../services/indexer";
import { searchIndex } from "../services/search";
import { loadSession } from "../services/session";
import { collectNotes } from "../services/vaultTree";

const V = MOCK_VAULT_PATH;
const OTHER = "C:\\other-vault";
const WELCOME = `${V}\\Welcome.md`;
const IDEAS = `${V}\\Ideas.md`;
const ELSEWHERE = `${OTHER}\\Elsewhere.md`;

const listed = () => collectNotes(vaultStore.tree).map((note) => note.path);
const opened = () => vaultStore.openFiles.map((file) => file.path);
const names = () => vaultStore.noteNames.map((note) => note.path);

/** Whatever a failed test left waiting must not hold up the next one. */
const releases: (() => void)[] = [];

/** Hold back the next call of a backend command until `release`. */
function hold(command: "listFiles" | "readFile" | "readFiles" | "writeFile" | "setCurrentVault") {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  releases.push(release);
  const real = mockBackend[command].bind(mockBackend) as (...args: unknown[]) => Promise<unknown>;
  const spy = vi
    .spyOn(mockBackend, command as "listFiles")
    .mockImplementationOnce((async (...args: unknown[]) => {
      // What the backend had read by then, also if it is changed meanwhile
      const answer = command === "readFiles" ? await real(...args) : undefined;
      await held;
      return answer ?? real(...args);
    }) as never);
  return { release, asked: () => vi.waitFor(() => expect(spy).toHaveBeenCalled()) };
}

/** Type into an open note, the way the editor does. */
function type(path: string, text: string) {
  vaultStore.updateContent(path, text);
}

/** Another program writes a file, and the watcher says so. */
async function changedOutside(path: string, text: string) {
  await mockBackend.writeFile(path, text);
  emitMockEvent("fs-change", { kind: "modify", paths: [path] });
}

const soon = { timeout: 3000 };

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  vaultStore.vault = null;
  vaultStore.tree = [];
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  await mockBackend.writeFile(ELSEWHERE, "# Elsewhere\n");
  await vaultStore.init();
});

afterEach(async () => {
  releases.splice(0).forEach((release) => release());
  vi.restoreAllMocks();
  // One more round through the queue: whatever was under way has ended
  await vaultStore.openVault(V);
});

describe("text that is not saved yet when a vault is switched (#191)", () => {
  it("a note that cannot be saved keeps its vault open, and the user is told which one", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    type(WELCOME, "typed on a full disk");
    vi.spyOn(mockBackend, "writeFile").mockRejectedValue("No space left on device");

    const refusal = await vaultStore.openVault(OTHER);

    expect(refusal).toContain("Welcome.md");
    expect(vaultStore.vault?.path).toBe(V);
    expect(vaultStore.activeFile?.content).toBe("typed on a full disk");
    expect(vaultStore.activeFile?.dirty).toBe(true);
  });

  it("what is typed while the switch waits for another write is saved", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await vaultStore.openFile(IDEAS, "Ideas.md");
    const slow = hold("writeFile");
    type(IDEAS, "first");
    const switching = vaultStore.openVault(OTHER);
    await slow.asked();
    // In the note whose turn is over: it had nothing to save then
    type(WELCOME, "typed while it waited");
    slow.release();

    expect(await switching).toBeNull();
    expect(vaultStore.vault?.path).toBe(OTHER);
    expect(await mockBackend.readFile(IDEAS)).toBe("first");
    expect(await mockBackend.readFile(WELCOME)).toBe("typed while it waited");
  });

  it("nothing can be typed while the backend is being told, and a refusal brings the notes back", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.setActiveFile(WELCOME);
    let refuse!: () => void;
    const telling = vi.spyOn(mockBackend, "setCurrentVault").mockImplementationOnce(
      () => new Promise((_, reject) => (refuse = () => reject("Vault path does not exist"))),
    );
    releases.push(() => refuse?.());
    const switching = vaultStore.openVault("C:\\gone");
    await vi.waitFor(() => expect(telling).toHaveBeenCalled());
    // The notes stay, but the editor takes no typing (EditorPane)
    expect(vaultStore.handingOver).toBe(true);
    expect(vaultStore.createDraft(V)).toBeNull();
    // Clicked in the list meanwhile
    const clicked = vaultStore.openFile(`${V}\\inbox\\Groceries.md`, "Groceries.md");
    refuse();

    expect(await switching).toContain("Vault path does not exist");
    await clicked;
    expect(opened()).toEqual([WELCOME, IDEAS, `${V}\\inbox\\Groceries.md`]);
    expect(vaultStore.vault?.path).toBe(V);
    expect(vaultStore.handingOver).toBe(false);
  });

  /** A switch the backend is thinking about until `answer`. */
  async function thinking(path: string) {
    let answer!: (accepted: boolean) => void;
    const real = mockBackend.setCurrentVault.bind(mockBackend);
    const telling = vi.spyOn(mockBackend, "setCurrentVault").mockImplementationOnce(
      (asked) =>
        new Promise((resolve, reject) => {
          answer = (accepted) => (accepted ? resolve(real(asked)) : reject("Vault path does not exist"));
        }),
    );
    releases.push(() => answer?.(false));
    const switching = vaultStore.openVault(path);
    await vi.waitFor(() => expect(telling).toHaveBeenCalled());
    return { switching, answer };
  }

  it.each([true, false])("a note that was just being read (accepted: %s)", async (accepted) => {
    const reading = hold("readFile");
    const clicked = vaultStore.openFile(WELCOME, "Welcome.md");
    await reading.asked();
    const { switching, answer } = await thinking(OTHER);
    reading.release();
    await clicked;
    answer(accepted);
    await switching;
    // Not in the next vault, where it could be neither saved nor closed; and not gone from its own
    expect(opened()).toEqual(accepted ? [] : [WELCOME]);
  });

  it("a change by another program meanwhile is not lost when the backend refuses", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    const { switching, answer } = await thinking("C:\\gone");
    await changedOutside(WELCOME, "newer, from another computer");
    await vi.waitFor(() => expect(linkIndex.getContent(WELCOME)).toBe("newer, from another computer"), soon);
    answer(false);
    await switching;
    expect(vaultStore.activeFile?.content).toBe("newer, from another computer");
  });

  it("the remembered tabs stay as they were, whatever ends meanwhile", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await vaultStore.openFile(IDEAS, "Ideas.md");
    const { switching, answer } = await thinking(OTHER);
    await vaultStore.refreshFromDisk();
    answer(true);
    await switching;
    expect(loadSession(V)?.open).toEqual([WELCOME, IDEAS]);
  });

  it("a note clicked while the backend is being told does not turn up in the next vault", async () => {
    const telling = hold("setCurrentVault");
    const switching = vaultStore.openVault(OTHER);
    await telling.asked();
    const clicked = vaultStore.openFile(WELCOME, "Welcome.md");
    telling.release();
    expect(await switching).toBeNull();
    await clicked;
    expect(opened()).toEqual([]);
  });

  it("closing a note that cannot be saved does not throw its text away", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await vaultStore.openFile(IDEAS, "Ideas.md");
    type(WELCOME, "typed on a full disk");
    const writing = vi.spyOn(mockBackend, "writeFile").mockRejectedValue("No space left on device");
    vaultStore.closeFile(WELCOME);
    await vi.waitFor(() => expect(opened()).toContain(WELCOME));
    expect(vaultStore.openFiles.find((file) => file.path === WELCOME)?.content).toBe("typed on a full disk");
    expect(dialogStore.current?.title).toContain("Welcome.md");
    dialogStore.cancel();

    // There is room again
    writing.mockRestore();
    expect(await vaultStore.saveAll()).toEqual([]);
    expect(await mockBackend.readFile(WELCOME)).toBe("typed on a full disk");
  });

  it("a new note with nothing in it does not hold a switch up", async () => {
    const draft = vaultStore.createDraft(V)!;
    type(draft.path, "x");
    type(draft.path, "");
    expect(await vaultStore.openVault(OTHER)).toBeNull();
    expect(vaultStore.vault?.path).toBe(OTHER);
  });
});

describe("changes made by another program while a vault is being opened (#192)", () => {
  it("an open note shows them, and the index has them", async () => {
    await vaultStore.openVault(OTHER);
    const reading = hold("readFiles");
    const opening = vaultStore.openVault(V);
    await reading.asked();
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await changedOutside(WELCOME, "newer, from another computer");
    reading.release();
    await opening;

    await vi.waitFor(() => expect(vaultStore.activeFile?.content).toBe("newer, from another computer"), soon);
    await vi.waitFor(() => expect(linkIndex.getContent(WELCOME)).toBe("newer, from another computer"), soon);
  });

  it("a note added while the vault is being listed is listed", async () => {
    const list = mockBackend.listFiles.bind(mockBackend);
    let go!: () => void;
    const held = new Promise<void>((resolve) => (go = resolve));
    releases.push(go);
    const spy = vi.spyOn(mockBackend, "listFiles").mockImplementationOnce(async (path) => {
      const before = await list(path);
      await held;
      return before;
    });
    // The vault that is open already: its watcher runs, and still nobody listened
    const opening = vaultStore.openVault(V);
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    await changedOutside(`${V}\\Added.md`, "added");
    await new Promise((resolve) => setTimeout(resolve, 600));
    go();
    await opening;

    await vi.waitFor(() => expect(listed()).toContain(`${V}\\Added.md`), soon);
    await vi.waitFor(() => expect(names()).toContain(`${V}\\Added.md`), soon);
  });
});

describe("a vault that cannot be listed (#193)", () => {
  it("does not show the notes of the vault before, and says why", async () => {
    vi.spyOn(mockBackend, "listFiles").mockRejectedValueOnce("Read dir error: the device is not ready");
    await vaultStore.openVault(OTHER);
    expect(vaultStore.vault?.path).toBe(OTHER);
    expect(listed()).toEqual([]);
    expect(vaultStore.listed).toBe(false);
    expect(vaultStore.error).toContain("the device is not ready");

    // The drive is back
    await vaultStore.openVault(OTHER);
    expect(listed()).toEqual([ELSEWHERE]);
    expect(vaultStore.error).toBeNull();
  });

  it("is all there once it can be listed, also when nobody pressed Try again", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await vaultStore.openVault(OTHER);
    vi.spyOn(mockBackend, "listFiles").mockRejectedValueOnce("Read dir error: the device is not ready");
    await vaultStore.openVault(V);
    // Opened meanwhile, from a link say
    await vaultStore.openFile(IDEAS, "Ideas.md");

    await changedOutside(`${V}\\Added.md`, "added");
    await vi.waitFor(() => expect(vaultStore.listed).toBe(true), soon);
    expect(vaultStore.error).toBeNull();
    await vi.waitFor(() => expect(names()).toContain(WELCOME), soon);
    expect(opened().sort()).toEqual([IDEAS, WELCOME].sort());
    expect(loadSession(V)?.open.slice().sort()).toEqual([IDEAS, WELCOME].sort());
  });

  it("Try again keeps the notes that were opened meanwhile", async () => {
    vi.spyOn(mockBackend, "listFiles").mockRejectedValueOnce("Read dir error: the device is not ready");
    await vaultStore.openVault(V);
    await vaultStore.openFile(IDEAS, "Ideas.md");
    await vaultStore.listAgain();
    expect(vaultStore.listed).toBe(true);
    expect(opened()).toEqual([IDEAS]);
  });

  it("listing it again loses neither a note on its way in nor one that could not be saved", async () => {
    vi.spyOn(mockBackend, "listFiles").mockRejectedValueOnce("Read dir error: the device is not ready");
    await vaultStore.openVault(V);
    await vaultStore.openFile(IDEAS, "Ideas.md");
    type(IDEAS, "typed just now");
    let fail!: (reason: string) => void;
    const writing = vi
      .spyOn(mockBackend, "writeFile")
      .mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    vi.spyOn(dialogStore, "alert").mockResolvedValue(undefined);
    vaultStore.closeFile(IDEAS);
    await vi.waitFor(() => expect(writing).toHaveBeenCalled());
    const reading = hold("readFile");
    const opening = vaultStore.openFile(WELCOME, "Welcome.md");
    await reading.asked();

    const again = vaultStore.listAgain();
    fail("Write error: the device is not ready");
    reading.release();
    await Promise.all([again, opening]);
    await vi.waitFor(() => expect(opened()).toContain(IDEAS));
    expect(opened()).toContain(WELCOME);
    expect(vaultStore.openFiles.find((f) => f.path === IDEAS)).toMatchObject({ content: "typed just now", dirty: true });
  });

  it("keeps its remembered tabs", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await vaultStore.openVault(OTHER);
    vi.spyOn(mockBackend, "listFiles").mockRejectedValueOnce("Read dir error: the device is not ready");
    await vaultStore.openVault(V);
    await vaultStore.refreshFromDisk();
    expect(loadSession(V)?.open).toEqual([WELCOME]);
  });

  it("a note opened before the list is there joins the remembered tabs", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await vaultStore.openVault(OTHER);
    const listing = hold("listFiles");
    const opening = vaultStore.openVault(V);
    await listing.asked();
    await vaultStore.openFile(IDEAS, "Ideas.md");
    listing.release();
    await opening;
    expect(opened().sort()).toEqual([IDEAS, WELCOME].sort());
    // The one the user has just asked for stays in front
    expect(vaultStore.activeFilePath).toBe(IDEAS);
    expect(loadSession(V)?.open.slice().sort()).toEqual([IDEAS, WELCOME].sort());
  });
});

describe("a note that is gone (#194)", () => {
  const found = () => searchIndex.search("Welcome").map((hit) => hit.path);

  it("deleted by another program: gone from links and names too", async () => {
    expect(names()).toContain(WELCOME);
    await mockBackend.deleteFile(WELCOME);
    emitMockEvent("fs-change", { kind: "remove", paths: [WELCOME] });
    await vi.waitFor(() => expect(listed()).not.toContain(WELCOME), soon);
    await vi.waitFor(() => expect(names()).not.toContain(WELCOME), soon);
    expect(linkIndex.getContent(WELCOME)).toBeUndefined();
    expect(found()).not.toContain(WELCOME);
  });

  /** Open the vault, and do something while its notes are being read. */
  async function whileReading(act: () => Promise<unknown>) {
    await vaultStore.openVault(OTHER);
    const reading = hold("readFiles");
    const opening = vaultStore.openVault(V);
    await reading.asked();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const acting = act();
    await new Promise((resolve) => setTimeout(resolve, 20));
    reading.release();
    await Promise.all([opening, acting]);
  }

  it("a folder deleted while the notes are being read: none of its notes comes back", async () => {
    // One with the name of another note, too: the index knows only one of the two by name
    await mockBackend.writeFile(`${V}\\inbox\\Ideas.md`, "the other one");
    await whileReading(() => vaultStore.deleteNotes([`${V}\\inbox`]));
    const inFolder = (path: string) => path.startsWith(`${V}\\inbox\\`);
    expect([...linkIndex.contents()].map(([path]) => path).filter(inFolder)).toEqual([]);
    expect(names().filter(inFolder)).toEqual([]);
    expect(linkIndex.getContent(WELCOME)).toBeDefined();
  });

  it("moved while the notes are being read: found in the new place only", async () => {
    await whileReading(() => vaultStore.moveEntries([WELCOME, `${V}\\inbox`], `${V}\\daily`));
    expect(found()).toContain(`${V}\\daily\\Welcome.md`);
    expect(found()).not.toContain(WELCOME);
    expect(names()).toContain(`${V}\\daily\\inbox\\Groceries.md`);
    expect(names()).not.toContain(`${V}\\inbox\\Groceries.md`);
    expect(linkIndex.getContent(`${V}\\daily\\inbox\\Groceries.md`)).toContain("Oat milk");
  });

  it("deleted while the notes are being read: does not come back", async () => {
    await whileReading(async () => expect(await vaultStore.deleteForGood(WELCOME)).toBe(true));
    expect(linkIndex.getContent(WELCOME)).toBeUndefined();
    expect(names()).not.toContain(WELCOME);
    expect(found()).not.toContain(WELCOME);

    // Written again later, it is a note like any other
    await changedOutside(WELCOME, "back again");
    await vi.waitFor(() => expect(linkIndex.getContent(WELCOME)).toBe("back again"), soon);
    expect(names()).toContain(WELCOME);
  });
});

describe("a note that cannot be read (#201)", () => {
  const LOCKED = `${V}\\inbox\\Locked.md`;

  it("says so when it is clicked, and not when the last session's tabs are opened again", async () => {
    await mockBackend.writeFile(LOCKED, "x");
    await vaultStore.openFile(LOCKED, "Locked.md");
    const read = mockBackend.readFile.bind(mockBackend);
    vi.spyOn(mockBackend, "readFile").mockImplementation(async (path) => {
      if (path === LOCKED) throw "Read error: Access is denied. (os error 5)";
      return read(path);
    });
    const alert = vi.spyOn(dialogStore, "alert").mockResolvedValue(undefined);

    await vaultStore.openVault(OTHER);
    await vaultStore.openVault(V);
    expect(alert).not.toHaveBeenCalled();
    expect(opened()).not.toContain(LOCKED);

    await vaultStore.openFile(LOCKED, "Locked.md");
    expect(alert).toHaveBeenCalledOnce();
    expect(alert.mock.lastCall![0]).toMatch(/Locked\.md.*Access is denied/);
  });
});
