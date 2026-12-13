import { describe, it, expect } from "vitest";
import {
  splitFrontmatter,
  getField,
  setField,
  isPinned,
  isArchived,
  setFlag,
  getTags,
  setTags,
  cleanLabel,
  composeNote,
} from "./frontmatter";
import { parseNote } from "./parser";

const lossless = (content: string) => {
  const { block, body } = splitFrontmatter(content);
  expect(block + body).toBe(content);
  return { block, body };
};

describe("splitFrontmatter", () => {
  it("separates the block (with its blank lines) from the body", () => {
    const { block, body } = lossless("---\npinned: true\n---\n\nMilk\nEggs\n");
    expect(block).toBe("---\npinned: true\n---\n\n");
    expect(body).toBe("Milk\nEggs\n");
  });

  it("returns the whole note as body when there is no block", () => {
    expect(lossless("# Title\n\ntext")).toEqual({ block: "", body: "# Title\n\ntext" });
    expect(lossless("")).toEqual({ block: "", body: "" });
  });

  it("does not mistake a leading horizontal rule for frontmatter", () => {
    const content = "---\nJust some prose here\n---\nmore";
    expect(lossless(content).block).toBe("");
  });

  it("needs a closing fence", () => {
    expect(lossless("---\npinned: true\nno end").block).toBe("");
    expect(lossless("---").block).toBe("");
  });

  it("handles a block at the very end of the file", () => {
    expect(lossless("---\npinned: true\n---")).toEqual({
      block: "---\npinned: true\n---",
      body: "",
    });
  });

  it("keeps CRLF and a BOM byte-for-byte", () => {
    const content = "﻿---\r\ntags: [a]\r\n---\r\n\r\nBody\r\n";
    const { block, body } = lossless(content);
    expect(block).toBe("﻿---\r\ntags: [a]\r\n---\r\n\r\n");
    expect(body).toBe("Body\r\n");
  });

  it("accepts comments, blank lines and block lists inside the block", () => {
    const content = "---\n# meta\n\ntags:\n  - a\n  - b\nkanban: true\n---\nBody";
    expect(lossless(content).body).toBe("Body");
  });

  it("leaves a body that starts with indented text alone", () => {
    expect(lossless("---\na: b\n---\n\n    code\n").body).toBe("    code\n");
  });
});

describe("composeNote", () => {
  it("is the inverse of splitFrontmatter for an untouched note", () => {
    for (const note of ["Body", "---\npinned: true\n---\n\nBody\n", "---\na: b\n---\nBody", ""]) {
      const { block, body } = splitFrontmatter(note);
      expect(composeNote(block, body)).toBe(note);
    }
  });

  it("separates a block that ended the file from newly typed text", () => {
    const { block } = splitFrontmatter("---\npinned: true\n---");
    expect(composeNote(block, "first words")).toBe("---\npinned: true\n---\n\nfirst words");
    expect(composeNote(block, "")).toBe("---\npinned: true\n---");
  });

  it("brings a CRLF block in line with the editor's LF body", () => {
    const { block } = splitFrontmatter("---\r\npinned: true\r\n---\r\n\r\nold\r\n");
    expect(composeNote(block, "new\ntext\n")).toBe("---\npinned: true\n---\n\nnew\ntext\n");
  });

  it("a body that now starts with its own fence stays part of the body", () => {
    // Typed in the phone editor: it is text until the note is next opened
    expect(composeNote("", "---\nk: v\n---\n")).toBe("---\nk: v\n---\n");
  });
});

describe("getField / setField", () => {
  it("reads inline values", () => {
    const content = "---\nkanban: true\ntitle:  Hello world \n---\n";
    expect(getField(content, "kanban")).toBe("true");
    expect(getField(content, "title")).toBe("Hello world");
    expect(getField(content, "missing")).toBeUndefined();
    expect(getField("no block", "kanban")).toBeUndefined();
  });

  it("creates a block on a note without one", () => {
    expect(setField("Milk\n", "pinned", "true")).toBe("---\npinned: true\n---\n\nMilk\n");
    expect(setField("", "pinned", "true")).toBe("---\npinned: true\n---\n\n");
  });

  it("appends a new key and leaves the other lines untouched", () => {
    const content = "---\n# keep me\nkanban: true\n---\n\nBody";
    expect(setField(content, "pinned", "true")).toBe(
      "---\n# keep me\nkanban: true\npinned: true\n---\n\nBody",
    );
  });

  it("replaces an existing value in place", () => {
    const content = "---\na: 1\npinned: false\nz: 9\n---\nBody";
    expect(setField(content, "pinned", "true")).toBe("---\na: 1\npinned: true\nz: 9\n---\nBody");
  });

  it("removes a key, and the whole block when it was the last one", () => {
    expect(setField("---\na: 1\npinned: true\n---\n\nBody", "pinned", undefined)).toBe(
      "---\na: 1\n---\n\nBody",
    );
    expect(setField("---\npinned: true\n---\n\nBody", "pinned", undefined)).toBe("Body");
  });

  it("returns the same string when nothing changes", () => {
    const content = "---\npinned: true\n---\n\nBody";
    expect(setField(content, "pinned", "true")).toBe(content);
    expect(setField(content, "archived", undefined)).toBe(content);
    expect(setField("Body", "archived", undefined)).toBe("Body");
  });

  it("writes with the file's own line endings", () => {
    expect(setField("---\r\na: 1\r\n---\r\nBody\r\n", "pinned", "true")).toBe(
      "---\r\na: 1\r\npinned: true\r\n---\r\nBody\r\n",
    );
    expect(setField("Body\r\nmore\r\n", "pinned", "true")).toBe(
      "---\r\npinned: true\r\n---\r\n\r\nBody\r\nmore\r\n",
    );
  });

  it("never writes into something that only looks like a block", () => {
    const content = "---\nnot yaml at all\n---\nBody";
    expect(setField(content, "pinned", "true")).toBe(`---\npinned: true\n---\n\n${content}`);
  });
});

