import { beforeEach, describe, expect, it, vi } from "vitest";
import { whereNow } from "../sync/ownChanges";
import * as backend from "./syncBackend";

/** The files that are in the vault, each with its text. */
let disk: Record<string, string | null> = {};
let state: string | null = "{}";
/** The id of the vault that is open. */
let open = "id-of-v";
const only = <T>(vaultId: string | undefined, answer: T): T => {
  if (vaultId !== open) throw new Error("Another vault was opened");
  return answer;
};
const syncHash = vi.fn(async (paths: string[], vaultId?: string) =>
  only(vaultId, Object.fromEntries(paths.map((path) => [path, disk[path]]))),
);
const KEY = "doc-md-own-changes";
const V = "C:\\V";
const gone = (id: string | null = null) => ({ stays: false as const, id });
const stays = { stays: true as const };

/** As after a start of the app: what is in memory is gone, localStorage is not. */
async function started() {
  vi.resetModules();
  vi.doMock("./syncBackend", () => ({
    ...backend,
    syncLoadState: async (vaultId?: string) => only(vaultId, state),
    syncScan: async (vaultId?: string) =>
      only(vaultId, {
        files: Object.keys(disk).map((path) => ({ path, size: path.includes("Film") ? 60 * 1024 * 1024 : 9, modified: 0 })),
      }),
    syncHash,
  }));
  return (await import("./ownChanges")).ownChanges;
}

/** Renames or moves one thing, all the way. */
async function move(own: Awaited<ReturnType<typeof started>>, from: string, to: string, vault = V) {
  (await own.moving(vault, [from]))([[from, to]]);
}

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  syncHash.mockClear();
  disk = { "a.md": "A", "b.md": "B", "Work/Note.md": "N", "Work/Plan.md": "P", "Workshop/Note.md": "W" };
  state = "{}";
  open = "id-of-v";
  localStorage.setItem("doc-md-vault-ids", JSON.stringify({ [V]: [open] }));
});

