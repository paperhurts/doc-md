import { afterEach, describe, expect, it } from "vitest";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { createEditorExtensions } from "./setup";
import { applyFormat } from "./toolbar";

let view: EditorView | undefined;
let parent: HTMLElement | undefined;

afterEach(() => {
  view?.destroy();
  parent?.remove();
});

function openEditor() {
  parent = document.createElement("div");
  document.body.appendChild(parent);
  view = new EditorView({
    doc: "Keep running today.",
    selection: { anchor: 5, head: 12 },
    extensions: createEditorExtensions(undefined, undefined, () => {}),
    parent,
  });
  ensureSyntaxTree(view.state, view.state.doc.length, 100);
  return view;
}

describe("editor italic formatting", () => {
  it("uses the italic shortcut to wrap and unwrap the selected word", () => {
    const editor = openEditor();
    const isMac = /Mac/.test(navigator.platform);
    const pressItalic = () => editor.contentDOM.dispatchEvent(new KeyboardEvent("keydown", {
      key: "i", code: "KeyI", bubbles: true, cancelable: true,
      ctrlKey: !isMac, metaKey: isMac,
    }));

    expect(pressItalic()).toBe(false);
    expect(editor.state.doc.toString()).toBe("Keep _running_ today.");
    expect(editor.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to)).toBe("running");
    expect(pressItalic()).toBe(false);
    expect(editor.state.doc.toString()).toBe("Keep running today.");
  });

  it("still applies italic through the formatting action used by the toolbar", () => {
    const editor = openEditor();
    applyFormat(editor, "italic");
    expect(editor.state.doc.toString()).toBe("Keep _running_ today.");
  });
});
