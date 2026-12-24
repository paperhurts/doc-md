// @vitest-environment jsdom
// App shortcuts pressed with the cursor in a note, on every platform (#101).
// The app's shortcuts are window listeners; the editor sees the key first and
// used to run CodeMirror's own binding for it as well: Ctrl+D selected the
// word under the cursor before the daily note opened, and Ctrl+Shift+G opened
// the editor's find box behind the graph. (jsdom is not a Mac, so "Mod" is
// Ctrl here; the Mac-only Ctrl keys are Editor.mac-keys.test.ts.)
import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { mount, unmount, flushSync, tick } from "svelte";
import { EditorView } from "@codemirror/view";
import Editor from "./Editor.svelte";

// CodeMirror needs layout APIs jsdom doesn't implement
beforeAll(() => {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => ({ length: 0, item: () => null }) as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () =>
      ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }) as DOMRect;
  }
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as Record<string, unknown>).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

const DOC = "first line\nsecond line";
/** Inside the word "first", so "select next occurrence" has a word to select. */
const CURSOR = 3;

let target: HTMLElement;
let app: ReturnType<typeof mount> | undefined;
let windowKeys: KeyboardEvent[] = [];
const onWindowKey = (e: KeyboardEvent) => windowKeys.push(e);

/** Mount the Editor the way EditorPane does and put the cursor in a word. */
async function openEditor() {
  target = document.createElement("div");
  document.body.appendChild(target);
  const onchange = vi.fn();
  app = mount(Editor, {
    target,
    props: { content: DOC, livePreview: false, onchange, onselectionchange: () => {} },
  });
  flushSync();
  await tick();
  const view = EditorView.findFromDOM(target.querySelector(".cm-editor") as HTMLElement)!;
  view.dispatch({ selection: { anchor: CURSOR } });
  windowKeys = [];
  window.addEventListener("keydown", onWindowKey);
  return { view, onchange };
}

/** A keydown the way the browser sends it: on the focused editor, bubbling up to window. */
function press(view: EditorView, init: KeyboardEventInit): KeyboardEvent {
  const key = init.key ?? "";
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    // Legacy keyCode: CodeMirror resolves Shift+letter combinations through it.
    keyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0,
    ...init,
  });
  view.contentDOM.dispatchEvent(event);
  return event;
}

const findPanel = () => target.querySelector(".cm-search");

afterEach(async () => {
  window.removeEventListener("keydown", onWindowKey);
  if (app) await unmount(app);
  app = undefined;
  target?.remove();
});

describe("Editor: app shortcuts that CodeMirror also binds (#101)", () => {
  it("Ctrl+D (daily note) leaves the selection as it was", async () => {
    const { view, onchange } = await openEditor();

    const event = press(view, { key: "d", ctrlKey: true });

    // CodeMirror's Mod-d selects the word under the cursor; the selection was
    // then carried into the daily note, where the next key replaced it.
    expect(view.state.selection.main.empty).toBe(true);
    expect(view.state.selection.main.head).toBe(CURSOR);
    expect(view.state.doc.toString()).toBe(DOC);
    expect(onchange).not.toHaveBeenCalled();
    // The app's window listener must still get the key, or the shortcut is dead.
    expect(windowKeys).toEqual([event]);
  });

  it("Ctrl+Shift+G (graph view) does not open the editor's find box", async () => {
    const { view } = await openEditor();

    const event = press(view, { key: "G", ctrlKey: true, shiftKey: true });

    expect(findPanel()).toBeNull();
    expect(windowKeys).toEqual([event]);
  });

  it("Ctrl+F still opens the editor's find box", async () => {
    const { view } = await openEditor();

    press(view, { key: "f", ctrlKey: true });

    expect(findPanel()).not.toBeNull();
  });

  it("Ctrl+G (find next) is still the editor's", async () => {
    const { view } = await openEditor();

    press(view, { key: "g", ctrlKey: true });

    expect(findPanel()).not.toBeNull(); // no search yet: find next opens the box
  });
});

describe("Editor: undo and redo", () => {
  // CodeMirror has Ctrl+Shift+Z on Linux only, and ⌘Shift+Z on a Mac; on
  // Windows it did nothing. (jsdom is neither, so it stands for Windows here.)
  it.each([
    ["Ctrl+Y", { key: "y", ctrlKey: true }],
    ["Ctrl+Shift+Z", { key: "Z", ctrlKey: true, shiftKey: true }],
    ["Ctrl+Shift+Z with Caps Lock on", { key: "z", ctrlKey: true, shiftKey: true }],
  ])("%s brings back what Ctrl+Z took away (#258)", async (_, redo) => {
    const { view } = await openEditor();
    view.dispatch({ changes: { from: 0, insert: "typed " }, userEvent: "input.type" });

    press(view, { key: "z", ctrlKey: true });
    expect(view.state.doc.toString()).toBe(DOC);

    const event = press(view, redo);
    expect(view.state.doc.toString()).toBe("typed " + DOC);
    expect(event.defaultPrevented).toBe(true);
  });
});
