// Which items an action in the file list applies to (#174). What goes must
// always have been marked: these rules decide what is deleted.
import { describe, it, expect } from "vitest";
import type { VaultEntry } from "../types";
import {
  chosenEntries,
  clickMeaning,
  countFiles,
  hasPictures,
  matchingTargets,
  moveTargets,
  range,
  stillThere,
  toggle,
  withoutContents,
} from "./treeSelection";

const V = "/v";
const file = (path: string): VaultEntry => ({ name: path.split("/").slice(-1)[0]!, path, is_dir: false });
const folder = (path: string, ...children: VaultEntry[]): VaultEntry => ({ ...file(path), is_dir: true, children });

const TREE = [
  folder("/v/Empty"),
  folder("/v/Work", folder("/v/Work/Old", file("/v/Work/Old/a.md"), file("/v/Work/Old/b.png")), file("/v/Work/c.md"), file("/v/Work/d.md")),
  file("/v/e.md"),
  file("/v/f.md"),
];
const OPEN = new Set(["/v/Work", "/v/Work/Old"]);
const paths = (selected: ReadonlySet<string>) => chosenEntries(TREE, selected).map((entry) => entry.path.slice(3));
const sel = (...names: string[]) => new Set(names.map((name) => `/v/${name}`));

it.each([
  ["a plain click opens", {}, "open", "open"],
  ["⌘", { metaKey: true }, "toggle", "open"],
  ["Ctrl: a right-click on a Mac", { ctrlKey: true }, "nothing", "toggle"],
  ["Shift", { shiftKey: true }, "range", "range"],
])("%s", (_what, keys, mac, pc) => {
  const e = { metaKey: false, ctrlKey: false, shiftKey: false, ...keys };
  expect([clickMeaning(e, true), clickMeaning(e, false)]).toEqual([mac, pc]);
});

describe("toggle", () => {
  it("adds one and takes it out again", () => {
    const one = toggle(TREE, sel("e.md"), "/v/Work/c.md");
    expect(paths(one)).toEqual(["Work/c.md", "e.md"]);
    expect(paths(toggle(TREE, one, "/v/e.md"))).toEqual(["Work/c.md"]);
  });

  it("a folder stands for everything in it", () => {
    const next = toggle(TREE, sel("Work/c.md", "Work/Old/a.md", "e.md"), "/v/Work");
    expect([...next].sort()).toEqual(["/v/Work", "/v/e.md"]);
    expect(paths(toggle(TREE, next, "/v/Work")), "and leaves with it").toEqual(["e.md"]);
  });

  it("takes one out of a selected folder: all else in it stays marked, the folder itself does not go", () => {
    expect(paths(toggle(TREE, sel("Work"), "/v/Work/c.md"))).toEqual(["Work/Old", "Work/d.md"]);
    expect(paths(toggle(TREE, sel("Work"), "/v/Work/Old/a.md"))).toEqual(["Work/Old/b.png", "Work/c.md", "Work/d.md"]);
    expect(paths(toggle(TREE, sel("Work", "e.md"), "/v/Work/Old"))).toEqual(["Work/c.md", "Work/d.md", "e.md"]);
  });

  it("all files of a folder are not the folder", () => {
    const all = toggle(TREE, sel("Work/Old/a.md"), "/v/Work/Old/b.png");
    expect(paths(all)).toEqual(["Work/Old/a.md", "Work/Old/b.png"]);
  });

  it("what is not in the list changes nothing", () => {
    expect(paths(toggle(TREE, sel("e.md"), "/v/gone.md"))).toEqual(["e.md"]);
  });
});

