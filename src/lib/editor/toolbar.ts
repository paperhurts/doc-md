/**
 * Floating formatting toolbar: selection tracking, format commands, keyboard shortcuts.
 */

import { ViewPlugin, type ViewUpdate, EditorView } from "@codemirror/view";
import { keymap } from "@codemirror/view";
import { Prec, type Extension } from "@codemirror/state";
import { undo, redo } from "@codemirror/commands";
import { startCompletion } from "@codemirror/autocomplete";

const MOD = typeof navigator !== "undefined" && /Mac/.test(navigator.platform) ? "⌘" : "Ctrl+";

export interface SelectionInfo {
  show: boolean;
  x: number;
  y: number;
  selectedText: string;
  from: number;
  to: number;
}

export type FormatAction =
  | "bold" | "italic" | "strikethrough" | "code"
  | "heading" | "link" | "wikilink"
  | "bullet" | "checkbox" | "blockquote";

export const FORMAT_BUTTONS: {
  action: FormatAction;
  label: string;
  shortcut?: string;
  group: number;
}[] = [
  { action: "bold", label: "B", shortcut: `${MOD}B`, group: 0 },
  { action: "italic", label: "I", shortcut: `${MOD}I`, group: 0 },
  { action: "strikethrough", label: "S", shortcut: `${MOD}Shift+S`, group: 0 },
  { action: "code", label: "`", shortcut: `${MOD}E`, group: 0 },
  { action: "heading", label: "H", shortcut: `${MOD}Shift+H`, group: 1 },
  { action: "link", label: "Link", shortcut: `${MOD}K`, group: 2 },
  { action: "wikilink", label: "[[]]", shortcut: `${MOD}Shift+W`, group: 2 },
  { action: "bullet", label: "•", group: 3 },
  { action: "checkbox", label: "☑", group: 3 },
  { action: "blockquote", label: ">", group: 3 },
];

/**
 * Everything a toolbar button can ask of the editor: the formatting actions,
 * plus what the phone's keyboard toolbar adds (there is no Ctrl+Z on a
 * touch keyboard, and `[[` / `#` are two keyboard layers away).
 * - `link-note`: insert `[[]]` and open the note-name suggestions
 * - `tag`: insert `#`
 * - `blur`: drop focus, which puts the on-screen keyboard away
 */
export type EditorCommand = FormatAction | "undo" | "redo" | "link-note" | "tag" | "blur";

/** Run a toolbar command against the editor. */
export function runEditorCommand(view: EditorView, command: EditorCommand): void {
  switch (command) {
    case "undo":
      undo(view);
      view.focus();
      break;
    case "redo":
      redo(view);
      view.focus();
      break;
    case "link-note":
      applyFormat(view, "wikilink");
      // Suggestions normally open on typed input; a button press is not that
      startCompletion(view);
      break;
    case "tag": {
      const { from, to } = view.state.selection.main;
      view.dispatch({ changes: { from, to, insert: "#" }, selection: { anchor: from + 1 } });
      view.focus();
      break;
    }
    case "blur":
      view.contentDOM.blur();
      break;
    default:
      applyFormat(view, command);
  }
}

/**
 * Where a block of markdown (an image link, #75) goes when it replaces the
 * selection `from`..`to` in `doc`: on a line of its own, with the cursor on
 * the line below it.
 *
 * - Text before the cursor on its line stays above the block, text after it
 *   goes below: a line break is added on each side that needs one.
 * - Blanks alone on either side are dropped with the selection. Left in
 *   place, an indent in front of the block would turn it into a code block.
 *
 * Pure, so the rules can be tested without an editor. `doc` uses "\n" line
 * breaks, as a CodeMirror document does.
 */
export function blockInsertion(
  doc: string,
  from: number,
  to: number,
  block: string,
): { from: number; to: number; insert: string; cursor: number } {
  from = Math.max(0, Math.min(from, doc.length));
  to = Math.max(from, Math.min(to, doc.length));
  const lineStart = doc.lastIndexOf("\n", from - 1) + 1;
  const nextBreak = doc.indexOf("\n", to);
  const lineEnd = nextBreak === -1 ? doc.length : nextBreak;

  const before = doc.slice(lineStart, from);
  const after = doc.slice(to, lineEnd);
  const textBefore = before.trim() !== "";
  if (!textBefore) from = lineStart;
  if (after.trim() === "") to = lineEnd;

  const insert = `${textBefore ? "\n" : ""}${block}\n`;
  return { from, to, insert, cursor: from + insert.length };
}

/** Put a block of markdown on its own line at the cursor (see `blockInsertion`). */
export function insertBlock(view: EditorView, block: string): void {
  const { from, to } = view.state.selection.main;
  const change = blockInsertion(view.state.doc.toString(), from, to, block);
  view.dispatch({
    changes: { from: change.from, to: change.to, insert: change.insert },
    selection: { anchor: change.cursor },
    scrollIntoView: true,
    userEvent: "input",
  });
}

