import { describe, it, expect } from "vitest";
import { reconcileStickySave } from "./stickySync";

const NOTE = "# Groceries\n\n- [ ] Oat milk\n- [ ] Eggs\n\nNotes go here.\n";

describe("reconcileStickySave", () => {
  it("writes the sticky's text when nobody else touched the file", () => {
    const typed = NOTE.replace("Eggs", "Duck eggs");
    expect(reconcileStickySave(NOTE, typed, NOTE)).toEqual({ kind: "write", text: typed });
  });

  it("does not put old text back over a change that sync pulled", () => {
    // The phone ticked a box; sync wrote that to disk while the sticky was open
    const pulled = NOTE.replace("- [ ] Oat milk", "- [x] Oat milk");
    const typed = NOTE.replace("Notes go here.", "Bring a bag.");

    const save = reconcileStickySave(NOTE, typed, pulled);

    expect(save).toEqual({
      kind: "merged",
      text: "# Groceries\n\n- [x] Oat milk\n- [ ] Eggs\n\nBring a bag.\n",
    });
  });

  it("keeps both versions when the same line was changed", () => {
    const pulled = NOTE.replace("Eggs", "Duck eggs");
    const typed = NOTE.replace("Eggs", "Free-range eggs");
    expect(reconcileStickySave(NOTE, typed, pulled)).toEqual({ kind: "both", text: typed, other: pulled });
  });

  it("brings back a note that was deleted while the sticky was being typed in", () => {
    const typed = `${NOTE}More.\n`;
    expect(reconcileStickySave(NOTE, typed, null)).toEqual({ kind: "write", text: typed });
  });

  it("has nothing to merge when the disk already holds the sticky's text", () => {
    const typed = `${NOTE}More.\n`;
    expect(reconcileStickySave(NOTE, typed, typed)).toEqual({ kind: "write", text: typed });
  });
});
