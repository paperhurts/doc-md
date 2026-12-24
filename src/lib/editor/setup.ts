import {
  keymap,
  highlightActiveLine,
  lineNumbers,
  highlightActiveLineGutter,
  EditorView,
  type KeyBinding,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab, redo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { bracketMatching, indentOnInput } from "@codemirror/language";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import type { Extension } from "@codemirror/state";

import { docMdTheme, docMdHighlightStyle } from "./theme";
import { wikilinkPlugin } from "./wikilink";
import { wikilinkAutocomplete } from "./autocomplete";
import { createSelectionPlugin, createFormattingKeymap, type SelectionInfo } from "./toolbar";

/**
 * Keys the editor leaves to the app (#97, #101).
 *
 * The app's shortcuts are `window` keydown listeners that accept Ctrl or Cmd
 * (`handleKeydown` in App.svelte, `handleWindowKeydown` in EditorPane.svelte).
 * The editor sees a key before `window` does and runs its own binding for it
 * first, so without this list one key press does two things:
 *
 * - On a Mac, CodeMirror's `defaultKeymap` binds the Emacs-style Ctrl keys
 *   every Mac text field has. Ctrl+D deleted the next character and THEN
 *   opened the daily note, and auto-save wrote the note with the character
 *   missing. Those entries are `mac:` only, so they exist only where
 *   CodeMirror's Mac bindings do; Windows and Linux are untouched.
 * - On every platform, CodeMirror binds some keys with `Mod` (Ctrl, or Cmd on
 *   a Mac). Mod+D is its "select next occurrence": with the cursor in a
 *   word, the word was selected before the daily note opened. Mod+Shift+G is
 *   its "find previous", which opened the find bar behind the graph view.
 *
 * Each binding here claims one of those keys and does nothing. Returning true
 * stops CodeMirror's own binding and prevents the browser's default; it does
 * not stop the event, so the window listener still runs the shortcut.
 *
 * Must come before `defaultKeymap` and `searchKeymap`. When a window shortcut
 * is added, check it against `emacsStyleKeymap` in @codemirror/commands (Shift
 * variants included) and against the `Mod` bindings of the keymaps below, and
 * add it here if the editor's own binding would get in its way.
 */
const claimForApp = () => true;
export const appShortcutGuard: readonly KeyBinding[] = [
  // Daily note. CodeMirror: delete the next character.
  { mac: "Ctrl-d", run: claimForApp },
  // Command palette. CodeMirror: delete to the end of the line.
  { mac: "Ctrl-k", run: claimForApp },
  // Search notes. CodeMirror: extend the selection one character right.
  { mac: "Shift-Ctrl-f", run: claimForApp },
  // Cycle view mode. CodeMirror: select to the end of the line.
  { mac: "Shift-Ctrl-e", run: claimForApp },
  // Daily note, on every platform. CodeMirror: select the next occurrence
  // of the word under the cursor.
  { key: "Mod-d", run: claimForApp },
  // Graph view, on every platform. CodeMirror: "find previous", which opens
  // the find bar when nothing has been searched for yet.
  { key: "Shift-Mod-g", run: claimForApp },
];

export function createEditorExtensions(
  onUpdate?: (content: string) => void,
  onNavigate?: (noteName: string) => void,
  onSelectionChange?: (info: SelectionInfo) => void,
  onPasteImage?: (blob: File) => Promise<string | null>,
): Extension[] {
  const extensions: Extension[] = [
    lineNumbers(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    history(),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    highlightSelectionMatches(),
    EditorView.lineWrapping,
    markdown({ base: markdownLanguage, codeLanguages: languages }),
    docMdTheme,
    docMdHighlightStyle,
    wikilinkPlugin,
    wikilinkAutocomplete,
    keymap.of([
      ...appShortcutGuard,
      ...defaultKeymap,
      ...historyKeymap,
      // historyKeymap has it on Linux and a Mac only (#258)
      { key: "Mod-Shift-z", run: redo, preventDefault: true },
      ...closeBracketsKeymap,
      ...searchKeymap,
      indentWithTab,
    ]),
  ];

  if (onUpdate) {
    extensions.push(
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          onUpdate(update.state.doc.toString());
        }
      }),
    );
  }

  // Ctrl+Click on wikilinks to navigate
  if (onNavigate) {
    extensions.push(
      EditorView.domEventHandlers({
        click(event, view) {
          if (!(event.ctrlKey || event.metaKey)) return false;
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          if (pos === null) return false;
          const line = view.state.doc.lineAt(pos);
          const WIKILINK = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
          let match;
          while ((match = WIKILINK.exec(line.text)) !== null) {
            const from = line.from + match.index;
            const to = from + match[0].length;
            if (pos >= from && pos <= to) {
              event.preventDefault();
              onNavigate(match[1]);
              return true;
            }
          }
          return false;
        },
      }),
    );
  }

  // Paste images: save to vault attachments and insert a markdown link
  if (onPasteImage) {
    extensions.push(
      EditorView.domEventHandlers({
        paste(event, view) {
          const items = event.clipboardData?.items;
          if (!items) return false;
          for (const item of items) {
            if (item.type.startsWith("image/")) {
              const file = item.getAsFile();
              if (!file) continue;
              event.preventDefault();
              onPasteImage(file).then((mdText) => {
                if (!mdText) return;
                const { from, to } = view.state.selection.main;
                view.dispatch({
                  changes: { from, to, insert: mdText },
                  selection: { anchor: from + mdText.length },
                });
              });
              return true;
            }
          }
          return false;
        },
      }),
    );
  }

  // Selection tracking + formatting keyboard shortcuts
  if (onSelectionChange) {
    extensions.push(createSelectionPlugin(onSelectionChange));
    extensions.push(createFormattingKeymap());
  }

  return extensions;
}
