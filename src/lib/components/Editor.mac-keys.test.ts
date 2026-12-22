// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";

// CodeMirror (and the w3c-keyname package it reads key names with) decide
// "this is a Mac" ONCE, from navigator.platform, when their modules are first
// evaluated. jsdom reports "", so under test the Mac-only bindings (Ctrl-d,
// Ctrl-k, …) are normally absent. vi.hoisted runs before this file's imports
// are evaluated, and Vitest gives every test file its own module registry, so
// in this file, and only this file, CodeMirror loads the way it does on macOS.
// The first test below proves that this worked; without it, the "text is
// unchanged" assertions would pass for the wrong reason.
vi.hoisted(() => {
  Object.defineProperty(globalThis.navigator, "platform", {
    value: "MacIntel",
    configurable: true,
  });
});

import { mount, unmount, flushSync, tick } from "svelte";
import { EditorView, keymap } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { defaultKeymap } from "@codemirror/commands";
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
/** Cursor between "first" and " line", so there is text on both sides of it. */
const CURSOR = 5;

/** Legacy keyCode: CodeMirror resolves Shift+letter combinations through it. */
function keyCodeOf(key: string): number {
  return key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0;
}

/** Dispatch a keydown the way the browser does: on the focused editor, bubbling up to window. */
function press(view: EditorView, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    keyCode: keyCodeOf(init.key ?? ""),
    ...init,
  });
  view.contentDOM.dispatchEvent(event);
  return event;
}

describe("test harness", () => {
  it("runs CodeMirror with its Mac keymap (bare defaultKeymap: Ctrl+D deletes forward)", () => {
    const view = new EditorView({
      state: EditorState.create({ doc: "abc", extensions: [keymap.of(defaultKeymap)] }),
      parent: document.body,
    });
    press(view, { key: "d", ctrlKey: true });
    expect(view.state.doc.toString()).toBe("bc");
    view.destroy();
  });
});

