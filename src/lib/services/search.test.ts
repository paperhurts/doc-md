import { describe, it, expect } from "vitest";
import { SearchIndex } from "./search";

/** Index one note and return the snippet the search gives for a query. */
function snippetFor(content: string, query: string): string | undefined {
  const index = new SearchIndex();
  index.buildIndex([{ path: "note.md", name: "note.md", content }]);
  return index.search(query)[0]?.snippet;
}

describe("search snippets", () => {
  it("escapes HTML when no line holds the words as typed", () => {
    // "documant" is not in the text, but fuzzy search finds "document",
    // so the snippet falls back to the start of the note.
    const snippet = snippetFor("<b>Bold</b> text about a document", "documant");

    expect(snippet).toBe("&lt;b&gt;Bold&lt;/b&gt; text about a document");
  });

  it("marks only the query words, and not text inside escaped entities", () => {
    const snippet = snippetFor("Fish & chips, the amp is on. Mark it.", "mark amp");

    expect(snippet).toBe(
      "Fish &amp; chips, the <mark>amp</mark> is on. <mark>Mark</mark> it.",
    );
  });
});
