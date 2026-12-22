// @vitest-environment jsdom
// rememberFocus(): what an overlay calls as it opens, to get focus handed back
// when it closes (#129, #131). The overlays themselves are tested in
// components/overlayFocus.svelte.test.ts; this file covers the rules.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import { tick } from "svelte";
import { EditorView } from "@codemirror/view";
import { rememberFocus } from "./focusReturn";

// CodeMirror needs layout APIs jsdom doesn't implement
beforeAll(() => {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => ({ length: 0, item: () => null }) as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () =>
      ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }) as DOMRect;
  }
});

let added: Element[] = [];
const views: EditorView[] = [];

function add<K extends keyof HTMLElementTagNameMap>(tag: K, parent: Element = document.body) {
  const el = document.createElement(tag);
  parent.appendChild(el);
  added.push(el);
  return el;
}

/** An overlay: a box with a text box of its own, as the palette and search have. */
function overlay() {
  const box = add("div");
  const input = add("input", box);
  return { box, input };
}

function editor(doc: string, cursor: number) {
  const view = new EditorView({ doc, parent: add("div") });
  view.dispatch({ selection: { anchor: cursor } });
  views.push(view);
  return view;
}

let note: HTMLTextAreaElement;

beforeEach(() => {
  note = add("textarea");
  note.focus();
});

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  for (const el of added) el.remove();
  added = [];
  (document.activeElement as HTMLElement | null)?.blur();
});

