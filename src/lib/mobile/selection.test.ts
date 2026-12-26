// Which notes an action on a selection applies to (#174).
import { describe, it, expect } from "vitest";
import { buildCard } from "../services/noteCards";
import { getTags } from "../services/frontmatter";
import {
  addLabel,
  chosenCards,
  containsAllWords,
  labelChoices,
  labelToAdd,
  matchingLabels,
  removeLabel,
  selectAllStep,
  shouldArchive,
  shouldPin,
  toggled,
} from "./selection";

const card = (path: string, text = "x") => buildCard(path, text, 1);
const PINNED = "---\npinned: true\n---\n\nx";
const ARCHIVED = "---\narchived: true\n---\n\nx";
const paths = (set: ReadonlySet<string>) => [...set].sort();

describe("choosing", () => {
  it("a tap adds, a second tap takes away, and the old set is left alone", () => {
    const before = new Set(["a.md"]);
    expect(paths(toggled(before, "b.md"))).toEqual(["a.md", "b.md"]);
    expect(paths(toggled(before, "a.md"))).toEqual([]);
    expect(paths(before)).toEqual(["a.md"]);
  });

  it("only notes the view shows are ever acted on", () => {
    const visible = [card("a.md"), card("b.md")];
    // c.md was selected and then left the view (deleted on another device)
    expect(chosenCards(visible, new Set(["b.md", "c.md"])).map((c) => c.path)).toEqual(["b.md"]);
  });
});

describe("select all", () => {
  const visible = [card("a.md"), card("b.md"), card("c.md")];

  it("takes everything in the view", () => {
    const step = selectAllStep(visible, new Set(["a.md"]), null);
    expect(paths(step.next)).toEqual(["a.md", "b.md", "c.md"]);
    expect(step.label).toBe("Select all");
  });

  it("has nothing left to do when all are selected", () => {
    expect(selectAllStep(visible, new Set(["a.md", "b.md", "c.md"]), null).label).toBe("");
  });

  it("in a search, near matches wait for a second tap that says how many", () => {
    const exact = (c: { path: string }) => c.path !== "c.md";
    const first = selectAllStep(visible, new Set(), exact);
    expect(paths(first.next)).toEqual(["a.md", "b.md"]);
    expect(first.label).toBe("Select all");
    const second = selectAllStep(visible, first.next, exact);
    expect(second.label).toBe("Add 1 near match");
    expect(paths(second.next)).toEqual(["a.md", "b.md", "c.md"]);
    expect(selectAllStep(visible, second.next, exact).label).toBe("");
  });

  it("a near match picked by hand stays picked", () => {
    const step = selectAllStep(visible, new Set(["c.md"]), (c) => c.path === "a.md");
    expect(paths(step.next)).toEqual(["a.md", "c.md"]);
  });
});

describe("what counts as a match", () => {
  it("needs every word, in any case, inside words too", () => {
    expect(containsAllWords("Old Receipts, scanned", "receipt old")).toBe(true);
    expect(containsAllWords("Old Receipts, scanned", "old letters")).toBe(false);
    expect(containsAllWords("a carro", "carrot")).toBe(false);
    expect(containsAllWords("Caf\u00e9", "cafe\u0301")).toBe(true);
  });
});

describe("pin and archive", () => {
  it("switch on while one is off, and off only when all are on", () => {
    expect(shouldPin([card("a", PINNED), card("b")])).toBe(true);
    expect(shouldPin([card("a", PINNED), card("b", PINNED)])).toBe(false);
    expect(shouldArchive([card("a"), card("b", ARCHIVED)])).toBe(true);
    expect(shouldArchive([card("a", ARCHIVED)])).toBe(false);
  });
});

