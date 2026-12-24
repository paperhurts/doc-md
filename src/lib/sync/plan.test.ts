import { describe, it, expect } from "vitest";
import {
  caseClashes,
  conflictCopyPath,
  conflictSource,
  isConflictCopy,
  isCopyOf,
  isIgnoredPath,
  isNotePath,
  oneSpelling,
  pathProblem,
  plan,
  respellBase,
  type Action,
} from "./plan";
import type { Manifest } from "./types";

const m = (entries: Record<string, string>): Manifest => new Map(Object.entries(entries));
const one = (base: Manifest, local: Manifest, remote: Manifest): Action | undefined => {
  const actions = plan(base, local, remote);
  expect(actions.length).toBeLessThanOrEqual(1);
  return actions[0];
};

describe("plan: every row of the base / local / remote table", () => {
  const A = "a".repeat(40);
  const B = "b".repeat(40);
  const C = "c".repeat(40);
  const none = m({});

  it("gone from the repo, but put back here: sent, not deleted (#174)", () => {
    const here = m({ "a.md": A });
    expect(plan(here, here, none).map((action) => action.kind)).toEqual(["pullDelete"]);
    expect(plan(here, here, none, new Set(["a.md"]))).toEqual([{ kind: "push", path: "a.md", sha: A }]);
    // Its folder may have got other capitals since
    const respelled = m({ "Inbox/A.md": A });
    expect(plan(respelled, respelled, none, new Set(["inbox/a.md"])).map((action) => action.kind)).toEqual(["push"]);
    // An edit from another device still arrives
    expect(plan(here, here, m({ "a.md": B }), new Set(["a.md"])).map((action) => action.kind)).toEqual(["pull"]);
  });

  it("same / same: nothing", () => {
    expect(plan(m({ "n.md": A }), m({ "n.md": A }), m({ "n.md": A }))).toEqual([]);
  });

  it("changed locally / same remotely: push", () => {
    expect(one(m({ "n.md": A }), m({ "n.md": B }), m({ "n.md": A }))).toEqual({
      kind: "push",
      path: "n.md",
      sha: B,
    });
  });

  it("new locally: push", () => {
    expect(one(none, m({ "n.md": A }), none)).toEqual({ kind: "push", path: "n.md", sha: A });
  });

  it("deleted locally / same remotely: delete in the repo", () => {
    expect(one(m({ "n.md": A }), none, m({ "n.md": A }))).toEqual({ kind: "pushDelete", path: "n.md" });
  });

  it("same locally / changed remotely: pull", () => {
    expect(one(m({ "n.md": A }), m({ "n.md": A }), m({ "n.md": B }))).toEqual({
      kind: "pull",
      path: "n.md",
      sha: B,
      localSha: A,
    });
  });

  it("new remotely: pull", () => {
    expect(one(none, none, m({ "n.md": A }))).toEqual({
      kind: "pull",
      path: "n.md",
      sha: A,
      localSha: null,
    });
  });

  it("same locally / deleted remotely: delete here", () => {
    expect(one(m({ "n.md": A }), m({ "n.md": A }), none)).toEqual({
      kind: "pullDelete",
      path: "n.md",
      localSha: A,
    });
  });

  it("both changed to the same content: only the base catches up", () => {
    expect(one(m({ "n.md": A }), m({ "n.md": B }), m({ "n.md": B }))).toEqual({
      kind: "settle",
      path: "n.md",
      sha: B,
    });
  });

  it("both created the same content: only the base catches up", () => {
    expect(one(none, m({ "n.md": A }), m({ "n.md": A }))).toEqual({ kind: "settle", path: "n.md", sha: A });
  });

  it("both deleted: the base forgets the path", () => {
    expect(one(m({ "n.md": A }), none, none)).toEqual({ kind: "settle", path: "n.md", sha: null });
  });

  it("both changed differently: merge", () => {
    expect(one(m({ "n.md": A }), m({ "n.md": B }), m({ "n.md": C }))).toEqual({
      kind: "merge",
      path: "n.md",
      base: A,
      local: B,
      remote: C,
    });
  });

  it("both created different content: merge with no base", () => {
    expect(one(none, m({ "n.md": A }), m({ "n.md": B }))).toEqual({
      kind: "merge",
      path: "n.md",
      base: null,
      local: A,
      remote: B,
    });
  });

  it("deleted locally / edited remotely: the edit wins, the file comes back", () => {
    expect(one(m({ "n.md": A }), none, m({ "n.md": B }))).toEqual({
      kind: "pull",
      path: "n.md",
      sha: B,
      localSha: null,
    });
  });

  it("edited locally / deleted remotely: the edit wins, the file goes back up", () => {
    expect(one(m({ "n.md": A }), m({ "n.md": B }), none)).toEqual({ kind: "push", path: "n.md", sha: B });
  });

  it("handles many paths at once, in path order", () => {
    const actions = plan(
      m({ "a.md": A, "b.md": A, "c.md": A }),
      m({ "a.md": B, "b.md": A, "d.md": C }),
      m({ "a.md": A, "b.md": B, "c.md": A }),
    );
    expect(actions.map((a) => `${a.kind} ${a.path}`)).toEqual([
      "push a.md",
      "pull b.md",
      "pushDelete c.md",
      "push d.md",
    ]);
  });

  it("is not fooled by file names that are also object properties", () => {
    // Built as a Map: in an object literal `__proto__` would set the prototype
    const local: Manifest = new Map([
      ["constructor", A],
      ["__proto__", B],
      ["toString", C],
    ]);
    const actions = plan(none, local, none);
    expect(actions.map((a) => a.path).sort()).toEqual(["__proto__", "constructor", "toString"]);
  });
});