describe("Editor on macOS: app shortcuts pressed with Ctrl (#97)", () => {
  let target: HTMLElement;
  let app: ReturnType<typeof mount> | undefined;
  let windowKeys: KeyboardEvent[] = [];
  const onWindowKey = (e: KeyboardEvent) => windowKeys.push(e);

  /** Mount the Editor the way EditorPane does and put the cursor mid-line. */
  async function openEditor(livePreview = false) {
    target = document.createElement("div");
    document.body.appendChild(target);
    const onchange = vi.fn();
    app = mount(Editor, {
      target,
      props: {
        content: DOC,
        livePreview,
        onchange,
        onselectionchange: () => {},
      },
    });
    flushSync();
    await tick();
    const view = EditorView.findFromDOM(target.querySelector(".cm-editor") as HTMLElement)!;
    view.dispatch({ selection: { anchor: CURSOR } });
    windowKeys = [];
    window.addEventListener("keydown", onWindowKey);
    return { view, onchange };
  }

  afterEach(async () => {
    window.removeEventListener("keydown", onWindowKey);
    if (app) await unmount(app);
    app = undefined;
    target?.remove();
  });

  // The app's own shortcuts are window listeners that accept Ctrl or Cmd
  // (App.svelte, EditorPane.svelte). Each key below also has a Mac-only
  // CodeMirror binding that would run first and change the note.
  const textChanging = [
    { name: "Ctrl+D (daily note; CodeMirror: delete next character)", key: "d" },
    { name: "Ctrl+K (command palette; CodeMirror: delete to end of line)", key: "k" },
  ];

  for (const { name, key } of textChanging) {
    for (const livePreview of [false, true]) {
      it(`${name} leaves the note's text alone${livePreview ? " in preview mode" : ""}`, async () => {
        const { view, onchange } = await openEditor(livePreview);

        const event = press(view, { key, ctrlKey: true });

        expect(view.state.doc.toString()).toBe(DOC);
        expect(onchange).not.toHaveBeenCalled(); // nothing for auto-save to write
        expect(view.state.selection.main.head).toBe(CURSOR);
        // The app's window listener must still get the key, or the shortcut is dead.
        expect(windowKeys).toHaveLength(1);
        expect(windowKeys[0]).toBe(event);
        // …and the browser's own Mac text binding for the key must not run either.
        expect(event.defaultPrevented).toBe(true);
      });
    }
  }

  const selectionChanging = [
    { name: "Ctrl+Shift+F (search notes; CodeMirror: extend selection right)", key: "F" },
    { name: "Ctrl+Shift+E (cycle view mode; CodeMirror: select to end of line)", key: "E" },
  ];

  for (const { name, key } of selectionChanging) {
    it(`${name} leaves the selection alone`, async () => {
      const { view, onchange } = await openEditor();

      const event = press(view, { key, ctrlKey: true, shiftKey: true });

      // A selection grown behind the search box or a mode switch is replaced
      // by the next character typed.
      expect(view.state.selection.main.empty).toBe(true);
      expect(view.state.selection.main.head).toBe(CURSOR);
      expect(view.state.doc.toString()).toBe(DOC);
      expect(onchange).not.toHaveBeenCalled();
      expect(windowKeys).toHaveLength(1);
      expect(windowKeys[0]).toBe(event);
    });
  }

  // #137: with ⌘ held, macOS reports the letter without Shift applied, so
  // ⌘Shift+F arrives as key "f" (CodeMirror works the real key out from
  // keyCode). The app's window shortcuts answer to these now; the editor must
  // still leave the note alone when they are pressed in it.
  const cmdShift = [
    { name: "⌘Shift+F (search notes)", key: "f" },
    { name: "⌘Shift+E (cycle view mode)", key: "e" },
  ];

  for (const { name, key } of cmdShift) {
    it(`${name}, arriving in lower case, leaves the text and selection alone`, async () => {
      const { view, onchange } = await openEditor();

      const event = press(view, { key, metaKey: true, shiftKey: true });

      expect(view.state.doc.toString()).toBe(DOC);
      expect(onchange).not.toHaveBeenCalled();
      expect(view.state.selection.main.empty).toBe(true);
      expect(view.state.selection.main.head).toBe(CURSOR);
      // The app's window listener must still get the key, or the shortcut is dead.
      expect(windowKeys).toHaveLength(1);
      expect(windowKeys[0]).toBe(event);
    });
  }

  // #101, second case: ⌘Shift+G is CodeMirror's "find previous", which opens
  // the find bar when nothing has been searched for yet. The bar opened behind
  // the graph, took the keyboard focus and showed through at the bottom.
  it("⌘Shift+G (graph), arriving in lower case, does not open the editor's find bar", async () => {
    const { view, onchange } = await openEditor();

    const event = press(view, { key: "g", metaKey: true, shiftKey: true });

    expect(target.querySelector(".cm-search")).toBeNull();
    expect(view.state.doc.toString()).toBe(DOC);
    expect(onchange).not.toHaveBeenCalled();
    expect(view.state.selection.main.head).toBe(CURSOR);
    // The app's window listener must still get the key, or the shortcut is dead.
    expect(windowKeys).toHaveLength(1);
    expect(windowKeys[0]).toBe(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("⌘F and ⌘G still open the editor's find bar", async () => {
    const { view } = await openEditor();

    press(view, { key: "f", metaKey: true });
    expect(target.querySelector(".cm-search")).not.toBeNull();

    press(view, { key: "Escape" });
    expect(target.querySelector(".cm-search")).toBeNull();

    press(view, { key: "g", metaKey: true }); // find next: opens the bar when there is no search yet
    expect(target.querySelector(".cm-search")).not.toBeNull();
  });

  it("Cmd+D and Cmd+K leave the note's text alone", async () => {
    const { view, onchange } = await openEditor();

    press(view, { key: "d", metaKey: true });
    press(view, { key: "k", metaKey: true });

    expect(view.state.doc.toString()).toBe(DOC);
    expect(onchange).not.toHaveBeenCalled();
    expect(windowKeys).toHaveLength(2);
  });

  it("keeps the Mac text-editing keys that are not app shortcuts", async () => {
    const { view } = await openEditor();

    press(view, { key: "h", ctrlKey: true }); // delete the character before the cursor
    expect(view.state.doc.toString()).toBe("firs line\nsecond line");

    press(view, { key: "e", ctrlKey: true }); // to the end of the line
    expect(view.state.selection.main.head).toBe("firs line".length);

    press(view, { key: "a", ctrlKey: true }); // to the start of the line
    expect(view.state.selection.main.head).toBe(0);

    press(view, { key: "f", ctrlKey: true }); // one character right
    expect(view.state.selection.main.head).toBe(1);
  });
});
