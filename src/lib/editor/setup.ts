import {
  keymap,
  highlightActiveLine,
  lineNumbers,
  highlightActiveLineGutter,
  EditorView,
  type KeyBinding,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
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
 * Keeps the app's own shortcuts from editing the note on macOS (#97).
 *
 * The app's shortcuts are `window` keydown listeners that accept Ctrl or Cmd
 * (`handleKeydown` in App.svelte, `handleWindowKeydown` in EditorPane.svelte).
 * On a Mac, CodeMirror's `defaultKeymap` also binds the Emacs-style Ctrl keys
 * every Mac text field has, and the editor sees the key before `window` does.
 * So Ctrl+D deleted the next character and THEN opened the daily note, and
 * auto-save wrote the note with the character missing.
 *
 * Each binding here claims one of those keys and does nothing. Returning true
 * stops CodeMirror's own binding and prevents the browser's default; it does
 * not stop the event, so the window listener still runs the shortcut. `mac:`
 * makes a binding exist only where CodeMirror's Mac bindings do; Windows and
 * Linux are untouched.
 *
 * Must come before `defaultKeymap`. When a window shortcut is added that takes
 * Ctrl, check it against `emacsStyleKeymap` in @codemirror/commands (Shift
 * variants included) and add it here if it is listed there.
 */
const claimForApp = () => true;
export const macAppShortcutGuard: readonly KeyBinding[] = [
  // Daily note. CodeMirror: delete the next character.
  { mac: "Ctrl-d", run: claimForApp },
  // Command palette. CodeMirror: delete to the end of the line.
  { mac: "Ctrl-k", run: claimForApp },
  // Search notes. CodeMirror: extend the selection one character right.
  { mac: "Shift-Ctrl-f", run: claimForApp },
  // Cycle view mode. CodeMirror: select to the end of the line.
  { mac: "Shift-Ctrl-e", run: claimForApp },
];

/**
 * The same guard for every platform (#101): app shortcuts whose key
 * CodeMirror also binds with Mod (Ctrl on Windows and Linux, Cmd on macOS).
 * Without it the editor ran its own command first and the app ran its
 * shortcut as well.
 *
 * Must come before `defaultKeymap` and `searchKeymap`. When a window shortcut
 * is added, check its key against those two and add it here if it is bound.
 */
export const appShortcutGuard: readonly KeyBinding[] = [
  // Daily note. CodeMirror: select the next occurrence of the word under the
  // cursor; that selection was then carried into the daily note.
  { key: "Mod-d", run: claimForApp },
  // Graph view. CodeMirror: find previous, which opens the find box (behind
  // the graph) and moves focus into it.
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
      ...macAppShortcutGuard,
      ...appShortcutGuard,
      ...defaultKeymap,
      ...historyKeymap,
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
