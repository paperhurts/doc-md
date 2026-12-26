import { describe, it, expect } from "vitest";
import { EditorState, EditorSelection } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { computeLivePreviewDecorations } from "./livepreview";

function makeState(doc: string, cursor = doc.length): EditorState {
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(Math.min(cursor, doc.length)),
    extensions: [markdown({ base: markdownLanguage })],
  });
  // Force a full parse so decorations see the whole tree. The first parse
  // stops after 20 ms, which a busy machine can use up; the finished tree is
  // only in the state that comes after an update
  ensureSyntaxTree(state, doc.length, 5000);
  return state.update({}).state;
}

/** Hidden (replaced, no widget) ranges as substrings of the doc. */
function hiddenText(doc: string, cursor?: number): string[] {
  const state = makeState(doc, cursor);
  return computeLivePreviewDecorations(state, 0, doc.length)
    .filter((r) => !(r.value.spec as { widget?: unknown }).widget && r.value.spec.class === undefined)
    .map((r) => doc.slice(r.from, r.to));
}

function widgets(doc: string, cursor?: number, resolveImage?: (src: string) => string | null) {
  const state = makeState(doc, cursor);
  return computeLivePreviewDecorations(state, 0, doc.length, { resolveImage }).filter(
    (r) => (r.value.spec as { widget?: unknown }).widget,
  );
}

