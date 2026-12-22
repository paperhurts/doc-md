// @vitest-environment jsdom
import { describe, it, expect, beforeAll, vi } from "vitest";
import { mount, unmount, flushSync, tick } from "svelte";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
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

function editorText(target: HTMLElement): string {
  return (target.querySelector(".cm-content") as HTMLElement).textContent ?? "";
}

describe("Editor view-mode switching", () => {
  it("keeps edits (content prop updates) when livePreview toggles", async () => {
    // Regression: the creation $effect used to track `livePreview`, so a mode
    // switch destroyed the view and rebuilt it from the content the file was
    // FIRST opened with — silently reverting every edit made since. The next
    // keystroke then wrote the stale text back into the store: data loss.
    const target = document.createElement("div");
    document.body.appendChild(target);
    const props = $state({ content: "hello", livePreview: false });
    const app = mount(Editor, { target, props });
    flushSync();
    await tick();
    expect(editorText(target)).toContain("hello");

    // Simulate an edit arriving via the content prop (store round-trip)
    props.content = "hello EDITED";
    flushSync();
    await tick();
    expect(editorText(target)).toContain("EDITED");

    // Mode switch must not recreate the editor from the original content
    props.livePreview = true;
    flushSync();
    await tick();
    expect(editorText(target)).toContain("EDITED");

    props.livePreview = false;
    flushSync();
    await tick();
    expect(editorText(target)).toContain("EDITED");

    await unmount(app);
    target.remove();
  });
});

describe("Editor external content and undo (#91)", () => {
  // The content prop changing from outside (FS-watcher refresh, transcript
  // append) is not something the user typed. It used to go into CodeMirror's
  // undo history like any edit, so Undo reverted it and reported the OLD text
  // through onchange — which the parent stores and auto-saves over the file.
  async function mountEditor(initial: string) {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const changes: string[] = [];
    // Like the real parent (EditorPane -> store -> prop), feed every reported
    // change straight back in as the content prop
    const props = $state({
      content: initial,
      onchange: (text: string) => {
        changes.push(text);
        props.content = text;
      },
    });
    const app = mount(Editor, { target, props });
    flushSync();
    await tick();
    const view = EditorView.findFromDOM(target)!;
    const settle = async () => {
      flushSync();
      await tick();
    };
    const cleanup = async () => {
      await unmount(app);
      target.remove();
    };
    return { props, changes, view, settle, cleanup };
  }

  it("undo does not revert an external content change", async () => {
    const { props, changes, view, settle, cleanup } = await mountEditor("on disk v1");

    props.content = "on disk v2 (changed by another program)";
    await settle();
    expect(view.state.doc.toString()).toBe("on disk v2 (changed by another program)");

    undo(view);
    await settle();

    expect(view.state.doc.toString()).toBe("on disk v2 (changed by another program)");
    expect(changes).toEqual([]);
    await cleanup();
  });

  it("undo after an external change still undoes the user's own edit, and only that", async () => {
    const { props, changes, view, settle, cleanup } = await mountEditor("line one\n");

    // The user types at the start...
    view.dispatch({ changes: { from: 0, insert: "TYPED " }, userEvent: "input.type" });
    await settle();
    expect(changes).toEqual(["TYPED line one\n"]);

    // ...then a transcript line is appended from outside
    props.content = "TYPED line one\n[me] appended\n";
    await settle();

    undo(view);
    await settle();

    // The typing is gone, the appended line stays
    expect(view.state.doc.toString()).toBe("line one\n[me] appended\n");
    expect(changes).toEqual(["TYPED line one\n", "line one\n[me] appended\n"]);
    await cleanup();
  });
});

describe("Editor save shortcut (#137)", () => {
  async function mountEditor() {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const onsave = vi.fn();
    const app = mount(Editor, { target, props: { content: "hello", onsave } });
    flushSync();
    await tick();
    const view = EditorView.findFromDOM(target)!;
    /** A key typed in the editor, bubbling like a real one. */
    const press = (init: KeyboardEventInit) =>
      view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    const cleanup = async () => {
      await unmount(app);
      target.remove();
    };
    return { onsave, press, cleanup };
  }

  it("Ctrl+S and ⌘S save", async () => {
    const { onsave, press, cleanup } = await mountEditor();
    press({ key: "s", ctrlKey: true });
    press({ key: "s", metaKey: true });
    expect(onsave).toHaveBeenCalledTimes(2);
    await cleanup();
  });

  it("Ctrl+S saves with Caps Lock on, when the key arrives as S", async () => {
    const { onsave, press, cleanup } = await mountEditor();
    press({ key: "S", ctrlKey: true });
    expect(onsave).toHaveBeenCalledTimes(1);
    await cleanup();
  });

  it("Shift+S with Ctrl or ⌘ (strikethrough) is not Save", async () => {
    const { onsave, press, cleanup } = await mountEditor();
    press({ key: "S", ctrlKey: true, shiftKey: true }); // Windows, Linux, and Control on a Mac
    press({ key: "s", metaKey: true, shiftKey: true }); // ⌘Shift+S as macOS sends it
    expect(onsave).not.toHaveBeenCalled();
    await cleanup();
  });
});
