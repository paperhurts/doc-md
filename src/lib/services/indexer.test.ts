// How the link index reads a vault (#168): in a few backend calls that each
// return the text of many notes, not in one call per note. On the phone
// every call is a round trip between the page and the Rust side, and one per
// note made "Opening your notes…" last about a second on a large vault.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LinkIndex, READ_BATCH } from "./indexer";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "./mock";
import { listFiles } from "./tauri";
import { collectNotes } from "./vaultTree";
import type { FileRead } from "../types";

const V = MOCK_VAULT_PATH;
const MANY = `${V}\\many`;
const notePath = (i: number) => `${MANY}\\note-${i}.md`;

/** `count` made-up notes, each linking to the next one and tagged #bulk. */
async function seedNotes(count: number) {
  await mockBackend.createDirectory(MANY);
  for (let i = 0; i < count; i++) {
    await mockBackend.writeFile(
      notePath(i),
      `# Note ${i}\n\nSee [[note-${(i + 1) % count}]]. #bulk\n`,
    );
  }
}

/** Watch the backend's two ways of reading without changing what they return. */
function watchReads() {
  return {
    one: vi.spyOn(mockBackend, "readFile"),
    many: vi.spyOn(mockBackend, "readFiles"),
  };
}

beforeEach(() => {
  resetMock();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the mock backend's readFiles", () => {
  it("answers in the order asked, with an error entry for a file that is not there", async () => {
    const got = await mockBackend.readFiles([
      `${V}\\Ideas.md`,
      `${V}\\nowhere.md`,
      `${V}\\Welcome.md`,
    ]);
    expect(got).toHaveLength(3);
    expect(got[0]).toEqual({ content: await mockBackend.readFile(`${V}\\Ideas.md`), error: null });
    expect(got[1]!.content).toBeNull();
    expect(got[1]!.error).toMatch(/not found/i);
    expect(got[2]).toEqual({ content: await mockBackend.readFile(`${V}\\Welcome.md`), error: null });
  });
});