describe("pin / archive round trip", () => {
  const notes = [
    "Milk\nEggs\n",
    "# Heading\n\n- [ ] one\n- [x] two\n",
    "---\ntags: [shopping]\n---\n\nMilk\n",
    "---\nkanban: true\n---\n\n## To Do\n",
    "",
  ];

  it("pinning then unpinning restores the note exactly", () => {
    for (const note of notes) {
      const pinned = setFlag(note, "pinned", true);
      expect(isPinned(pinned)).toBe(true);
      expect(splitFrontmatter(pinned).body).toBe(splitFrontmatter(note).body);
      expect(setFlag(pinned, "pinned", false)).toBe(note);
    }
  });

  it("archiving then unarchiving restores the note exactly", () => {
    for (const note of notes) {
      const archived = setFlag(note, "archived", true);
      expect(isArchived(archived)).toBe(true);
      expect(setFlag(archived, "archived", false)).toBe(note);
    }
  });

  it("pin and archive are independent", () => {
    let note = setFlag("Body", "pinned", true);
    note = setFlag(note, "archived", true);
    expect(isPinned(note) && isArchived(note)).toBe(true);
    note = setFlag(note, "pinned", false);
    expect(isPinned(note)).toBe(false);
    expect(isArchived(note)).toBe(true);
    expect(setFlag(note, "archived", false)).toBe("Body");
  });

  it("only `true` counts as set", () => {
    expect(isPinned("---\npinned: false\n---\n")).toBe(false);
    expect(isPinned("---\npinned: True\n---\n")).toBe(true);
    expect(isPinned("---\npinned:\n---\n")).toBe(false);
    expect(isPinned("pinned: true")).toBe(false);
  });

  it("the existing parser and kanban detection still read the edited note", () => {
    const board = setFlag("---\nkanban: true\ntags: [work]\n---\n\n## To Do\n", "pinned", true);
    const parsed = parseNote(board, "/v/Board.md");
    expect(parsed.frontmatter.pinned).toBe("true");
    expect(parsed.frontmatter.kanban).toBe("true");
    expect(parsed.tags).toContain("work");
  });
});

describe("tags", () => {
  it("reads inline lists, comma strings and block lists", () => {
    expect(getTags("---\ntags: [a, 'b c', \"d\"]\n---\n")).toEqual(["a", "b c", "d"]);
    expect(getTags("---\ntags: a, b\n---\n")).toEqual(["a", "b"]);
    expect(getTags("---\ntags:\n  - a\n  - '#b'\n---\n")).toEqual(["a", "b"]);
    expect(getTags("---\npinned: true\n---\n")).toEqual([]);
    expect(getTags("#body tag only")).toEqual([]);
  });

  it("writes an inline list the parser can read back", () => {
    const note = setTags("Body with #inline", ["shopping", "To read"]);
    expect(note).toBe("---\ntags: [shopping, To read]\n---\n\nBody with #inline");
    expect(getTags(note)).toEqual(["shopping", "To read"]);
    expect(parseNote(note, "/v/a.md").tags.sort()).toEqual(["To read", "inline", "shopping"]);
  });

  it("replaces a block list as one value", () => {
    const note = "---\ntags:\n  - old\n  - older\npinned: true\n---\n\nBody";
    expect(setTags(note, ["new"])).toBe("---\ntags: [new]\npinned: true\n---\n\nBody");
  });

  it("an empty list removes the key (and an emptied block)", () => {
    expect(setTags("---\ntags: [a]\npinned: true\n---\n\nBody", [])).toBe(
      "---\npinned: true\n---\n\nBody",
    );
    expect(setTags("---\ntags: [a]\n---\n\nBody", [])).toBe("Body");
  });

  it("cleans labels so they cannot break the list", () => {
    expect(cleanLabel("  #to, [read]  ")).toBe("to read");
    expect(cleanLabel("a: b")).toBe("a b");
    expect(cleanLabel("#,")).toBe("");
    expect(getTags(setTags("x", ["a,b", "#c", "", "c"]))).toEqual(["a b", "c"]);
  });
});
