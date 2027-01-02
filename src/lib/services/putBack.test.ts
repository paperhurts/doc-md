/** The list of notes that were put back (#174), and the store that it and the journal of #188 share (`vaultList.ts`). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { putBack } from "./putBack";
import { vaultKey } from "./session";

const KEY = "doc-md-put-back";
const V = "C:\\notes";
const OTHER = "C:\\other";
const get = (vault: string) => [...putBack.get(vault)];

beforeEach(() => localStorage.clear());

describe("the notes that were put back", () => {
  it("each vault has its own, and what is put back later comes on top", () => {
    putBack.add(V, ["Ideas.md"]);
    putBack.add(OTHER, ["Elsewhere.md"]);
    putBack.add(V, ["Work/Plan.md", "Ideas.md"]);
    expect(get(V)).toEqual(["ideas.md", "work/plan.md"]);
    expect(get(OTHER)).toEqual(["elsewhere.md"]);
  });

  it("capitals and the way an umlaut is written make no other note of it", () => {
    putBack.add(V, ["Gru\u0308ße/Été.md"]);
    putBack.remove(V, ["GRÜßE/e\u0301te\u0301.md"]);
    expect(get(V)).toEqual([]);
  });

  it("the ones that are settled leave the list, the others stay, and an empty list is not kept", () => {
    putBack.add(V, ["Ideas.md", "Plan.md"]);
    putBack.remove(V, ["Ideas.md"]);
    expect(get(V)).toEqual(["plan.md"]);
    putBack.remove(V, ["Plan.md"]);
    expect(localStorage.getItem(KEY)).toBe("{}");
  });

  it("names that an older version has written with capitals are found as well", () => {
    localStorage.setItem(KEY, JSON.stringify({ [vaultKey(V)]: ["Work/Plan.md"] }));
    expect(get(V)).toEqual(["work/plan.md"]);
  });
});

describe("a damaged storage", () => {
  it.each([
    ["no JSON", "{"],
    ["nothing", "null"],
    ["a list", '["ideas.md"]'],
    ["a word", '"ideas.md"'],
  ])("%s is an empty list, and nothing of it is left after the next write", (_, damaged) => {
    localStorage.setItem(KEY, damaged);
    expect(get(V)).toEqual([]);
    putBack.add(V, ["Ideas.md"]);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ [vaultKey(V)]: ["ideas.md"] });
  });

  it("what is not a list, or not an entry, is left out", () => {
    localStorage.setItem(KEY, JSON.stringify({ [vaultKey(V)]: ["ideas.md", 7, null], [vaultKey(OTHER)]: "elsewhere.md" }));
    expect(get(V)).toEqual(["ideas.md"]);
    expect(get(OTHER)).toEqual([]);
  });

  it("a full storage: the list is as it was, and nothing is thrown", () => {
    putBack.add(V, ["Ideas.md"]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(() => putBack.add(V, ["Plan.md"])).not.toThrow();
    full.mockRestore();
    expect(get(V)).toEqual(["ideas.md"]);
  });
});
