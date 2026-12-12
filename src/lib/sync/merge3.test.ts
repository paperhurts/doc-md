import { describe, it, expect } from "vitest";
import { merge3, splitLines } from "./merge3";

const clean = (base: string, local: string, remote: string): string => {
  const outcome = merge3(base, local, remote);
  if (!outcome.clean) throw new Error("expected a clean merge");
  return outcome.text;
};

describe("splitLines", () => {
  it("keeps every line ending, so joining gives the text back", () => {
    for (const text of ["", "one", "one\n", "a\nb", "a\r\nb\r\n", "\n\n", "a\n\nb\n"]) {
      expect(splitLines(text).join("")).toBe(text);
    }
    expect(splitLines("a\nb")).toEqual(["a\n", "b"]);
    expect(splitLines("a\r\nb\r\n")).toEqual(["a\r\n", "b\r\n"]);
  });
});

describe("merge3", () => {
  const base = "# Groceries\n\n- [ ] Oat milk\n- [ ] Eggs\n- [ ] Sourdough\n\nNotes go here.\n";

  it("returns the side that changed when only one did", () => {
    const edited = base.replace("Eggs", "Free-range eggs");
    expect(clean(base, edited, base)).toBe(edited);
    expect(clean(base, base, edited)).toBe(edited);
  });

  it("returns the text when both made the same change", () => {
    const edited = base.replace("Eggs", "Free-range eggs");
    expect(clean(base, edited, edited)).toBe(edited);
  });

  it("combines edits to different lines", () => {
    const local = base.replace("- [ ] Oat milk", "- [x] Oat milk");
    const remote = base.replace("Notes go here.", "Notes go here. Bring a bag.");
    expect(clean(base, local, remote)).toBe(
      "# Groceries\n\n- [x] Oat milk\n- [ ] Eggs\n- [ ] Sourdough\n\nNotes go here. Bring a bag.\n",
    );
  });

  it("combines a line added on one device with a tick on the other", () => {
    const local = base.replace("- [ ] Sourdough\n", "- [ ] Sourdough\n- [ ] Lemons\n");
    const remote = base.replace("- [ ] Oat milk", "- [x] Oat milk");
    expect(clean(base, local, remote)).toBe(
      "# Groceries\n\n- [x] Oat milk\n- [ ] Eggs\n- [ ] Sourdough\n- [ ] Lemons\n\nNotes go here.\n",
    );
  });

  it("combines ticks on neighbouring checklist items", () => {
    // Adjacent lines are one block to diff3; settled line by line
    const local = base.replace("- [ ] Oat milk", "- [x] Oat milk");
    const remote = base.replace("- [ ] Eggs", "- [x] Eggs");
    expect(clean(base, local, remote)).toBe(
      "# Groceries\n\n- [x] Oat milk\n- [x] Eggs\n- [ ] Sourdough\n\nNotes go here.\n",
    );
  });

  it("combines frontmatter added on one device with a body edit on the other", () => {
    const local = `---\npinned: true\n---\n\n${base}`;
    const remote = base.replace("Sourdough", "Rye");
    expect(clean(base, local, remote)).toBe(`---\npinned: true\n---\n\n${remote}`);
  });

  it("combines a delete on one device with an edit elsewhere on the other", () => {
    const local = base.replace("- [ ] Eggs\n", "");
    const remote = base.replace("Notes go here.", "Done.");
    expect(clean(base, local, remote)).toBe(
      "# Groceries\n\n- [ ] Oat milk\n- [ ] Sourdough\n\nDone.\n",
    );
  });

  it("does not merge two different edits to the same line", () => {
    const local = base.replace("Eggs", "Free-range eggs");
    const remote = base.replace("Eggs", "Duck eggs");
    expect(merge3(base, local, remote).clean).toBe(false);
  });

  it("does not merge an edit to a line the other device deleted", () => {
    const local = base.replace("- [ ] Eggs\n", "");
    const remote = base.replace("Eggs", "Duck eggs");
    expect(merge3(base, local, remote).clean).toBe(false);
  });

  it("does not merge two different lines added at the same place", () => {
    const local = `${base}Call mum.\n`;
    const remote = `${base}Pay rent.\n`;
    expect(merge3(base, local, remote).clean).toBe(false);
  });

  it("does not guess when neighbouring lines were added or removed, only edited ones line up", () => {
    // Same block, but local removed a line: the lines no longer correspond
    const local = base.replace("- [ ] Oat milk\n- [ ] Eggs\n", "- [x] Oat milk\n");
    const remote = base.replace("- [ ] Eggs", "- [x] Eggs");
    expect(merge3(base, local, remote).clean).toBe(false);
  });

  it("keeps CRLF line endings and a missing final newline", () => {
    const crlf = "one\r\ntwo\r\nthree\r\nfour";
    const local = crlf.replace("one", "ONE");
    const remote = crlf.replace("four", "FOUR");
    expect(clean(crlf, local, remote)).toBe("ONE\r\ntwo\r\nthree\r\nFOUR");
  });

  it("treats a changed line ending as a change to that line", () => {
    // Local appended a line (which gives the old last line its newline);
    // remote edited the old last line. Same line, two changes: not merged.
    const text = "one\ntwo";
    expect(merge3(text, "one\ntwo\nthree\n", "one\nTWO").clean).toBe(false);
  });

  it("merges into the same result whichever device does it", () => {
    const local = base.replace("- [ ] Oat milk", "- [x] Oat milk");
    const remote = base.replace("Notes go here.", "Bring a bag.");
    expect(clean(base, local, remote)).toBe(clean(base, remote, local));
  });

  it("merging a merge result with one of its sides changes nothing", () => {
    // A pass interrupted after writing the merge locally runs the merge again
    const local = base.replace("- [ ] Oat milk", "- [x] Oat milk");
    const remote = base.replace("Notes go here.", "Bring a bag.");
    const merged = clean(base, local, remote);
    expect(clean(base, merged, remote)).toBe(merged);
    expect(clean(base, local, merged)).toBe(merged);
  });

  it("handles an empty base (no merge possible unless the texts agree)", () => {
    expect(clean("", "same\n", "same\n")).toBe("same\n");
    expect(merge3("", "mine\n", "theirs\n").clean).toBe(false);
  });
});
