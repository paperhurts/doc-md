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

describe("line breaks (#124)", () => {
  const lines = (el: Element | null) =>
    (el?.innerHTML ?? "")
      .split(/<br\s*\/?>/)
      .map((part) => part.replace(/<[^>]+>/g, "").trim());

  it("shows a note written line by line as lines, not as one run-on paragraph", () => {
    const root = dom("Friday: pasta\nSaturday: leftovers\nSunday: ramen\n");

    // The bug: one paragraph reading "Friday: pasta Saturday: leftovers Sunday: ramen"
    expect(root.querySelectorAll("p")).toHaveLength(1);
    expect(root.querySelectorAll("br")).toHaveLength(2);
    expect(lines(root.querySelector("p"))).toEqual(["Friday: pasta", "Saturday: leftovers", "Sunday: ramen"]);
  });

  it("still starts a new paragraph at a blank line", () => {
    const root = dom("First thought\nstill the first\n\nSecond thought\n");
    const paragraphs = [...root.querySelectorAll("p")];
    expect(paragraphs).toHaveLength(2);
    expect(lines(paragraphs[0])).toEqual(["First thought", "still the first"]);
    expect(lines(paragraphs[1])).toEqual(["Second thought"]);
  });

  it("keeps the lines of a list item, a task and a quote apart too", () => {
    const list = dom("- [ ] Charger\n  and the long cable\n- plain\n  second line\n");
    expect(items(list).map((li) => lines(li))).toEqual([
      ["Charger", "and the long cable"],
      ["plain", "second line"],
    ]);

    const quote = dom("> one\n> two\n");
    expect(lines(quote.querySelector("blockquote p"))).toEqual(["one", "two"]);
  });

  it("copes with Windows line endings", () => {
    const root = dom("one\r\ntwo\r\n");
    expect(lines(root.querySelector("p"))).toEqual(["one", "two"]);
  });

  it("leaves code, headings and tables as they were", () => {
    const code = dom("```\nline one\nline two\n```\n");
    expect(code.querySelector("pre")?.textContent).toBe("line one\nline two\n");
    expect(code.querySelector("br")).toBeNull();

    const heading = dom("# Title\nBody line\n");
    expect(text(heading.querySelector("h1"))).toBe("Title");
    expect(text(heading.querySelector("p"))).toBe("Body line");
    expect(heading.querySelector("br")).toBeNull();

    const table = dom("| a | b |\n|---|---|\n| 1 | 2 |\n");
    expect(table.querySelectorAll("td")).toHaveLength(2);
    expect(table.querySelector("br")).toBeNull();
  });

  it("adds no break at the end of a paragraph or for a line that already ends in one", () => {
    expect(dom("only line\n").querySelector("br")).toBeNull();
    // Two trailing spaces, and a backslash: markdown's own ways to break a line
    expect(dom("one  \ntwo\n").querySelectorAll("br")).toHaveLength(1);
    expect(dom("one\\\ntwo\n").querySelectorAll("br")).toHaveLength(1);
  });
});

// Math in the preview (#135). A formula written on one line as $$…$$ used to
// be read as an inline formula with a literal $ on each side, and when a
// three-line block followed it, the two were merged into one broken formula.
const count = (html: string, needle: string) => html.split(needle).length - 1;
/** What is left when the formulas are taken out: the text a reader sees around them. */
const outsideMath = (html: string) =>
  html
    .replace(/<annotation[^>]*>[\s\S]*?<\/annotation>/g, "") // KaTeX keeps the TeX source here
    .replace(/<[^>]+>/g, "");

describe("block math", () => {
  it("renders $$…$$ on one line as a block formula", () => {
    const html = renderMarkdown("$$\\sum_{i=1}^{n} i$$");

    expect(count(html, 'class="math-block"')).toBe(1);
    expect(count(html, "katex-display")).toBe(1);
    expect(html).not.toContain("katex-error");
    expect(outsideMath(html)).not.toContain("$");
  });

  it("renders the three-line form as a block formula", () => {
    const html = renderMarkdown("$$\n\\int_0^1 x^2 dx\n$$");

    expect(count(html, 'class="math-block"')).toBe(1);
    expect(count(html, "katex-display")).toBe(1);
    expect(html).not.toContain("katex-error");
    expect(outsideMath(html)).not.toContain("$");
  });

  it("keeps a one-line formula and a three-line block after it apart", () => {
    const html = renderMarkdown("$$a^2$$\n\nsome text\n\n$$\nb^2\n$$\n\nmore text");

    expect(count(html, 'class="math-block"')).toBe(2);
    expect(html).not.toContain("katex-error"); // the two used to be merged into one formula KaTeX cannot read
    expect(html).toContain("<p>some text</p>");
    expect(html).toContain("<p>more text</p>");
    expect(outsideMath(html)).not.toContain("$");
  });

  it("takes a formula that starts on the $$ line and ends on a later one", () => {
    const html = renderMarkdown("$$ a +\nb $$");

    expect(count(html, 'class="math-block"')).toBe(1);
    expect(html).not.toContain("katex-error");
    expect(outsideMath(html)).not.toContain("$");
  });

  it("leaves an opening $$ that is never closed as text", () => {
    const html = renderMarkdown("$$\nnot closed");

    expect(html).not.toContain("katex");
    expect(outsideMath(html)).toContain("$$");
  });
});

describe("math inside a paragraph", () => {
  it("renders $…$ as an inline formula", () => {
    const html = renderMarkdown("Energy is $E = mc^2$ here.");

    expect(count(html, 'class="katex"')).toBe(1);
    expect(html).not.toContain("katex-display");
    expect(outsideMath(html)).not.toContain("$");
  });

  it("renders $$…$$ in running text as a display formula, without stray $ signs", () => {
    const html = renderMarkdown("The sum\n$$a + b$$\nis small.");

    expect(count(html, "katex-display")).toBe(1);
    expect(html).not.toContain("katex-error");
    expect(outsideMath(html)).not.toContain("$");
  });

  it("leaves a single $ alone", () => {
    const html = renderMarkdown("It costs $5 today.");

    expect(html).not.toContain("katex");
    expect(html).toContain("It costs $5 today.");
  });

  it("leaves $$ with nothing to close it alone", () => {
    const html = renderMarkdown("Two dollars $$ and no more.");

    expect(html).not.toContain("katex");
    expect(html).toContain("Two dollars $$ and no more.");
  });
});
