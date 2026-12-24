import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { reconcile, saveNote } from "./noteSave";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "./mock";
import { conflictSource } from "../sync/plan";

const NOTE = "# Groceries\n\n- [ ] Oat milk\n- [ ] Eggs\n\nNotes go here.\n";
const PATH = `${MOCK_VAULT_PATH}\\Groceries.md`;

const onDisk = (path = PATH) => mockBackend.readFile(path);
const copies = async () =>
  (await mockBackend.listFiles(MOCK_VAULT_PATH)).map((e) => e.path).filter((p) => p.includes("(conflict from"));

beforeEach(() => {
  resetMock();
  mockBackend.setExternal(PATH, NOTE);
});
afterEach(() => vi.restoreAllMocks());

describe("reconcile", () => {
  it("does not put old text back over a change that sync pulled", () => {
    // The phone ticked a box; sync wrote that to disk while the note was open
    const pulled = NOTE.replace("- [ ] Oat milk", "- [x] Oat milk");
    const typed = NOTE.replace("Notes go here.", "Bring a bag.");
    expect(reconcile(NOTE, typed, pulled)).toEqual({
      kind: "merged",
      text: "# Groceries\n\n- [x] Oat milk\n- [ ] Eggs\n\nBring a bag.\n",
    });
  });

  it("keeps both versions when the same line was changed", () => {
    const pulled = NOTE.replace("Eggs", "Duck eggs");
    const typed = NOTE.replace("Eggs", "Free-range eggs");
    expect(reconcile(NOTE, typed, pulled)).toEqual({ kind: "both", text: typed, other: pulled });
  });
});

describe("saveNote", () => {
  it("writes what was typed when nobody else touched the note", async () => {
    const typed = NOTE.replace("Eggs", "Duck eggs");
    expect(await saveNote(PATH, NOTE, typed)).toEqual({ text: typed, copy: null });
    expect(await onDisk()).toBe(typed);
  });

  it("writes both sets of changes, and says so", async () => {
    mockBackend.setExternal(PATH, NOTE.replace("- [ ] Oat milk", "- [x] Oat milk"));
    const both = "# Groceries\n\n- [x] Oat milk\n- [ ] Eggs\n\nBring a bag.\n";
    expect(await saveNote(PATH, NOTE, NOTE.replace("Notes go here.", "Bring a bag."))).toEqual({ text: both, copy: null });
    expect(await onDisk()).toBe(both);
  });

  it("the same lines: the other version is kept, and a second one in the same minute as well", async () => {
    const [first, second] = ["Duck eggs", "No eggs"].map((eggs) => NOTE.replace("Eggs", eggs));
    const typed = NOTE.replace("Eggs", "Free-range eggs");
    mockBackend.setExternal(PATH, first);
    const saved = await saveNote(PATH, NOTE, typed);
    expect(saved.text).toBe(typed);
    expect(await onDisk()).toBe(typed);
    expect(await onDisk(saved.copy!)).toBe(first);
    expect(conflictSource(saved.copy!.split("\\").pop()!)).toBe("Groceries.md");

    mockBackend.setExternal(PATH, second);
    await saveNote(PATH, typed, typed.replace("Free-range", "Two free-range"));
    expect((await Promise.all((await copies()).map(onDisk))).sort()).toEqual([first, second].sort());
  });

  it("Windows line endings are no change of their own (#214)", async () => {
    // The editor hands every text back with \n
    const typed = NOTE.replace("Eggs", "Duck eggs");
    mockBackend.setExternal(PATH, NOTE.replace("Notes go here.", "Bring a bag.").replaceAll("\n", "\r\n"));
    const both = typed.replace("Notes go here.", "Bring a bag.");
    expect(await saveNote(PATH, NOTE.replaceAll("\n", "\r\n"), typed)).toEqual({ text: both, copy: null });
    expect(await onDisk()).toBe(both);
  });

  it("a note that cannot be written: one copy, not one with every try, and it is named (#203)", async () => {
    const theirs = NOTE.replace("Eggs", "Duck eggs");
    mockBackend.setExternal(PATH, theirs);
    const write = mockBackend.writeFile.bind(mockBackend);
    const inUse = vi.spyOn(mockBackend, "writeFile").mockImplementation((path, text) =>
      path === PATH ? Promise.reject("Write error: in use by another process") : write(path, text),
    );
    for (const eggs of ["2 eggs", "20 eggs"]) {
      await expect(saveNote(PATH, NOTE, NOTE.replace("Eggs", eggs))).rejects.toThrow(/in use.*Groceries \(conflict from/);
    }
    expect(await copies()).toHaveLength(1);

    // At last it goes through, and the copy is still the one to look at
    inUse.mockRestore();
    const typed = NOTE.replace("Eggs", "20 eggs");
    expect(await saveNote(PATH, NOTE, typed)).toEqual({ text: typed, copy: (await copies())[0] });

    // The same again after the user has thrown the copy away
    mockBackend.setExternal(PATH, theirs);
    await mockBackend.deleteFile((await copies())[0]);
    await saveNote(PATH, NOTE, typed);
    expect(await onDisk((await copies())[0])).toBe(theirs);
  });

  it("brings back a note that was deleted while it was being typed in", async () => {
    await mockBackend.deleteFile(PATH);
    await saveNote(PATH, NOTE, `${NOTE}More.\n`);
    expect(await onDisk()).toBe(`${NOTE}More.\n`);
  });

  it("does not write over a file that cannot be read (#204)", async () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0x41]);
    mockBackend.putBytes(PATH, bytes);
    await expect(saveNote(PATH, NOTE, `${NOTE}More.\n`)).rejects.toThrow("UTF-8");
    expect(mockBackend.getBytes(PATH)).toEqual(bytes);
  });

  it("looks again when somebody else is quicker once more, and gives up at some point", async () => {
    const save = mockBackend.saveFile.bind(mockBackend);
    let line = 0;
    const others = (times: number) =>
      vi.spyOn(mockBackend, "saveFile").mockImplementation(async (...args) => {
        if (line < times) mockBackend.setExternal(PATH, `${NOTE}theirs ${++line}\n`);
        return save(...args);
      });
    others(2);
    const typed = NOTE.replace("# Groceries", "# Shopping");
    expect((await saveNote(PATH, NOTE, typed)).text).toBe(`${typed}theirs 2\n`);
    expect(await onDisk()).toBe(`${typed}theirs 2\n`);

    others(Infinity);
    await expect(saveNote(PATH, NOTE, typed)).rejects.toThrow("keeps changing");
  });
});