describe("what doc-md notes down about its own changes (#188)", () => {
  it("each file of a folder with the text it has now, and no other file", async () => {
    const own = await started();
    (await own.deleting(V, ["Work", "b.md"]))([gone("id-1"), gone("id-2")]);
    expect(own.get(V)).toMatchObject([
      { kind: "deleted", files: [["work/note.md", "N", "id-1"], ["work/plan.md", "P", "id-1"], ["b.md", "B", "id-2"]] },
    ]);
    expect(syncHash).toHaveBeenCalledWith(["b.md", "Work/Note.md", "Work/Plan.md"], "id-of-v");
  });

  it("only of the vault that is open, and none of one that sync has not asked about yet", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const own = await started();
    await move(own, "a.md", "c.md", "C:\\New");
    expect(warn).not.toHaveBeenCalled();
    open = "id-of-new";
    await move(own, "a.md", "c.md");
    expect(warn).toHaveBeenCalledOnce();
    own.vaultIs("C:\\New", "");
    await move(own, "a.md", "c.md", "C:\\New");
    own.vaultIs("C:\\New", "id-of-old");
    own.vaultIs("C:\\New", "id-of-new");
    await move(own, "b.md", "d.md", "C:\\New");
    expect(own.get(V)).toEqual([]);
    expect(own.get("C:\\New")).toMatchObject([{ kind: "moved", files: [["b.md", "B", "d.md"]] }]);
  });

  it("where they went, also when the folder is written another way than on the disk", async () => {
    const own = await started();
    await move(own, "work", "Old/Jobs");
    expect(own.get(V)).toMatchObject([
      { kind: "moved", files: [["work/note.md", "N", "old/jobs/note.md"], ["work/plan.md", "P", "old/jobs/plan.md"]] },
    ]);
  });

  it("not what stayed, what was not moved, what is not there, and what could not be read", async () => {
    const own = await started();
    disk["Cloud.md"] = null;
    disk["Film.mp4"] = "F";
    (await own.deleting(V, ["Work", "a.md", "Cloud.md", "Film.mp4", "Nothing.md"]))([stays, gone("id"), gone(), gone(), gone()]);
    (await own.moving(V, ["Work", "b.md"]))([["b.md", "c.md"]]);
    expect(own.get(V)).toMatchObject([
      { kind: "deleted", files: [["a.md", "A", "id"]] },
      { kind: "moved", files: [["b.md", "B", "c.md"]] },
    ]);
    expect(syncHash.mock.calls.flat(2)).not.toContain("Film.mp4");
  });

  it("one of two whose names differ only in capitals, as a phone can have them: not the other one", async () => {
    const own = await started();
    disk = { "Note.md": "A", "note.md": "B", "Work/a.md": "C", "work/a.md": "D" };
    (await own.deleting(V, ["note.md", "Work"]))([gone("id-1"), gone("id-2")]);
    expect(own.get(V)).toMatchObject([{ kind: "deleted", files: [["note.md", "B", "id-1"], ["work/a.md", "C", "id-2"]] }]);
    expect(whereNow(own.get(V))("Note.md", "A")).not.toBeNull();
  });

  it("nothing in a vault that has never synced, and no file is read for it", async () => {
    state = null;
    const own = await started();
    (await own.deleting(V, ["a.md"]))([gone()]);
    await move(own, "b.md", "c.md");
    expect(own.get(V)).toEqual([]);
    expect(syncHash).not.toHaveBeenCalled();
  });

  it("nothing if the texts could not be found out: the delete goes on, and sync may ask", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    syncHash.mockRejectedValueOnce(new Error("Another vault was opened"));
    const own = await started();
    (await own.deleting(V, ["a.md"]))([gone()]);
    expect(own.get(V)).toEqual([]);
  });

  it("the app ends in the middle of a delete: it is known after the restart, until something is put back", async () => {
    await (await started()).deleting(V, ["Work"]);
    const own = await started();
    expect(whereNow(own.get(V))("Work/Note.md", "N")).toBeNull();
    expect(own.upToNow(V)).toHaveLength(1);
    own.putBack(V, ["nobody knows its id"]);
    expect(own.get(V)).toEqual([]);
  });

  it("what is put back is off the list, and the rest is still on it", async () => {
    const own = await started();
    (await own.deleting(V, ["Work", "a.md", "b.md"]))([gone("id-1"), gone("id-2"), gone()]);
    own.putBack(V, ["id-1"]);
    expect(own.get(V)).toMatchObject([{ kind: "deleted", files: [["a.md", "A", "id-2"], ["b.md", "B", null]] }]);
    own.putBack(V, ["id-2"]);
    expect(own.get(V)).toMatchObject([{ kind: "deleted", files: [["b.md", "B", null]] }]);
  });

  it("a delete that is under way is not for a pass that begins now", async () => {
    const own = await started();
    await move(own, "a.md", "c.md");
    const done = await own.deleting(V, ["Work/Note.md"]);
    const before = own.upToNow(V);
    done([gone("id")]);
    own.forget(V, before);
    expect(own.get(V)).toMatchObject([{ kind: "deleted", files: [["work/note.md", "N", "id"]] }]);
    expect(own.upToNow(V)).toHaveLength(1);
  });

  it("what a pass has left out stays on the list, with all that was done to it", async () => {
    const own = await started();
    await move(own, "Work", "Jobs");
    disk = { "Jobs/Note.md": "N", "Jobs/Plan.md": "P", "a.md": "A" };
    (await own.deleting(V, ["Jobs", "a.md"]))([gone("id-1"), gone("id-2")]);
    own.forget(V, own.upToNow(V), ["Work/Note.md"]);
    expect(own.get(V)).toMatchObject([
      { kind: "moved", files: [["work/note.md", "N", "jobs/note.md"]] },
      { kind: "deleted", files: [["jobs/note.md", "N", "id-1"]] },
    ]);
    own.forget(V, own.upToNow(V));
    expect(own.get(V)).toEqual([]);
  });

  it("entries from before a restart are others than those after it", async () => {
    await move(await started(), "Work", "Jobs");
    const own = await started();
    (await own.deleting(V, ["a.md", "b.md"]))([gone("id"), stays]);
    expect(own.get(V)).toMatchObject([{ kind: "moved" }, { kind: "deleted", files: [["a.md", "A", "id"]] }]);
    const [first, second] = own.upToNow(V);
    expect(first).not.toBe(second);
  });

  it("each vault has its own list", async () => {
    const own = await started();
    for (const vault of ["C:\\One", "C:\\Two"]) own.vaultIs(vault, open);
    await move(own, "a.md", "c.md", "C:\\One");
    await move(own, "b.md", "d.md", "C:\\Two");
    own.forget("C:\\Two", own.upToNow("C:\\Two"));
    expect(own.get("C:\\One")).toMatchObject([{ kind: "moved", files: [["a.md", "A", "c.md"]] }]);
    expect(own.get("C:\\Two")).toEqual([]);
  });

  it("the storage is full: no list, rather than one that calls a note deleted which was put back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const own = await started();
    (await own.deleting(V, ["a.md", "b.md"]))([gone("id-1"), gone("id-2")]);
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (value.length > 10) throw new Error("QuotaExceededError");
      real.call(this, key, value);
    });
    own.putBack(V, ["id-1"]);
    expect(own.get(V)).toEqual([]);
  });

  it("a damaged entry does not stop sync", async () => {
    const own = await started();
    await move(own, "Work", "Jobs");
    const all = JSON.parse(localStorage.getItem(KEY)!);
    for (const list of Object.values(all) as unknown[][]) {
      list.unshift(
        null,
        { id: 1, kind: "moved", files: ["a.md"] },
        { id: 2, kind: "deleted", files: 7 },
        { kind: "deleted", files: [["a.md", "A", null]] },
        { id: 3, kind: "moved", files: [["a.md", "A", null]] },
        { id: 4, kind: "deleted", paths: ["a.md"] }, // as it was while this was being built
        { id: 5, kind: "gone", files: [["a.md", "A", null]] },
      );
    }
    localStorage.setItem(KEY, JSON.stringify(all));
    expect(own.get(V)).toMatchObject([{ kind: "moved", files: [["work/note.md", "N", "jobs/note.md"], ["work/plan.md", "P", "jobs/plan.md"]] }]);
  });
});