describe("indexVault", () => {
  it("reads the vault in a few calls, not one per note", async () => {
    await seedNotes(450);
    const tree = await listFiles(V);
    const notes = collectNotes(tree).map((n) => n.path);
    const reads = watchReads();

    await new LinkIndex().indexVault(tree);

    expect(reads.one).not.toHaveBeenCalled();
    expect(reads.many.mock.calls.length).toBe(Math.ceil(notes.length / READ_BATCH));
    const asked = reads.many.mock.calls.flatMap(([paths]) => paths);
    for (const [paths] of reads.many.mock.calls) {
      expect(paths.length).toBeLessThanOrEqual(READ_BATCH);
    }
    // Every note once, in the tree's order
    expect(asked).toEqual(notes);
  });

  it("indexes the same text, links and tags as before", async () => {
    await seedNotes(450);
    const tree = await listFiles(V);
    const notes = collectNotes(tree).map((n) => n.path);
    const index = new LinkIndex();

    const result = await index.indexVault(tree);

    expect(result.notesIndexed).toBe(notes.length);
    for (const path of notes) {
      expect(index.getContent(path)).toBe(await mockBackend.readFile(path));
    }
    expect(index.forwardLinks.get(notePath(7))).toEqual(["note-8"]);
    expect(index.backlinks.get("note-8")).toEqual([notePath(7)]);
    expect(index.allTags.get("bulk")).toHaveLength(450);
    // A second pass over the same tree reads nothing: the index knows when it read each note
    const reads = watchReads();
    const again = await index.syncWithTree(tree);
    expect(again).toEqual({ changed: [], removed: [] });
    expect(reads.one).not.toHaveBeenCalled();
    expect(reads.many).not.toHaveBeenCalled();
  });

  it("skips a note that cannot be read and indexes the rest", async () => {
    await seedNotes(5);
    const tree = await listFiles(V);
    const bad = notePath(2);
    const real = mockBackend.readFiles.bind(mockBackend);
    vi.spyOn(mockBackend, "readFiles").mockImplementation(async (paths: string[]) =>
      (await real(paths)).map(
        (entry, i): FileRead =>
          paths[i] === bad ? { content: null, error: "Read error: not valid UTF-8" } : entry,
      ),
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const index = new LinkIndex();

    await index.indexVault(tree);

    expect(index.getContent(bad)).toBeUndefined();
    expect(index.getContent(notePath(1))).toContain("# Note 1");
    expect(index.getContent(notePath(3))).toContain("# Note 3");
    expect(logged.mock.calls.some((call) => String(call[0]).includes(bad))).toBe(true);
  });

  it("keeps the notes of the other calls when one call fails as a whole", async () => {
    await seedNotes(450);
    const tree = await listFiles(V);
    const notes = collectNotes(tree).map((n) => n.path);
    const real = mockBackend.readFiles.bind(mockBackend);
    let call = 0;
    vi.spyOn(mockBackend, "readFiles").mockImplementation(async (paths: string[]) => {
      if (++call === 2) throw new Error("backend went away");
      return real(paths);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const index = new LinkIndex();

    await index.indexVault(tree);

    const second = notes.slice(READ_BATCH, 2 * READ_BATCH);
    expect(index.getContent(second[0]!)).toBeUndefined();
    expect(index.getContent(notes[0]!)).toBeDefined();
    expect(index.getContent(notes[2 * READ_BATCH]!)).toBeDefined();
  });
});

describe("a note saved while the index is reading", () => {
  // The store indexes a saved note's new text at once. A batch that was
  // already on its way back still holds the older text, and must not win.
  it("keeps the newer text when the whole vault is being read", async () => {
    await seedNotes(3);
    const tree = await listFiles(V);
    const index = new LinkIndex();
    const real = mockBackend.readFiles.bind(mockBackend);
    vi.spyOn(mockBackend, "readFiles").mockImplementationOnce(async (paths: string[]) => {
      const reads = await real(paths);
      await mockBackend.writeFile(notePath(1), "# Note 1, saved meanwhile\n");
      await index.indexFile(notePath(1), "# Note 1, saved meanwhile\n");
      return reads;
    });

    await index.indexVault(tree);

    expect(index.getContent(notePath(1))).toBe("# Note 1, saved meanwhile\n");
    expect(index.forwardLinks.get(notePath(1))).toEqual([]);
    expect(index.getContent(notePath(0))).toContain("# Note 0");
  });

  it("keeps the newer text when changed notes are being read, and reads the note again next time", async () => {
    await seedNotes(3);
    const index = new LinkIndex();
    await index.indexVault(await listFiles(V));
    await new Promise((resolve) => setTimeout(resolve, 5));
    await mockBackend.writeFile(notePath(0), "# Note 0, first save\n");
    const tree = await listFiles(V);
    const real = mockBackend.readFiles.bind(mockBackend);
    const reads = vi
      .spyOn(mockBackend, "readFiles")
      .mockImplementationOnce(async (paths: string[]) => {
        const held = await real(paths); // holds the first save
        await new Promise((resolve) => setTimeout(resolve, 5));
        await mockBackend.writeFile(notePath(0), "# Note 0, second save\n");
        await index.indexFile(notePath(0), "# Note 0, second save\n");
        return held;
      });

    const first = await index.syncWithTree(tree);
    expect(first.changed).toEqual([]);
    expect(index.getContent(notePath(0))).toBe("# Note 0, second save\n");

    const second = await index.syncWithTree(await listFiles(V));
    expect(reads).toHaveBeenCalledTimes(2);
    expect(reads.mock.calls[1]![0]).toEqual([notePath(0)]);
    expect(second.changed).toEqual([]);
    expect(index.getContent(notePath(0))).toBe("# Note 0, second save\n");
  });
});

describe("syncWithTree", () => {
  it("reads only the notes that are new or changed, in one call", async () => {
    await seedNotes(5);
    const index = new LinkIndex();
    await index.indexVault(await listFiles(V));

    // The mock stamps a write with the clock: move it, so the change shows in the tree
    await new Promise((resolve) => setTimeout(resolve, 5));
    await mockBackend.writeFile(notePath(1), "# Note 1, edited\n\n#edited\n");
    await mockBackend.writeFile(`${MANY}\\note-new.md`, "# Brand new\n");
    const reads = watchReads();

    const result = await index.syncWithTree(await listFiles(V));

    expect(reads.one).not.toHaveBeenCalled();
    expect(reads.many).toHaveBeenCalledTimes(1);
    expect([...reads.many.mock.calls[0]![0]].sort()).toEqual(
      [notePath(1), `${MANY}\\note-new.md`].sort(),
    );
    expect([...result.changed].sort()).toEqual([notePath(1), `${MANY}\\note-new.md`].sort());
    expect(index.getContent(notePath(1))).toContain("edited");
    expect(index.allTags.get("edited")).toEqual([notePath(1)]);
    expect(index.getContent(`${MANY}\\note-new.md`)).toBe("# Brand new\n");
  });

  it("leaves a note alone when it cannot be read, and reads it again next time", async () => {
    await seedNotes(3);
    const index = new LinkIndex();
    await index.indexVault(await listFiles(V));
    await new Promise((resolve) => setTimeout(resolve, 5));
    await mockBackend.writeFile(notePath(0), "# Note 0, edited\n");
    const real = mockBackend.readFiles.bind(mockBackend);
    const failing = vi
      .spyOn(mockBackend, "readFiles")
      .mockImplementation(async (paths: string[]) =>
        paths.map((): FileRead => ({ content: null, error: "Read error: busy" })),
      );
    vi.spyOn(console, "error").mockImplementation(() => {});

    const first = await index.syncWithTree(await listFiles(V));
    expect(first.changed).toEqual([]);
    expect(index.getContent(notePath(0))).toContain("See [[note-1]]");

    failing.mockImplementation(real);
    const second = await index.syncWithTree(await listFiles(V));
    expect(second.changed).toEqual([notePath(0)]);
    expect(index.getContent(notePath(0))).toBe("# Note 0, edited\n");
  });
});

// Another vault is opened while this one is still being read (#189)
describe("an index that is emptied for another vault", () => {
  const OTHER = "C:\\other-vault";

  it("takes nothing more from the vault before, also not from a refresh that was still waiting its turn", async () => {
    await mockBackend.writeFile(`${OTHER}\\Elsewhere.md`, "# Elsewhere\n");
    const index = new LinkIndex();
    const [here, there] = [await listFiles(V), await listFiles(OTHER)];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const read = mockBackend.readFiles.bind(mockBackend);
    const reading = vi.spyOn(mockBackend, "readFiles").mockImplementationOnce((paths) => held.then(() => read(paths)));
    const running = index.syncWithTree(here);
    await vi.waitFor(() => expect(reading).toHaveBeenCalled());
    const waiting = index.syncWithTree(here);
    await index.indexVault(there);
    release();
    await running;
    expect(await waiting).toEqual({ changed: [], removed: [] });
    expect([...index.contents()].map(([path]) => path)).toEqual([`${OTHER}\\Elsewhere.md`]);
  });
});