describe("range", () => {
  it.each([
    ["two files", "e.md", "f.md", ["e.md", "f.md"]],
    ["the same from below", "f.md", "e.md", ["e.md", "f.md"]],
    ["one item", "e.md", "e.md", ["e.md"]],
    ["a folder that is covered whole", "Work", "Work/d.md", ["Work"]],
    ["and from below", "f.md", "Work", ["Work", "e.md", "f.md"]],
    ["into a folder: only what was passed, not the folder", "Empty", "Work/c.md", ["Empty", "Work/Old", "Work/c.md"]],
    ["into a folder in a folder", "Work", "Work/Old/a.md", ["Work/Old/a.md"]],
    ["out of a folder", "Work/Old/b.png", "e.md", ["Work/Old/b.png", "Work/c.md", "Work/d.md", "e.md"]],
    ["just the rows of two folders", "Work", "Work/Old", []],
    ["an open folder with nothing in it", "Empty", "Empty", ["Empty"]],
  ])("%s", (_what, from, to, expected) => {
    expect(paths(range(TREE, new Set([...OPEN, "/v/Empty"]), `/v/${from}`, `/v/${to}`))).toEqual(expected);
  });

  it("a closed folder is one row, and goes whole", () => {
    expect(paths(range(TREE, new Set(), "/v/Work", "/v/e.md"))).toEqual(["Work", "e.md"]);
    expect(paths(range(TREE, new Set(["/v/Work"]), "/v/Work/Old", "/v/Work/c.md"))).toEqual(["Work/Old", "Work/c.md"]);
  });

  it("without a place to start from, it is the one item; without one to go to, nothing", () => {
    expect(paths(range(TREE, OPEN, "/v/gone.md", "/v/e.md"))).toEqual(["e.md"]);
    // It was in a folder that is closed by now
    expect(paths(range(TREE, new Set(), "/v/Work/c.md", "/v/f.md"))).toEqual(["f.md"]);
    expect(paths(range(TREE, OPEN, "/v/e.md", "/v/gone.md"))).toEqual([]);
  });
});

describe("what leaves the selection by itself", () => {
  it("the contents of a folder that is closed, but not the folder", () => {
    const selected = sel("Work/c.md", "Work/Old/a.md", "e.md");
    expect(paths(withoutContents(TREE, selected, "/v/Work"))).toEqual(["e.md"]);
    expect(paths(withoutContents(TREE, selected, "/v/Work/Old"))).toEqual(["Work/c.md", "e.md"]);
    expect(paths(withoutContents(TREE, sel("Work"), "/v/Work"))).toEqual(["Work"]);
  });

  it("what is gone from the vault", () => {
    expect([...stillThere(TREE, sel("e.md", "gone.md", "Work/gone.md"))]).toEqual(["/v/e.md"]);
    const all = sel("e.md", "Work");
    expect(stillThere(TREE, all), "the same one: nothing to draw again").toBe(all);
  });
});

it("counts the files that go, and sees pictures in folders", () => {
  expect(countFiles(chosenEntries(TREE, sel("Work", "e.md")))).toBe(5);
  expect(countFiles(chosenEntries(TREE, sel("Empty")))).toBe(0);
  expect(hasPictures(chosenEntries(TREE, sel("Work")))).toBe(true);
  expect(hasPictures(chosenEntries(TREE, sel("Work/c.md", "e.md")))).toBe(false);
});

describe("where things can be moved", () => {
  const to = (...names: string[]) => moveTargets(TREE, V, chosenEntries(TREE, sel(...names))).map((t) => t.folder);

  it("every folder and the top, but not where they all are already", () => {
    expect(to("Work/c.md")).toEqual(["", "Empty", "Work/Old"]);
    expect(to("e.md", "f.md")).toEqual(["Empty", "Work", "Work/Old"]);
    expect(to("Work/c.md", "e.md")).toEqual(["", "Empty", "Work", "Work/Old"]);
  });

  it("never a folder into itself, or into one inside it", () => {
    expect(to("Work")).toEqual(["Empty"]);
    expect(to("Work/Old", "e.md")).toEqual(["", "Empty", "Work"]);
  });

  it("typing narrows the list: every word, any capitals, anywhere in the path", () => {
    const all = moveTargets(TREE, V, chosenEntries(TREE, sel("e.md", "Work/c.md")));
    const found = (typed: string) => matchingTargets(all, typed).map((t) => t.folder);
    expect(found("  ")).toHaveLength(4);
    expect(found("old")).toEqual(["Work/Old"]);
    expect(found("old wo")).toEqual(["Work/Old"]);
    expect(found("work/")).toEqual(["Work/Old"]);
    expect(found("nothing")).toEqual([]);
  });
});