describe("which paths take part", () => {
  it("ignores dot-files, dot-folders, node_modules and target, like the file tree", () => {
    for (const path of [
      ".gitattributes",
      ".obsidian/app.json",
      "inbox/.DS_Store",
      ".doc-md/state.json",
      "node_modules/x/readme.md",
      "project/target/debug/note.md",
    ]) {
      expect(isIgnoredPath(path), path).toBe(true);
    }
    for (const path of ["inbox/Groceries.md", "attachments/tram.png", "targets.md", "a.b/c.md"]) {
      expect(isIgnoredPath(path), path).toBe(false);
    }
  });

  it("knows notes from other files", () => {
    expect(isNotePath("inbox/Groceries.md")).toBe(true);
    expect(isNotePath("old.markdown")).toBe(true);
    expect(isNotePath("attachments/tram.png")).toBe(false);
    expect(isNotePath("notes.md.bak")).toBe(false);
  });

  it("refuses paths that would leave the vault", () => {
    for (const path of ["", "/etc/passwd", "../outside.md", "a/../../b.md", "a//b.md", "./a.md", "a/./b.md"]) {
      expect(pathProblem(path, false), JSON.stringify(path)).not.toBeNull();
    }
  });

  it("refuses backslashes and control characters everywhere", () => {
    expect(pathProblem("a\\b.md", false)).not.toBeNull();
    expect(pathProblem("a\u0000b.md", false)).not.toBeNull();
    expect(pathProblem("tab\there.md", false)).not.toBeNull();
  });

  it("accepts ordinary names, unicode included", () => {
    for (const path of ["inbox/Trip to Lisbon.md", "Pastéis de Belém.md", "a/b/c/d.md", "What? Why.md"]) {
      expect(pathProblem(path, false), path).toBeNull();
    }
  });

  it("leaves out files nested deeper than the vault scan goes", () => {
    // The scan reads 20 folders deep. A file below that would be written by a
    // pull and then never seen again, which reads as "deleted here".
    const folders = (n: number) => Array.from({ length: n }, (_, i) => `f${i}`).join("/");
    expect(pathProblem(`${folders(20)}/note.md`, false)).toBeNull();
    expect(pathProblem(`${folders(21)}/note.md`, false)).toMatch(/deep/);
  });

  it("applies Windows' extra rules only on Windows", () => {
    for (const path of ["What?.md", "a:b.md", "inbox/con.md", "NUL", "ends with dot.", "inbox /a.md", "star*.md"]) {
      expect(pathProblem(path, true), path).not.toBeNull();
      expect(pathProblem(path, false), path).toBeNull();
    }
    expect(pathProblem("inbox/Groceries.md", true)).toBeNull();
    expect(pathProblem("console.md", true)).toBeNull();
  });

  it("finds names that differ only by case, keeping the one this device has", () => {
    const paths = ["inbox/Note.md", "inbox/note.md", "other.md"];
    expect(caseClashes(paths, (p) => p === "inbox/note.md")).toEqual(["inbox/Note.md"]);
    // None here yet: keep the first, leave out the rest
    expect(caseClashes(paths, () => false)).toEqual(["inbox/note.md"]);
    expect(caseClashes(["a.md", "b.md"], () => true)).toEqual([]);
  });

  it("a folder spelled two ways keeps the spelling this device has", () => {
    // `Inbox/b.md` cannot be written beside `inbox/`: it would land inside it
    const paths = ["inbox/a.md", "Inbox/b.md", "Inbox/deep/c.md", "other/d.md"];
    expect(caseClashes(paths, (p) => p === "inbox/a.md").sort()).toEqual(["Inbox/b.md", "Inbox/deep/c.md"]);
    // Nothing here yet: the first spelling is kept
    expect(caseClashes(paths, () => false)).toEqual(["inbox/a.md"]);
    // A folder deeper down
    expect(caseClashes(["a/Notes/x.md", "a/notes/y.md"], (p) => p.endsWith("y.md"))).toEqual(["a/Notes/x.md"]);
    // The same spelling everywhere is no clash
    expect(caseClashes(["inbox/a.md", "inbox/b.md", "Inbox.md"], () => true)).toEqual([]);
  });

  it("treats composed and decomposed accents as the same name", () => {
    const composed = "café.md";
    const decomposed = "café.md";
    expect(caseClashes([composed, decomposed], (p) => p === composed)).toEqual([decomposed]);
  });
});