describe("rules that no test guarded before the third check (#188)", () => {
  it("on a phone the folder's path changes with an update of the app: the list is still that of its one vault", async () => {
    window.history.replaceState(null, "", "/?mobile=1");
    try {
      const own = await started();
      own.vaultIs("/var/one/Documents", open);
      await move(own, "a.md", "c.md", "/var/one/Documents");
      expect(own.get("/var/two/Documents")).toHaveLength(1);
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("an entry of a kind that this version does not know is no entry", async () => {
    const own = await started();
    await move(own, "a.md", "c.md");
    const all = JSON.parse(localStorage.getItem(KEY)!);
    for (const list of Object.values(all) as unknown[][]) list.push({ id: 9, kind: "copied", files: [["b.md", "B", "d.md"]] });
    localStorage.setItem(KEY, JSON.stringify(all));
    expect(own.get(V)).toHaveLength(1);
    expect(whereNow(own.get(V))("b.md", "B")).toBe("b.md");
  });

  it("put back while a pass is under way, and something else is deleted: that is for the next pass", async () => {
    const own = await started();
    (await own.deleting(V, ["a.md"]))([gone("id-1")]);
    const before = own.upToNow(V);
    own.putBack(V, ["id-1"]);
    (await own.deleting(V, ["b.md"]))([gone("id-2")]);
    own.forget(V, before);
    expect(own.get(V)).toMatchObject([{ kind: "deleted", files: [["b.md", "B", "id-2"]] }]);
  });
});