describe("rememberFocus", () => {
  it("gives focus back to the element that had it", () => {
    const { box, input } = overlay();
    const giveBack = rememberFocus();
    input.focus();

    box.remove(); // the overlay closes: its text box goes, and focus with it
    giveBack(box);

    expect(document.activeElement).toBe(note);
  });

  it("gives focus back when the overlay is still in the page and holds focus", () => {
    const { box, input } = overlay();
    const giveBack = rememberFocus();
    input.focus();

    giveBack(box);

    expect(document.activeElement).toBe(note);
  });

  it("does nothing when nothing had focus", () => {
    note.blur();
    const { box, input } = overlay();
    const giveBack = rememberFocus();
    input.focus();
    box.remove();

    giveBack(box);

    expect(document.activeElement).toBe(document.body);
  });

  it("leaves focus alone when it has moved on to something outside the overlay", () => {
    const { box, input } = overlay();
    const elsewhere = add("input");
    const giveBack = rememberFocus();
    input.focus();
    elsewhere.focus();
    box.remove();

    giveBack(box);

    expect(document.activeElement).toBe(elsewhere);
  });

  it("does nothing when the element that had focus is gone", () => {
    const { box, input } = overlay();
    const giveBack = rememberFocus();
    input.focus();
    note.remove();
    box.remove();

    expect(() => giveBack(box)).not.toThrow();
    expect(document.activeElement).toBe(document.body);
  });

  it("gives focus back once, however often it is asked", () => {
    const { box, input } = overlay();
    const elsewhere = add("input");
    const giveBack = rememberFocus();
    input.focus();
    box.remove();
    giveBack(box);
    expect(document.activeElement).toBe(note);

    elsewhere.blur();
    note.blur();
    giveBack(box);

    expect(document.activeElement).toBe(document.body);
  });

  // The palette's "Search notes": the palette closes and search opens in one
  // update. Which of the two is told first depends on where they sit in the
  // page, so both orders have to end in the note.
  describe("one overlay opening another", () => {
    it("the second opens before the first is told it closed", () => {
      const first = overlay();
      const closeFirst = rememberFocus();
      first.input.focus();

      first.box.remove(); // gone from the page; focus is on nothing
      const second = overlay();
      const closeSecond = rememberFocus(); // nothing has focus: takes over what the first remembered
      closeFirst(first.box);
      second.input.focus();
      expect(document.activeElement).toBe(second.input);

      second.box.remove();
      closeSecond(second.box);

      expect(document.activeElement).toBe(note);
    });

    it("the first is told it closed before the second opens", () => {
      const first = overlay();
      const closeFirst = rememberFocus();
      first.input.focus();

      first.box.remove();
      closeFirst(first.box); // focus is back in the note
      const second = overlay();
      const closeSecond = rememberFocus();
      second.input.focus();

      second.box.remove();
      closeSecond(second.box);

      expect(document.activeElement).toBe(note);
    });

    it("an overlay that focuses itself at once is not robbed by the one that opened it", () => {
      const first = overlay();
      const closeFirst = rememberFocus();
      first.input.focus();

      first.box.remove();
      const second = overlay();
      const closeSecond = rememberFocus();
      second.input.focus(); // Settings and the graph focus themselves as they open
      closeFirst(first.box);

      expect(document.activeElement).toBe(second.input);
      second.box.remove();
      closeSecond(second.box);
      expect(document.activeElement).toBe(note);
    });
  });

  it("a dialog over an open overlay gives focus back to the overlay, which gives it back to the note", () => {
    const palette = overlay();
    const closePalette = rememberFocus();
    palette.input.focus();

    const dialog = overlay();
    const closeDialog = rememberFocus();
    dialog.input.focus();
    dialog.box.remove();
    closeDialog(dialog.box);
    expect(document.activeElement).toBe(palette.input);

    palette.box.remove();
    closePalette(palette.box);
    expect(document.activeElement).toBe(note);
  });

  // "Takes over what the first remembered" must not outlive the overlays: an
  // overlay opened later, with focus on nothing, has nothing to give back.
  it("does not hand an old focus to an overlay opened later with nothing focused", () => {
    const first = overlay();
    const closeFirst = rememberFocus();
    first.input.focus();
    first.box.remove();
    closeFirst(first.box);
    expect(document.activeElement).toBe(note);

    note.blur(); // a click on empty space
    const second = overlay();
    const closeSecond = rememberFocus();
    second.input.focus();
    second.box.remove();
    closeSecond(second.box);

    expect(document.activeElement).toBe(document.body);
  });

  describe("a CodeMirror editor", () => {
    it("is focused through the editor, cursor where it was", () => {
      const view = editor("hello world", 5);
      view.focus();
      const { box, input } = overlay();
      const giveBack = rememberFocus();
      input.focus();
      box.remove();

      giveBack(box);

      expect(document.activeElement).toBe(view.contentDOM);
      expect(view.state.selection.main.head).toBe(5);
    });

    // "Open file…" on a note that is already open in a tab: the editor that
    // had focus is replaced in the same update that closes the palette.
    it("replaced by another note's editor while the overlay was up: the new one gets focus", async () => {
      const old = editor("old note", 3);
      old.focus();
      const { box, input } = overlay();
      const giveBack = rememberFocus();
      input.focus();

      old.destroy(); // takes its DOM out of the page
      const incoming = editor("new note", 0);
      box.remove();
      giveBack(box);
      await tick();

      expect(document.activeElement).toBe(incoming.contentDOM);
    });

    it("replaced, but something else has focus by then: left alone", async () => {
      const old = editor("old note", 3);
      old.focus();
      const { box, input } = overlay();
      const elsewhere = add("input");
      const giveBack = rememberFocus();
      input.focus();

      old.destroy();
      editor("new note", 0);
      box.remove();
      giveBack(box);
      elsewhere.focus(); // a dialog the command opened
      await tick();

      expect(document.activeElement).toBe(elsewhere);
    });

    it("gone, with no note showing now: nothing happens", async () => {
      const old = editor("old note", 3);
      old.focus();
      const { box, input } = overlay();
      const giveBack = rememberFocus();
      input.focus();

      old.destroy();
      box.remove();
      giveBack(box);
      await tick();

      expect(document.activeElement).toBe(document.body);
    });
  });
});