describe("one spelling for every name (#184, #230)", () => {
  const PC = true;
  const PHONE = false;
  const spelled = (base: string[], local: string[], remote: string[], caseInsensitive: boolean) =>
    oneSpelling(base, local, remote, caseInsensitive);

  it("a name that one side has changed since the last sync gets the new spelling, on every device", () => {
    for (const device of [PC, PHONE]) {
      expect(spelled(["a.md"], ["A.md"], ["a.md"], device)("a.md"), "renamed here").toBe("A.md");
      expect(spelled(["a.md"], ["a.md"], ["A.md"], device)("a.md"), "renamed elsewhere").toBe("A.md");
      expect(spelled(["notes.md"], ["Notes.md"], ["NOTES.md"], device)("Notes.md"), "both: the repository's").toBe("NOTES.md");
      expect(spelled(["a.md"], ["a.md"], ["a.md"], device)("a.md"), "neither").toBe("a.md");
    }
  });

  it("goes name by name, so a path nobody has yet gets the folder as it is called now", () => {
    const spell = spelled(["in/deep/a.md"], ["In/deep/a.md"], ["in/deep/a.md", "in/new.md"], PC);
    expect(spell("in/new.md")).toBe("In/new.md");
    expect(spell("in/deep/a.md")).toBe("In/deep/a.md");
    expect(spell("other/in/a.md")).toBe("other/in/a.md");
  });

  it("two notes are two notes: never synced before, or side by side", () => {
    for (const device of [PC, PHONE]) {
      expect(spelled([], ["A.md"], ["a.md"], device)("A.md"), "both new").toBe("A.md");
      expect(spelled(["a.md"], ["a.md"], ["a.md", "A.md"], device)("a.md"), "two in the repository").toBe("a.md");
    }
    expect(spelled(["a.md"], ["a.md", "A.md"], ["a.md"], PHONE)("A.md"), "two on the phone").toBe("A.md");
    // Deleted on one side each: neither has become the other
    expect(spelled(["a.md", "A.md"], ["a.md"], ["A.md"], PHONE)("a.md")).toBe("a.md");
  });

  it("the record follows, without a second spelling that this disk never held", () => {
    const upper = (path: string) => path.replace("a.md", "A.md");
    expect(respellBase({ "a.md": "1", "b.md": "2" }, upper, ["a.md", "b.md"], PC)).toEqual({ "A.md": "1", "b.md": "2" });
    expect(respellBase({ "a.md": "1" }, upper, [], PHONE)).toEqual({ "A.md": "1" });
    // Deleted here since: it has to stay in the record, or it would come back
    expect(respellBase({ "b.md": "2" }, upper, [], PC)).toEqual({ "b.md": "2" });
    const same = (path: string) => path;
    expect(respellBase({ "x.md": "1", "X.md": "2" }, same, ["X.md"], PC)).toEqual({ "X.md": "2" });
  });
});

