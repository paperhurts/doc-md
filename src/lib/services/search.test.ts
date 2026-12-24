import { describe, it, expect } from "vitest";
import { SearchIndex } from "./search";

/** `count` notes that all have the word "plan". */
function indexOf(count: number) {
  const index = new SearchIndex();
  index.buildIndex(
    Array.from({ length: count }, (_, i) => ({ path: `/v/${i}.md`, name: `${i}.md`, content: `# Note ${i}\n\nthe plan\n` })),
  );
  return index;
}

describe("search", () => {
  it("gives as many results as were asked for, the best ones (#104)", () => {
    const index = indexOf(30);
    index.updateFile("/v/best.md", "best.md", "# Plan\n\nplan plan plan\n");
    expect(index.search("plan")).toHaveLength(20);
    expect(index.search("plan", 5)).toHaveLength(5);
    expect(index.search("plan", 5)[0].path).toBe("/v/best.md");
  });

  it("gives all of them if there are fewer", () => {
    expect(indexOf(3).search("plan")).toHaveLength(3);
    expect(indexOf(3).search("  ")).toEqual([]);
  });
});

describe("the text shown with a result, which goes into the page as HTML (#229)", () => {
  const snippet = (content: string, query: string) => {
    const index = new SearchIndex();
    index.buildIndex([{ path: "/v/a.md", name: "a.md", content }]);
    return index.search(query)[0].snippet;
  };

  it("holds no HTML of the note, also when the word is not in the text as typed", () => {
    const note = "# Holiday\n\n<img src=x> **b**\n";
    expect(snippet(note, "holiday")).toBe("# <mark>Holiday</mark>  &lt;img src=x&gt; **b**");
    expect(snippet(note, "holidax")).toBe("# Holiday\n\n&lt;img src=x&gt; **b**\n");
  });

  it("marks words of the note only, not parts of what the marking added", () => {
    expect(snippet("fish & chips, the mark amp", "fish mark amp")).toBe(
      "<mark>fish</mark> &amp; chips, the <mark>mark</mark> <mark>amp</mark>",
    );
  });

  it("marks the longer word where one is the start of the other", () => {
    expect(snippet("planning a plan", "plan planning")).toBe("<mark>planning</mark> a <mark>plan</mark>");
  });
});
