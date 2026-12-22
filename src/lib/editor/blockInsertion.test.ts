// Where a block (a photo's image link, #75) goes when it is inserted at the
// cursor: always on a line of its own, with the cursor on the line below.
import { describe, it, expect } from "vitest";
import { blockInsertion } from "./toolbar";

const IMG = "![](attachments/photo-20261222-090503-042.jpg)";

/** Apply the change the way the editor would, and mark the cursor with `|`. */
function apply(doc: string, from: number, to: number = from): string {
  const change = blockInsertion(doc, from, to, IMG);
  const next = doc.slice(0, change.from) + change.insert + doc.slice(change.to);
  return next.slice(0, change.cursor) + "|" + next.slice(change.cursor);
}

describe("blockInsertion", () => {
  it("into an empty note", () => {
    expect(apply("", 0)).toBe(`${IMG}\n|`);
  });

  it("at the end of a line with text: the picture goes below it", () => {
    expect(apply("hello", 5)).toBe(`hello\n${IMG}\n|`);
  });

  it("at the start of a line with text: the picture goes above it", () => {
    expect(apply("hello", 0)).toBe(`${IMG}\n|hello`);
  });

  it("in the middle of a line: the line is split around the picture", () => {
    expect(apply("hello", 3)).toBe(`hel\n${IMG}\n|lo`);
  });

  it("on an empty line between two lines", () => {
    expect(apply("a\n\nb", 2)).toBe(`a\n${IMG}\n|\nb`);
  });

  it("at the end of a note that ends with a line break", () => {
    expect(apply("a\n", 2)).toBe(`a\n${IMG}\n|`);
  });

  it("after a checklist item", () => {
    expect(apply("- [ ] milk\n- [ ] eggs", 10)).toBe(`- [ ] milk\n${IMG}\n|\n- [ ] eggs`);
  });

  it("replaces a selection", () => {
    expect(apply("one two three", 4, 7)).toBe(`one \n${IMG}\n| three`);
  });

  it("replaces a selection that spans lines", () => {
    expect(apply("a\nb\nc", 0, 3)).toBe(`${IMG}\n|\nc`);
  });

  it("drops blanks that have nothing else on their side of the cursor", () => {
    // Four spaces and then the link would be a code block, not a picture
    expect(apply("a\n    ", 6)).toBe(`a\n${IMG}\n|`);
    expect(apply("    \nb", 2)).toBe(`${IMG}\n|\nb`);
    expect(apply("hello \nb", 5)).toBe(`hello\n${IMG}\n|\nb`);
  });

  it("keeps positions inside the note", () => {
    const change = blockInsertion("hello", 99, 120, IMG);
    expect(change.from).toBe(5);
    expect(change.to).toBe(5);
  });
});
