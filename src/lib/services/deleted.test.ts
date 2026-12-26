// Recently deleted: the words on the screen, and the one number the page and
// the backend have to agree on (#174).
import { describe, it, expect } from "vitest";
import { KEPT_DAYS, deleteQuestion, deletedNoticeText, deletedWhen, describeDeleted, failedText } from "./deleted";
import type { DeletedNote } from "../types";

const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const note = (over: Partial<DeletedNote> = {}): DeletedNote => ({
  id: "1798100000000-000001",
  path: "inbox/Old list.md",
  deletedAt: at(2026, 12, 24),
  modified: at(2026, 1, 2),
  text: "Milk\nEggs\n",
  ...over,
});

it("the page promises as many days as the backend keeps", () => {
  const files = import.meta.glob("../../../src-tauri/src/deleted.rs", { query: "?raw", import: "default", eager: true });
  const [rust] = Object.values(files) as string[];
  expect(rust).toContain(`const KEPT_DAYS: u64 = ${KEPT_DAYS};`);
});

describe("when it was deleted", () => {
  const now = new Date(2026, 11, 24, 0, 30);
  it("counts calendar days, not stretches of 24 hours", () => {
    expect(deletedWhen(at(2026, 12, 24, 0, 5), now)).toBe("Deleted today");
    expect(deletedWhen(at(2026, 12, 23, 23, 59), now)).toBe("Deleted yesterday");
    expect(deletedWhen(at(2026, 12, 21), now)).toBe("Deleted 3 days ago");
  });
  it("a clock that was set back reads as today", () => {
    expect(deletedWhen(at(2026, 12, 26), now)).toBe("Deleted today");
  });
});

describe("a row in the list", () => {
  it("has the title, the first line and the folder", () => {
    expect(describeDeleted(note())).toEqual({ title: "Old list", line: "Milk", folder: "inbox" });
  });
  it("a note without a title is named by its first line", () => {
    const row = describeDeleted(note({ path: "inbox/2026-12-08 0915.md", text: "Call the dentist\nAsk about it\n" }));
    expect(row).toEqual({ title: "Call the dentist", line: "Ask about it", folder: "inbox" });
  });
  it("frontmatter is not shown, and a note in no folder names none", () => {
    const row = describeDeleted(note({ path: "Ideas.md", text: "---\npinned: true\n---\n\nFirst\n" }));
    expect(row).toEqual({ title: "Ideas", line: "First", folder: "" });
  });
  it("a picture and an empty note have a name too", () => {
    expect(describeDeleted(note({ path: "2026-12-08 0915.md", text: "![](attachments/a.jpg)\n" })).title).toBe("Photo");
    expect(describeDeleted(note({ path: "2026-12-08 0915.md", text: "" })).title).toBe("Empty note");
  });
});

describe("the sentences", () => {
  it("the question names one note, counts several, and says how long they are kept", () => {
    expect(deleteQuestion(["Ideas"])).toBe('Delete "Ideas"? It stays in Recently deleted for 30 days.');
    expect(deleteQuestion(["a", "b", "c"])).toBe("Delete 3 notes? They stay in Recently deleted for 30 days.");
  });
  it("a long first line is cut in the question", () => {
    const question = deleteQuestion(["word ".repeat(30).trim()]);
    expect(question.length).toBeLessThan(115);
    expect(question).toContain('…"?');
  });
  it("the notice counts", () => {
    expect(deletedNoticeText(0)).toBe("");
    expect(deletedNoticeText(1)).toBe("Note deleted");
    expect(deletedNoticeText(12)).toBe("12 notes deleted");
  });
  it("a failure says where the notes are now", () => {
    expect(failedText("delete", 1)).toBe("1 note could not be deleted. It is still where it was.");
    expect(failedText("delete", 2)).toBe("2 notes could not be deleted. They are still where they were.");
    expect(failedText("change", 2)).toBe("2 notes could not be changed.");
    expect(failedText("putBack", 1)).toBe("1 note could not be put back. It is still in Recently deleted.");
    expect(failedText("remove", 2)).toBe("2 notes could not be deleted for good. They are still in Recently deleted.");
  });
});
