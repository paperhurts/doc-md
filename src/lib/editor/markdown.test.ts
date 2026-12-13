/**
 * The HTML preview (the right-hand pane in Split view): what `renderMarkdown`
 * makes of a note.
 */
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown";

/** The rendered HTML as a DOM fragment, to ask what a reader would see. */
function dom(source: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdown(source);
  return root;
}

const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const items = (root: HTMLElement) => [...root.querySelectorAll("li")];
const boxes = (root: HTMLElement) => [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];

describe("task lists (#126)", () => {
  it("shows a checkbox in place of the marker, not next to it", () => {
    const root = dom("- [ ] Milk\n- [x] Eggs\n");

    expect(boxes(root).map((b) => b.checked)).toEqual([false, true]);
    expect(items(root).map(text)).toEqual(["Milk", "Eggs"]);
    // The bug: "☐ [ ] Milk", "☑ [x] Eggs"
    expect(root.textContent).not.toMatch(/\[[ xX]\]/);
    expect(items(root).every((li) => li.classList.contains("task-item"))).toBe(true);
  });

  it("takes a capital X as ticked", () => {
    const root = dom("- [X] Done\n");
    expect(boxes(root)[0].checked).toBe(true);
    expect(text(items(root)[0])).toBe("Done");
  });

  it("renders an empty task as a checkbox too", () => {
    const root = dom("- [ ]\n- [x]\n- [ ] \n");
    expect(boxes(root).map((b) => b.checked)).toEqual([false, true, false]);
    expect(items(root).map(text)).toEqual(["", "", ""]);
  });

  it("keeps formatting, links, wikilinks and tags inside a task", () => {
    const root = dom("- [ ] **Bold** and [[Trip to Lisbon]] with #tag and https://example.com\n");
    const li = items(root)[0];

    expect(boxes(root)).toHaveLength(1);
    expect(text(li)).toBe("Bold and Trip to Lisbon with #tag and https://example.com");
    expect(li.querySelector("strong")?.textContent).toBe("Bold");
    expect(li.querySelector("a.wikilink")?.getAttribute("data-target")).toBe("Trip to Lisbon");
    expect(li.querySelector(".md-tag")?.textContent).toBe("#tag");
    expect(li.querySelector('a[href="https://example.com"]')).not.toBeNull();
  });

  it("works when the task starts with a link, a tag or bold text", () => {
    const root = dom("- [ ] https://example.com first\n- [x] **Bold** first\n- [ ] [[Note]] first\n");
    expect(boxes(root).map((b) => b.checked)).toEqual([false, true, false]);
    expect(items(root).map(text)).toEqual(["https://example.com first", "Bold first", "Note first"]);
  });

  it("works in numbered, nested and spaced-out lists", () => {
    const numbered = dom("1. [ ] First\n2. [x] Second\n");
    expect(boxes(numbered).map((b) => b.checked)).toEqual([false, true]);
    expect(items(numbered).map(text)).toEqual(["First", "Second"]);

    const nested = dom("- [ ] Outer\n  - [x] Inner\n  - plain\n");
    expect(boxes(nested).map((b) => b.checked)).toEqual([false, true]);
    expect(nested.textContent).not.toMatch(/\[[ xX]\]/);

    // Blank lines between items make each a paragraph
    const loose = dom("- [ ] One\n\n- [x] Two\n");
    expect(boxes(loose).map((b) => b.checked)).toEqual([false, true]);
    expect(items(loose).map(text)).toEqual(["One", "Two"]);
  });

  it("leaves alone what only looks like a marker", () => {
    // No space after the bracket, a marker that is not at the start, a link, a plain paragraph
    const root = dom(
      "- [ ]tight\n- [x]done\n- later [ ] in the line\n- [docs](https://example.com)\n\n[ ] not in a list\n",
    );

    expect(boxes(root)).toHaveLength(0);
    expect(items(root).map(text)).toEqual(["[ ]tight", "[x]done", "later [ ] in the line", "docs"]);
    expect(text(root.querySelector("p"))).toBe("[ ] not in a list");
    expect(root.querySelector(".task-item")).toBeNull();
  });

  it("does not turn other brackets into ticks", () => {
    const root = dom("- [y] maybe\n- [  ] two spaces\n- [xx] twice\n");
    expect(boxes(root)).toHaveLength(0);
    expect(items(root).map(text)).toEqual(["[y] maybe", "[ ] two spaces", "[xx] twice"]);
  });

  it("leaves plain list items as they were", () => {
    const root = dom("- one\n- two\n");
    expect(items(root).map(text)).toEqual(["one", "two"]);
    expect(root.querySelector(".task-item, input")).toBeNull();
  });
});

describe("frontmatter (#127)", () => {
  it("is left out of the preview", () => {
    const root = dom("---\npinned: true\ntags: [shopping]\n---\n\n- [x] Oat milk\n- [ ] Eggs\n");

    // The bug: a rule, then "pinned: true tags: [shopping]" as a large heading
    expect(root.querySelector("h1, h2, h3, hr")).toBeNull();
    expect(root.textContent).not.toMatch(/pinned|tags:/);
    expect(items(root).map(text)).toEqual(["Oat milk", "Eggs"]);
  });

  it("leaves nothing behind for a note that is only frontmatter", () => {
    expect(renderMarkdown("---\npinned: true\n---\n").trim()).toBe("");
  });

  it("handles what an imported note carries: times, a quoted title, a source", () => {
    const note =
      '---\ntags: [Shopping, Home]\ntitle: "Q3: plan/ideas?"\ncreated: 2024-01-03T08:00:00.000Z\nupdated: 2024-02-11T17:45:10.000Z\nsource: google-keep\n---\n\nFriday: pasta\n';
    const root = dom(note);
    expect(text(root)).toBe("Friday: pasta");
    expect(root.querySelector("h2")).toBeNull();
  });

  it("copes with Windows line endings and a byte-order mark", () => {
    expect(text(dom("---\r\npinned: true\r\n---\r\n\r\nHello\r\n"))).toBe("Hello");
    expect(text(dom("﻿---\npinned: true\n---\n\nHello\n"))).toBe("Hello");
  });

  it("still shows a note that merely opens with a rule", () => {
    const root = dom("---\n\nA thought between two rules.\n\n---\n\nAnd after.\n");
    expect(root.querySelectorAll("hr")).toHaveLength(2);
    expect(text(root)).toBe("A thought between two rules. And after.");
  });

  it("still shows text between rules that is not frontmatter", () => {
    // Not `key: value` lines: this is the writer's text, and all of it stays
    const root = dom("---\njust some words\n---\n\nMore words.\n");
    expect(root.textContent).toContain("just some words");
    expect(root.textContent).toContain("More words.");
  });

  it("only looks at the top of the note", () => {
    const root = dom("# Title\n\n---\nkey: value\n---\n\nEnd.\n");
    expect(root.textContent).toContain("key: value");
    expect(text(root.querySelector("h1"))).toBe("Title");
  });
});
