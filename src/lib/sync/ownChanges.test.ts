import { describe, expect, it } from "vitest";
import { whereNow, type OwnChange } from "./ownChanges";

const TEXT = "a".repeat(40);
const OTHER = "b".repeat(40);
const deleted = (...names: string[]): OwnChange => ({ kind: "deleted", files: names.map((name) => [name, TEXT, null]) });
const moved = (...moves: [string, string][]): OwnChange => ({ kind: "moved", files: moves.map(([name, to]) => [name, TEXT, to]) });
/** Answers for a file that had `TEXT` at the last sync. */
const now = (...steps: OwnChange[]) => (path: string) => whereNow(steps)(path, TEXT);

describe("where a file went in doc-md itself (#188)", () => {
  it("nowhere, if nothing was done to it", () => {
    const at = now(deleted("other.md"), moved(["work/plan.md", "jobs/plan.md"]));
    expect(at("Note.md")).toBe("note.md");
    expect(at("Work/Note.md")).toBe("work/note.md");
  });

  it("deleted: the files that were, and no other in the same folder", () => {
    const at = now(deleted("plan.md", "work/deep/note.md"));
    expect(at("Plan.md")).toBeNull();
    expect(at("Work/deep/Note.md")).toBeNull();
    expect(at("Work/Gone before.md")).toBe("work/gone before.md");
  });

  it("moved or renamed, more than once", () => {
    const at = now(moved(["work/note.md", "old/work/note.md"]), moved(["old/work/note.md", "archive/work/note.md"]));
    expect(at("Work/Note.md")).toBe("archive/work/note.md");
  });

  it("moved into a folder that was deleted then", () => {
    const at = now(moved(["plan.md", "bin/plan.md"]), deleted("bin/plan.md", "bin/other.md"));
    expect(at("Plan.md")).toBeNull();
  });

  it("another file that had the name by then is not the one of the last sync", () => {
    const steps = [deleted("plan.md"), moved(["idea.md", "old/idea.md"])];
    expect(whereNow(steps)("Plan.md", OTHER)).toBe("plan.md");
    expect(whereNow(steps)("Idea.md", OTHER)).toBe("idea.md");
  });

  it("nor is one that got the name after it had gone, or had been moved", () => {
    const at = now(moved(["new/note.md", "work/note.md"], ["work/note.md", "old/note.md"]), deleted("work/note.md"));
    expect(at("Work/Note.md")).toBe("old/note.md");
    expect(at("New/Note.md")).toBeNull();
  });
});

describe("rules that no test guarded before the third check (#188)", () => {
  it("another file had the name for a while, and was deleted: the one of the last sync was deleted after it", () => {
    const steps: OwnChange[] = [{ kind: "deleted", files: [["plan.md", OTHER, null]] }, deleted("plan.md")];
    expect(whereNow(steps)("Plan.md", TEXT)).toBeNull();
  });
});
