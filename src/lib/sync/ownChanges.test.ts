import { describe, expect, it } from "vitest";
import { whereNow, type OwnChange } from "./ownChanges";

const deleted = (...paths: string[]): OwnChange => ({ kind: "deleted", paths });
const putBack = (...paths: string[]): OwnChange => ({ kind: "putBack", paths });
const moved = (...paths: [string, string][]): OwnChange => ({ kind: "moved", paths });

describe("where a file went in doc-md itself (#188)", () => {
  it("nowhere, if nothing was done to it", () => {
    const now = whereNow([deleted("other.md"), moved(["work", "jobs"])]);
    expect(now("Note.md")).toBe("note.md");
    expect(now("Workshop/Plan.md")).toBe("workshop/plan.md");
  });

  it("deleted: the files that were, and no other in the same folder", () => {
    const now = whereNow([deleted("plan.md", "work/deep/note.md")]);
    expect(now("Plan.md")).toBeNull();
    expect(now("Work/deep/Note.md")).toBeNull();
    expect(now("Work/Gone before.md")).toBe("work/gone before.md");
  });

  it("moved or renamed, by itself or with its folder, and more than once", () => {
    const now = whereNow([moved(["work", "old/work"]), moved(["old", "archive"]), moved(["plan.md", "idea.md"])]);
    expect(now("Work/Note.md")).toBe("archive/work/note.md");
    expect(now("Plan.md")).toBe("idea.md");
  });

  it("moved into a folder that was deleted then", () => {
    const now = whereNow([
      moved(["plan.md", "bin/plan.md"], ["work", "bin/work"]),
      deleted("bin/plan.md", "bin/work/note.md"),
    ]);
    expect(now("Plan.md")).toBeNull();
    expect(now("Work/Note.md")).toBeNull();
  });

  it("a note that left its folder before that was moved", () => {
    const now = whereNow([moved(["work/plan.md", "plan.md"], ["work", "old"])]);
    expect(now("Work/Plan.md")).toBe("plan.md");
    expect(now("Work/Note.md")).toBe("old/note.md");
  });

  it("deleted, put back, and deleted again", () => {
    const steps = [deleted("plan.md"), putBack("plan.md")];
    expect(whereNow(steps)("Plan.md")).toBe("plan.md");
    expect(whereNow([...steps, deleted("plan.md")])("Plan.md")).toBeNull();
    expect(whereNow([...steps, moved(["plan.md", "idea.md"])])("Plan.md")).toBe("idea.md");
  });

  it("a folder is put back file by file", () => {
    const now = whereNow([deleted("work/note.md", "work/plan.md"), putBack("work/note.md")]);
    expect(now("Work/Note.md")).toBe("work/note.md");
    expect(now("Work/Plan.md")).toBeNull();
  });

  it("a folder that got the name of a deleted one is not deleted", () => {
    const now = whereNow([deleted("work/note.md"), moved(["new work", "work"])]);
    expect(now("New work/Note.md")).toBe("work/note.md");
    expect(now("Work/Note.md")).toBeNull();
  });
});