describe("conflict copies", () => {
  const when = new Date(2026, 11, 11, 22, 56);

  it("names the copy after the device the other version came from", () => {
    expect(conflictCopyPath("inbox/Groceries.md", "Mac", when, [])).toBe(
      "inbox/Groceries (conflict from Mac 2026-12-11 2256).md",
    );
    expect(conflictCopyPath("Welcome.md", "iPhone", when, [])).toBe(
      "Welcome (conflict from iPhone 2026-12-11 2256).md",
    );
  });

  it("keeps the extension of other files, and works without one", () => {
    expect(conflictCopyPath("attachments/tram.png", "Mac", when, [])).toBe(
      "attachments/tram (conflict from Mac 2026-12-11 2256).png",
    );
    expect(conflictCopyPath("LICENSE", "Mac", when, [])).toBe(
      "LICENSE (conflict from Mac 2026-12-11 2256)",
    );
  });

  it("says 'another device' when the device is unknown", () => {
    expect(conflictCopyPath("n.md", null, when, [])).toBe(
      "n (conflict from another device 2026-12-11 2256).md",
    );
    expect(conflictCopyPath("n.md", "  ", when, [])).toBe(
      "n (conflict from another device 2026-12-11 2256).md",
    );
  });

  it("makes a device name safe for a file name", () => {
    expect(conflictCopyPath("n.md", 'Sid\'s "Mac" (work) / 2', when, [])).toBe(
      "n (conflict from Sid's Mac work 2 2026-12-11 2256).md",
    );
  });

  it("fits into the length a name can have, also for a note whose own name just does (#203)", () => {
    const bytes = (path: string) => new TextEncoder().encode(path.slice(path.lastIndexOf("/") + 1)).length;
    for (const letter of ["n", "é", "日", "🍎"]) {
      const path = `inbox/${letter.repeat(Math.floor(252 / bytes(letter)))}.md`;
      const copy = conflictCopyPath(path, "a".repeat(60), when, []);
      expect(bytes(copy)).toBeLessThanOrEqual(255);
      expect(copy).toMatch(/ \(conflict from a{40} 2026-12-11 2256\)\.md$/);
      expect(copy).not.toContain("\ufffd");
      // Its number has room as well, and it is still known whose copy it is
      const second = conflictCopyPath(path, "a".repeat(60), when, [copy]);
      expect(bytes(second)).toBeLessThanOrEqual(255);
      for (const name of [copy, second]) {
        expect(isCopyOf(name, path)).toBe(true);
        expect(isCopyOf(name, path.replace("inbox", "other"))).toBe(false);
        expect(isCopyOf(name, `inbox/x${letter.repeat(60)}.md`)).toBe(false);
      }
    }
    expect(isCopyOf("n (conflict from Mac 2026-12-11 2256).md", "n.md")).toBe(true);
    // Only a name that had to be cut may be the start of another one
    expect(isCopyOf("n (conflict from Mac 2026-12-11 2256).md", "notes.md")).toBe(false);
  });

  it("numbers the copy when the name is taken, ignoring case", () => {
    const taken = ["inbox/groceries (conflict from mac 2026-12-11 2256).md", "other/x.md"];
    expect(conflictCopyPath("inbox/Groceries.md", "Mac", when, taken)).toBe(
      "inbox/Groceries (conflict from Mac 2026-12-11 2256) 2.md",
    );
  });

  it("finds the note a copy belongs to", () => {
    expect(conflictSource("inbox/Groceries (conflict from Mac 2026-12-11 2256).md")).toBe(
      "inbox/Groceries.md",
    );
    expect(conflictSource("Groceries (conflict from another device 2026-12-11 2256) 2.md")).toBe(
      "Groceries.md",
    );
    expect(conflictSource("attachments/tram (conflict from Mac 2026-12-11 2256).png")).toBe(
      "attachments/tram.png",
    );
    expect(conflictSource("LICENSE (conflict from Mac 2026-12-11 2256)")).toBe("LICENSE");
  });

  it("does not mistake ordinary notes for copies", () => {
    for (const path of ["inbox/Groceries.md", "Notes on conflict.md", "A (conflict).md", "x (conflict from).md"]) {
      expect(isConflictCopy(path), path).toBe(false);
    }
    expect(isConflictCopy(conflictCopyPath("a/b.md", "Mac", when, []))).toBe(true);
  });
});
