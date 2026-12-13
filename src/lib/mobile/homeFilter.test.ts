import { describe, it, expect } from "vitest";
import { filterCards, countLabels, isInFolder, filterTitle, ALL_NOTES } from "./homeFilter";
import { buildCard, compareCards } from "../services/noteCards";

const V = "/v";
const note = (rel: string, content: string, modified: number) =>
  buildCard(`${V}/${rel}`, content, modified);

const cards = [
  note("inbox/Groceries.md", "---\npinned: true\ntags: [shopping]\n---\n- [ ] Milk", 90),
  note("inbox/Trip.md", "---\ntags: [travel]\n---\nLisbon", 80),
  note("Welcome.md", "Hello #travel", 70),
  note("inbox/Old receipts.md", "---\narchived: true\ntags: [shopping]\n---\nfiled", 60),
  note("_templates/Meeting.md", "## Agenda", 50),
].sort(compareCards);

const names = (list: typeof cards) => list.map((c) => c.title);
const templateDir = `${V}/_templates`;

describe("filterCards", () => {
  it("the main view hides archived notes and templates", () => {
    expect(names(filterCards(cards, ALL_NOTES, { templateDir }))).toEqual([
      "Groceries",
      "Trip",
      "Welcome",
    ]);
  });

  it("the archive shows only archived notes", () => {
    expect(names(filterCards(cards, { kind: "archive" }, { templateDir }))).toEqual([
      "Old receipts",
    ]);
  });

  it("a label shows its notes, minus archived ones", () => {
    expect(names(filterCards(cards, { kind: "label", tag: "shopping" }))).toEqual(["Groceries"]);
    expect(names(filterCards(cards, { kind: "label", tag: "travel" }))).toEqual(["Trip", "Welcome"]);
  });

  it("a folder shows the notes inside it, templates folder included", () => {
    expect(
      names(filterCards(cards, { kind: "folder", path: `${V}/inbox`, name: "inbox" }, { templateDir })),
    ).toEqual(["Groceries", "Trip"]);
    expect(
      names(
        filterCards(cards, { kind: "folder", path: templateDir, name: "_templates" }, { templateDir }),
      ),
    ).toEqual(["Meeting"]);
  });

  it("search keeps the search engine's order and, from the main view, reaches the archive", () => {
    const searchHits = [`${V}/inbox/Old receipts.md`, `${V}/Welcome.md`, `${V}/not-a-card.md`];
    expect(names(filterCards(cards, ALL_NOTES, { templateDir, searchHits }))).toEqual([
      "Old receipts",
      "Welcome",
    ]);
  });

  it("search inside a label or folder stays inside it", () => {
    const searchHits = [`${V}/inbox/Old receipts.md`, `${V}/inbox/Groceries.md`];
    expect(names(filterCards(cards, { kind: "label", tag: "shopping" }, { searchHits }))).toEqual([
      "Groceries",
    ]);
  });

  it("a search with no hits shows nothing", () => {
    expect(filterCards(cards, ALL_NOTES, { searchHits: [] })).toEqual([]);
  });
});

describe("isInFolder", () => {
  it("matches at any depth, on either separator, and not on a name prefix", () => {
    expect(isInFolder("/v/inbox/a.md", "/v/inbox")).toBe(true);
    expect(isInFolder("/v/inbox/old/a.md", "/v/inbox")).toBe(true);
    expect(isInFolder("C:\\v\\inbox\\a.md", "C:\\v\\inbox")).toBe(true);
    expect(isInFolder("/v/inbox-2/a.md", "/v/inbox")).toBe(false);
    expect(isInFolder("/v/a.md", "/v/inbox")).toBe(false);
  });
});

describe("countLabels", () => {
  it("counts each label, most used first, then by name", () => {
    expect(countLabels(filterCards(cards, ALL_NOTES, { templateDir }))).toEqual([
      { tag: "travel", count: 2 },
      { tag: "shopping", count: 1 },
    ]);
  });
});

describe("filterTitle", () => {
  it("names every view but the main one", () => {
    expect(filterTitle(ALL_NOTES)).toBe("");
    expect(filterTitle({ kind: "archive" })).toBe("Archive");
    expect(filterTitle({ kind: "label", tag: "travel" })).toBe("travel");
    expect(filterTitle({ kind: "folder", path: "/v/inbox", name: "inbox" })).toBe("inbox");
  });
});
