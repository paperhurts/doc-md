// Recently deleted: the words on the screen, and the one number the page and
// the backend have to agree on (#174).
import { describe, it, expect } from "vitest";
import {
  KEPT_DAYS,
  deleteEntriesQuestion,
  deleteQuestion,
  deletedNoticeText,
  deletedWhen,
  describeDeleted,
  describeItem,
  failedText,
  forGoodInsteadQuestion,
  kindOf,
  notDoneText,
  nounFor,
  removeQuestion,
} from "./deleted";
import type { DeletedNote, VaultEntry } from "../types";

const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const note = (over: Partial<DeletedNote> = {}): DeletedNote => ({
  id: "1798100000000-000001",
  kind: "note",
  files: 1,
  hidden: false,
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

describe("a row in the computer's list", () => {
  it("goes by the file's name, with what tells it from others", () => {
    expect(describeItem(note({ path: "inbox/2026-12-08 0915.md", text: "Call the dentist\n" }))).toEqual({
      title: "2026-12-08 0915.md",
      line: "Call the dentist",
      folder: "inbox",
    });
    expect(describeItem(note({ path: "a/b/Scan.pdf", kind: "file", text: "" }))).toEqual({
      title: "Scan.pdf",
      line: "",
      folder: "a/b",
    });
    expect(describeItem(note({ path: "Work", kind: "folder", text: "", files: 14 })).line).toBe("14 files");
    expect(describeItem(note({ path: "Work", kind: "folder", text: "", files: 0 })).line).toBe("Empty folder");
    // Somebody may delete it for good because it says so
    expect(describeItem(note({ path: "Work", kind: "folder", files: 0, hidden: true })).line).toBe("Only hidden files");
    expect(describeItem(note({ path: "Work", kind: "folder", files: 3, hidden: true })).line).toBe("3 files, and hidden ones");
  });
});

describe("the sentences on the computer", () => {
  const file = (name: string): VaultEntry => ({ name, path: `/v/${name}`, is_dir: false });
  const folder = (name: string, ...children: VaultEntry[]): VaultEntry => ({ name, path: `/v/${name}`, is_dir: true, children });
  const work = folder("Work", file("a.md"), folder("Old", file("b.md")), folder("Empty"));

  it("the question says what goes, and how much", () => {
    const start = (...entries: VaultEntry[]) => deleteEntriesQuestion(entries).split("?")[0];
    expect(start(file("Plan.md"))).toBe('Delete "Plan.md"');
    expect(start(file("a.md"), file("b.md"))).toBe("Delete 2 notes");
    expect(start(file("a.pdf"), file("b.png"))).toBe("Delete 2 files");
    expect(start(file("a.md"), file("b.png"))).toBe("Delete 2 items");
    expect(start(work)).toBe('Delete the folder "Work" and the 2 files in it');
    expect(start(folder("One", file("a.md")))).toBe('Delete the folder "One" and the 1 file in it');
    expect(start(folder("Empty"))).toBe('Delete the folder "Empty"');
    expect(start(work, file("c.md"), file("d.md"))).toBe("Delete 3 items, 4 files in all");
    expect(start(folder("A"), folder("B"))).toBe("Delete 2 folders");
    expect(deleteEntriesQuestion([work])).toContain("? It stays in Recently deleted for 30 days.");
    expect(deleteEntriesQuestion([work, file("c.md")])).toContain("? They stay in Recently deleted for 30 days.");
  });

  it("what cannot be kept is named, with the reason, and that there is no way back", () => {
    expect(forGoodInsteadQuestion([work], ["it is too big"])).toBe(
      'The folder "Work" could not be moved to Recently deleted: it is too big. Delete it, with everything in it, for good instead? This cannot be undone.',
    );
    expect(forGoodInsteadQuestion([file("a.md"), file("b.md")], ["one", "two"])).toBe(
      "2 notes could not be moved to Recently deleted: one; two. Delete them for good instead? This cannot be undone.",
    );
  });

  it("of a link it says that what it leads to stays, and does not count that", () => {
    const door: VaultEntry = { ...folder("door", file("a.md"), file("b.md")), is_link: true };
    expect(deleteEntriesQuestion([door])).toBe(
      'Delete the link "door"? What it leads to is not touched. The link stays in Recently deleted for 30 days.',
    );
    expect(deleteEntriesQuestion([door, folder("Work", file("c.md"), door)]).split("?")[0]).toBe("Delete 2 items, 3 files in all");
    expect(kindOf({ ...file("a.md"), is_link: true })).toBe("file");
  });

  it("what was not moved is named, but no endless list", () => {
    const failed = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `/v/${i}.md`, why: "taken" }));
    expect(notDoneText("moved", failed(1))).toBe("Not moved, and still where it was: 0.md: taken.");
    expect(notDoneText("moved", failed(7))).toContain("4.md: taken; and 2 more.");
    // Closing a program is enough: nothing has to be deleted for good
    expect(notDoneText("deleted", failed(1))).toBe(
      "Not deleted, and still where it was: 0.md: taken. If another program uses it, close it there; if it is locked, unlock it. Then try again.",
    );
  });

  it("several are called what they all are", () => {
    expect([nounFor(["note", "note"]), nounFor(["folder"]), nounFor(["note", "folder"]), nounFor([])]).toEqual([
      "note",
      "folder",
      "item",
      "item",
    ]);
    expect(deletedNoticeText(1, "folder")).toBe("Folder deleted");
    expect(deletedNoticeText(5, "item")).toBe("5 items deleted");
    expect(removeQuestion(2, "file")).toBe("Delete 2 files for good? This cannot be undone.");
    expect(failedText("putBack", 2, "folder")).toContain("2 folders could not be put back");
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