describe("labels on several notes", () => {
  const notes = [
    { path: "a.md", content: "---\ntags: [home, trip]\n---\n\nx" },
    { path: "b.md", content: "---\ntags: [home]\n---\n\nabout #garden" },
  ];
  const state = (tag: string, of = notes) => labelChoices(of, ["home", "trip", "garden", "work"]).find((c) => c.tag === tag);

  it("all, some or none of them", () => {
    expect(state("home")).toEqual({ tag: "home", state: "all", fixed: false });
    expect(state("trip")).toEqual({ tag: "trip", state: "some", fixed: false });
    expect(state("garden")).toEqual({ tag: "garden", state: "some", fixed: false });
    expect(state("work")).toEqual({ tag: "work", state: "none", fixed: false });
  });

  it("a label that is only in the text cannot be switched here", () => {
    expect(state("garden", [notes[1]])).toEqual({ tag: "garden", state: "all", fixed: true });
  });

  it("lists a note's own labels even if the vault's list is behind, in order, the fixed ones last", () => {
    expect(labelChoices([notes[1]], ["work"]).map((c) => c.tag)).toEqual(["home", "work", "garden"]);
  });

  it("adding leaves a note alone that has it, in its list or in its text", () => {
    expect(addLabel(notes[0].content, "home")).toBe(notes[0].content);
    expect(addLabel(notes[1].content, "garden")).toBe(notes[1].content);
    expect(getTags(addLabel(notes[1].content, "trip"))).toEqual(["home", "trip"]);
    expect(getTags(addLabel("plain text", "trip"))).toEqual(["trip"]);
  });

  it("the note's other labels stay as they are written", () => {
    const list = (tags: string) => `---\ntags: ${tags}\npinned: true\n---\n\nx`;
    expect(addLabel(list(`["mom's recipes", "a: b", c#]`), "trip")).toBe(list(`["mom's recipes", "a: b", c#, trip]`));
    expect(removeLabel(list(`["mom's recipes", c#, trip]`), "trip")).toBe(list(`["mom's recipes", c#]`));
    const block = "---\ntags:\n  - one, two\n  - c#\npinned: true\n---\n\nx";
    expect(addLabel(block, "trip")).toBe("---\ntags:\n  - one, two\n  - c#\n  - trip\npinned: true\n---\n\nx");
    expect(removeLabel(block, "c#")).toBe("---\ntags:\n  - one, two\npinned: true\n---\n\nx");
  });

  it("a list the app cannot read for certain is left alone, and says so", () => {
    const odd = [
      "tags: # my labels\n  - a\n  - b",
      "tags: [a, b] # both",
      "tags: [\n  a, # first\n  b ]",
      'tags: ["x, y", a]',
      "tags: ['it''s', a]",
      'tags: ["say \\"hi\\"", a]',
      "tags: [a, [b, c]]",
      "tags:\n  - a # first\n  - b",
      "tags:\n  - a\n\n  - b",
      "tags:\n  - a\n# more\n  - b",
      "tags:\n  home: a",
      "tags: |\n  a",
      "tags:\n  -\n    a",
    ];
    for (const tags of odd) {
      for (const eol of ["\n", "\r\n"]) {
        const note = `---\ntitle: t\n${tags}\npinned: true\n---\n\nx`.replaceAll("\n", eol);
        expect(() => addLabel(note, "trip"), tags).toThrow("cannot be changed safely");
        expect(() => removeLabel(note, "a"), tags).toThrow("cannot be changed safely");
      }
    }
  });

  it("what is only unusual still works", () => {
    const list = (tags: string) => `---\n${tags}\n---\n\nx`;
    expect(addLabel(list("tags:"), "a")).toBe(list("tags: [a]"));
    expect(addLabel(list("tags: []"), "a")).toBe(list("tags: [a]"));
    expect(addLabel(list("tags: #home, work"), "a")).toBe(list("tags: [home, work, a]"));
    expect(addLabel(list("tags: [\n  a,\n  b\n  ]"), "c")).toBe(list("tags: [a, b, c]"));
    expect(addLabel(list("tags:\n  # mine\n  - a"), "b")).toBe(list("tags:\n  # mine\n  - a\n  - b"));
    expect(addLabel(list("tags:\n  # none yet"), "b")).toBe(list("tags:\n  # none yet\n  - b"));
    expect(removeLabel(list("tags:\n  # mine\n  - a\n  - b"), "a")).toBe(list("tags:\n  # mine\n  - b"));
  });

  it("giving a label twice adds it once, however it has to be written", () => {
    for (const tag of ["x, y", 'say "hi"', "c#", "#h", "a: b", "'q'"]) {
      for (const note of ["text", "---\ntags: [a]\n---\n\nx", "---\ntags:\n  - a\n---\n\nx"]) {
        const once = addLabel(note, tag);
        expect(once, tag).not.toBe(note);
        expect(addLabel(once, tag), tag).toBe(once);
      }
    }
  });

  it("a label with special characters can be given to other notes", () => {
    for (const tag of ["mom's recipes", "a: b", "c#", "x [y]"]) {
      expect(getTags(addLabel("text", tag)), tag).toEqual([tag]);
      expect(getTags(addLabel("---\ntags: [home]\n---\n\nx", tag)), tag).toEqual(["home", tag]);
    }
  });

  it("removing takes one label and leaves the text as it is", () => {
    expect(removeLabel(notes[0].content, "home")).toBe("---\ntags: [trip]\n---\n\nx");
    expect(removeLabel(notes[1].content, "garden")).toBe(notes[1].content);
  });
});

describe("finding a label by typing (#273)", () => {
  const labels = labelChoices([], ["Archive box", "boxes", "book list", "Books", "c#", "mom's recipes", "Café", "notebook", "work/books"]);
  const found = (typed: string) => matchingLabels(labels, typed).map((label) => label.tag);

  it("shows the labels with the text in them, those that start with it first", () => {
    expect(found("book")).toEqual(["book list", "Books", "notebook", "work/books"]);
    expect(found("box")).toEqual(["boxes", "Archive box"]);
    expect(found("zebra")).toEqual([]);
  });

  it("shows all of them, in their order, while nothing is typed", () => {
    const all = labels.map((label) => label.tag);
    for (const nothing of ["", "   ", "#"]) expect(found(nothing), `"${nothing}"`).toEqual(all);
  });

  it("does not mind capitals, spaces around it, a # in front, or how an accent is written", () => {
    for (const typed of ["BOOKS", " books ", "#books"]) expect(found(typed), typed).toEqual(["Books", "work/books"]);
    expect(found("cafe\u0301")).toEqual(["Café"]);
  });

  it("finds what no new label could be called", () => {
    expect(found("mom's")).toEqual(["mom's recipes"]);
    expect(found("c#")).toEqual(["c#"]);
  });

  it("adds the label that is there already, however it was typed", () => {
    expect(labelToAdd(labels, "books")).toBe("Books");
    expect(labelToAdd(labels, "#CAFE\u0301 ")).toBe("Café");
    expect(labelToAdd(labels, "Mom's Recipes")).toBe("mom's recipes");
    // Two that differ only in capitals: the one that was typed
    const both = labelChoices([], ["Work", "work"]);
    expect(labelToAdd(both, "Work")).toBe("Work");
    expect(labelToAdd(both, "work")).toBe("work");
  });

  it("makes a new one of anything else, also of a part of one that is there", () => {
    expect(labelToAdd(labels, "book")).toBe("book");
    expect(labelToAdd(labels, " to, read ")).toBe("to read");
    expect(labelToAdd(labels, " , ")).toBe("");
  });
});
