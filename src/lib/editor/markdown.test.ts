// Math in the preview (#135). A formula written on one line as $$…$$ used to
// be read as an inline formula with a literal $ on each side, and when a
// three-line block followed it, the two were merged into one broken formula.
import { describe, it, expect } from "vitest";
import { renderMarkdown } from "./markdown";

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