describe("live preview decorations", () => {
  it("hides heading marks including trailing space", () => {
    // Cursor at end = line 2, so line 1 is inactive
    const doc = "# Title\ntext";
    expect(hiddenText(doc)).toContain("# ");
  });

  it("hides bold and italic marks", () => {
    const doc = "some **bold** and *em* here\nnext";
    const hidden = hiddenText(doc);
    expect(hidden.filter((h) => h === "**")).toHaveLength(2);
    expect(hidden.filter((h) => h === "*")).toHaveLength(2);
  });

  it("hides inline code marks", () => {
    const doc = "uses `code` span\nnext";
    expect(hiddenText(doc).filter((h) => h === "`")).toHaveLength(2);
  });

  it("hides strikethrough marks", () => {
    const doc = "a ~~gone~~ b\nnext";
    expect(hiddenText(doc).filter((h) => h === "~~")).toHaveLength(2);
  });

  it("hides link brackets and URL, keeps text", () => {
    const doc = "see [site](https://x.com) ok\nnext";
    const hidden = hiddenText(doc).join("");
    expect(hidden).toContain("https://x.com");
    expect(hidden).not.toContain("site");
  });

  // Seen with a shared page title (#76): the label lost every address in it,
  // because any address inside a link was taken for its destination
  it("keeps an address that is part of a link's text; only the destination is hidden", () => {
    const doc = "[Docs at https://example.com/docs today](https://real.example/page)\ntext";
    const hidden = hiddenText(doc);
    expect(hidden).toContain("https://real.example/page");
    expect(hidden).not.toContain("https://example.com/docs");
  });

  it("hides the backslash of an escaped character and keeps the character", () => {
    const doc = "Vec\\<T\\> and \\`tick\\` and 2 \\* 3\ntext";
    expect(hiddenText(doc)).toEqual(["\\", "\\", "\\", "\\", "\\"]);
  });

  it("shows the backslash again on the line being edited", () => {
    const doc = "Vec\\<T\\>\ntext";
    expect(hiddenText(doc, 2)).toEqual([]);
  });

  it("hides wikilink brackets", () => {
    const doc = "go to [[Other Note]] now\nnext";
    const hidden = hiddenText(doc);
    expect(hidden).toContain("[[");
    expect(hidden).toContain("]]");
  });

  it("shows alias only for aliased wikilinks", () => {
    const doc = "go to [[Target|Alias]] now\nnext";
    const hidden = hiddenText(doc).join("");
    expect(hidden).toContain("Target");
    expect(hidden).not.toContain("Alias");
  });

  it("renders task markers as checkbox widgets", () => {
    const doc = "- [ ] todo\n- [x] done\nnext";
    const ws = widgets(doc, doc.length);
    // 2 checkboxes (bullet marks for task items are hidden, not widgets)
    expect(ws.length).toBe(2);
  });

  it("renders plain bullets as bullet widgets", () => {
    const doc = "- item one\n- item two\nnext";
    expect(widgets(doc).length).toBe(2);
  });

  it("reveals syntax on the active line", () => {
    const doc = "# Title\ntext";
    // Cursor on line 1 -> nothing hidden there
    expect(hiddenText(doc, 2)).not.toContain("# ");
  });

  it("keeps other lines formatted while one line is active", () => {
    const doc = "# One\n\n**bold** line\n";
    // Cursor on the bold line: heading still hidden, bold marks revealed
    const hidden = hiddenText(doc, doc.indexOf("bold"));
    expect(hidden).toContain("# ");
    expect(hidden.filter((h) => h === "**")).toHaveLength(0);
  });

  it("hides blockquote marks and adds quote line class", () => {
    const doc = "> quoted text\nnext";
    const state = makeState(doc);
    const decos = computeLivePreviewDecorations(state, 0, doc.length);
    expect(decos.some((r) => r.value.spec.class === "cm-lp-quote")).toBe(true);
    expect(hiddenText(doc)).toContain("> ");
  });

  it("replaces horizontal rules with a widget", () => {
    const doc = "a\n\n---\n\nb";
    expect(widgets(doc, 0).length).toBe(1);
  });

  it("renders an empty task item (no trailing text) as a checkbox", () => {
    // The daily template emits "- [ ]" with nothing after it. The parser
    // produces no TaskMarker for it, so the naive peek-at-"[" bullet hiding
    // left an orphaned raw "[ ]" with no bullet and no checkbox.
    const doc = "- [ ]\nnext";
    const ws = widgets(doc, doc.length);
    expect(ws.length).toBe(1);
    const covered = doc.slice(ws[0].from, ws[0].to);
    expect(covered).toContain("[ ]");
  });

  it("replaces images with an image widget using the resolved src", () => {
    const doc = "![shot](attachments/pic.png)\nnext";
    const ws = widgets(doc, doc.length, (src) => `mock://${src}`);
    expect(ws.length).toBe(1);
    expect(doc.slice(ws[0].from, ws[0].to)).toBe("![shot](attachments/pic.png)");
    expect((ws[0].value.spec.widget as { src?: string }).src).toBe("mock://attachments/pic.png");
  });

  it("leaves image source visible when the src cannot be resolved", () => {
    const doc = "![shot](../outside.png)\nnext";
    expect(widgets(doc, doc.length, () => null).length).toBe(0);
  });

  it("leaves image source visible when no resolver is provided", () => {
    const doc = "![shot](attachments/pic.png)\nnext";
    expect(widgets(doc, doc.length).length).toBe(0);
  });

  it("reveals image source on the active line", () => {
    const doc = "![shot](attachments/pic.png)\nnext";
    expect(widgets(doc, 2, (src) => `mock://${src}`).length).toBe(0);
  });

  it("hides fenced code marks on inactive lines and styles the block", () => {
    const doc = "```js\nlet x = 1\n```\nend";
    const state = makeState(doc); // cursor on "end"
    const decos = computeLivePreviewDecorations(state, 0, doc.length);
    const hidden = decos
      .filter((r) => !(r.value.spec as { widget?: unknown }).widget && r.value.spec.class === undefined)
      .map((r) => doc.slice(r.from, r.to));
    expect(hidden).toContain("```js");
    expect(hidden).toContain("```");
    expect(decos.filter((r) => r.value.spec.class === "cm-lp-code").length).toBe(3);
  });

  it("reveals fence marks while the cursor is inside the code block", () => {
    const doc = "```js\nlet x = 1\n```\nend";
    // Cursor on the fence line itself
    expect(hiddenText(doc, 1).filter((h) => h.startsWith("```"))).toHaveLength(1);
    // Cursor on the code line: both fences stay hidden (only active line reveals)
    expect(hiddenText(doc, doc.indexOf("let")).filter((h) => h.startsWith("```"))).toHaveLength(2);
  });

  it("suppresses active-line reveal when the editor is unfocused", () => {
    // On file open the cursor sits on line 1 (usually the H1) but the editor
    // has no focus — the note should render fully, not show "# " raw.
    const doc = "# Title\ntext";
    const state = makeState(doc, 2); // cursor ON the heading line
    const decos = computeLivePreviewDecorations(state, 0, doc.length, { focused: false });
    const hidden = decos
      .filter((r) => !(r.value.spec as { widget?: unknown }).widget && r.value.spec.class === undefined)
      .map((r) => doc.slice(r.from, r.to));
    expect(hidden).toContain("# ");
  });

  it("styles frontmatter as metadata instead of rendering it as markdown", () => {
    // "---\nkey: value\n---" would otherwise parse as a setext heading plus
    // horizontal rules — giant bold frontmatter in every transcription note.
    const doc = "---\ntranscription: true\n---\n\n# Title\nbody";
    const state = makeState(doc); // cursor at end, frontmatter inactive
    const decos = computeLivePreviewDecorations(state, 0, doc.length);
    const fmLines = decos.filter((r) => r.value.spec.class === "cm-lp-frontmatter");
    expect(fmLines.length).toBe(3);
    // No hr widgets or other replacements inside the frontmatter block
    const fmEnd = doc.indexOf("\n---") + 4;
    expect(
      decos.some((r) => r.from < fmEnd && r.value.spec.class !== "cm-lp-frontmatter"),
    ).toBe(false);
    // The real heading after the block still renders
    const hidden = decos
      .filter((r) => !(r.value.spec as { widget?: unknown }).widget && r.value.spec.class === undefined)
      .map((r) => doc.slice(r.from, r.to));
    expect(hidden).toContain("# ");
  });

  it("returns sorted, non-crashing ranges for a complex document", () => {
    const doc = [
      "# Big",
      "",
      "**bold** *em* `code` ~~strike~~ [l](http://a.b) [[W]]",
      "",
      "- [ ] task",
      "- bullet",
      "",
      "> quote",
      "",
      "---",
    ].join("\n");
    const decos = computeLivePreviewDecorations(makeState(doc), 0, doc.length);
    expect(decos.length).toBeGreaterThan(10);
    for (let i = 1; i < decos.length; i++) {
      expect(decos[i].from).toBeGreaterThanOrEqual(decos[i - 1].from);
    }
  });
});