/** Apply a markdown formatting action to the current selection. */
export function applyFormat(view: EditorView, action: FormatAction): void {
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to);
  const doc = view.state.doc;

  switch (action) {
    case "bold":
      toggleInlineWrap(view, from, to, selected, "**");
      break;
    case "italic":
      toggleInlineWrap(view, from, to, selected, "_");
      break;
    case "strikethrough":
      toggleInlineWrap(view, from, to, selected, "~~");
      break;
    case "code":
      toggleInlineWrap(view, from, to, selected, "`");
      break;
    case "heading":
      cycleHeading(view, from);
      break;
    case "link": {
      const insert = selected ? `[${selected}]()` : `[link]()`;
      const cursorPos = from + (selected ? selected.length : 4) + 3;
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: cursorPos },
      });
      break;
    }
    case "wikilink": {
      const insert = `[[${selected || ""}]]`;
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + 2 + (selected ? selected.length : 0) },
      });
      break;
    }
    case "bullet":
      toggleLinePrefix(view, from, "- ");
      break;
    case "checkbox":
      toggleLinePrefix(view, from, "- [ ] ");
      break;
    case "blockquote":
      toggleLinePrefix(view, from, "> ");
      break;
  }

  view.focus();
}

function toggleInlineWrap(
  view: EditorView, from: number, to: number, selected: string, marker: string,
): void {
  const len = marker.length;
  const doc = view.state.doc;

  // Check if markers are outside the selection
  const before = view.state.sliceDoc(Math.max(0, from - len), from);
  const after = view.state.sliceDoc(to, Math.min(doc.length, to + len));
  if (before === marker && after === marker) {
    // Unwrap: remove markers around selection
    view.dispatch({
      changes: [
        { from: from - len, to: from, insert: "" },
        { from: to, to: to + len, insert: "" },
      ],
      selection: { anchor: from - len, head: to - len },
    });
    return;
  }

  // Check if selection itself contains markers
  if (selected.startsWith(marker) && selected.endsWith(marker) && selected.length >= len * 2) {
    const inner = selected.slice(len, -len);
    view.dispatch({
      changes: { from, to, insert: inner },
      selection: { anchor: from, head: from + inner.length },
    });
    return;
  }

  // Wrap
  view.dispatch({
    changes: { from, to, insert: `${marker}${selected}${marker}` },
    selection: { anchor: from + len, head: from + len + selected.length },
  });
}

function cycleHeading(view: EditorView, pos: number): void {
  const line = view.state.doc.lineAt(pos);
  const text = line.text;
  const match = text.match(/^(#{1,3}) /);

  let newPrefix: string;
  if (!match) {
    newPrefix = "# ";
  } else if (match[1] === "#") {
    newPrefix = "## ";
  } else if (match[1] === "##") {
    newPrefix = "### ";
  } else {
    newPrefix = "";
  }

  const oldPrefixLen = match ? match[0].length : 0;
  view.dispatch({
    changes: { from: line.from, to: line.from + oldPrefixLen, insert: newPrefix },
  });
}

function toggleLinePrefix(view: EditorView, pos: number, prefix: string): void {
  const line = view.state.doc.lineAt(pos);
  const sel = view.state.selection.main;
  const removing = line.text.startsWith(prefix);
  // A bare cursor is placed explicitly. Left to itself it stays put, which
  // on an empty line means BEFORE the new "- [ ] ", so the next keystroke
  // would land in front of the marker. Selections map through as before.
  const shifted = removing
    ? Math.max(line.from, sel.head - prefix.length)
    : sel.head + prefix.length;
  view.dispatch({
    changes: removing
      ? { from: line.from, to: line.from + prefix.length, insert: "" }
      : { from: line.from, to: line.from, insert: prefix },
    ...(sel.empty ? { selection: { anchor: shifted } } : {}),
  });
}

/** ViewPlugin that tracks selection changes and fires a callback with position info. */
export function createSelectionPlugin(
  cb: (info: SelectionInfo) => void,
): Extension {
  return ViewPlugin.fromClass(
    class {
      constructor(_view: EditorView) {}
      update(update: ViewUpdate) {
        if (!update.selectionSet && !update.docChanged && !update.focusChanged) return;

        const view = update.view;
        if (!view.hasFocus) {
          cb({ show: false, x: 0, y: 0, selectedText: "", from: 0, to: 0 });
          return;
        }

        const { from, to } = view.state.selection.main;
        if (from === to) {
          cb({ show: false, x: 0, y: 0, selectedText: "", from, to });
          return;
        }

        // Defer coordsAtPos to after the update cycle — CM forbids layout reads during update
        requestAnimationFrame(() => {
          try {
            const coordsFrom = view.coordsAtPos(from);
            const coordsTo = view.coordsAtPos(to);
            if (!coordsFrom || !coordsTo) {
              cb({ show: false, x: 0, y: 0, selectedText: "", from, to });
              return;
            }

            const x = (coordsFrom.left + coordsTo.right) / 2;
            const y = Math.min(coordsFrom.top, coordsTo.top);
            const selectedText = view.state.sliceDoc(from, to);

            cb({ show: true, x, y, selectedText, from, to });
          } catch {
            cb({ show: false, x: 0, y: 0, selectedText: "", from: 0, to: 0 });
          }
        });
      }
    },
  );
}

/** Keyboard shortcuts for formatting actions. */
export function createFormattingKeymap(): Extension {
  // Run the app's formatting shortcuts before defaults such as Mod-i (selectParentSyntax).
  return Prec.high(keymap.of([
    { key: "Mod-b", run: (view) => { applyFormat(view, "bold"); return true; } },
    { key: "Mod-i", run: (view) => { applyFormat(view, "italic"); return true; } },
    { key: "Mod-Shift-s", run: (view) => { applyFormat(view, "strikethrough"); return true; } },
    { key: "Mod-e", run: (view) => { applyFormat(view, "code"); return true; } },
    { key: "Mod-Shift-h", run: (view) => { applyFormat(view, "heading"); return true; } },
    { key: "Mod-Shift-w", run: (view) => { applyFormat(view, "wikilink"); return true; } },
  ]));
}
