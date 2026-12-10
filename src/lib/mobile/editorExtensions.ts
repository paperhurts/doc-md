/**
 * CodeMirror extensions the phone's note editor adds to the shared setup.
 */
import { EditorView, ViewPlugin } from "@codemirror/view";
import { Prec, type Extension } from "@codemirror/state";

/**
 * When the keyboard opens, the editor gets shorter but CodeMirror does not
 * scroll again, so the caret can end up under the keyboard toolbar. Bring it
 * back into view whenever the visible viewport changes size.
 */
const caretReveal = ViewPlugin.fromClass(
  class {
    private destroyed = false;
    private readonly onResize: () => void;

    constructor(view: EditorView) {
      this.onResize = () => {
        if (!view.hasFocus) return;
        // Wait a frame: the shell is resized by the same event
        requestAnimationFrame(() => {
          if (this.destroyed || !view.hasFocus) return;
          view.dispatch({
            effects: EditorView.scrollIntoView(view.state.selection.main.head, {
              y: "nearest",
              yMargin: 24,
            }),
          });
        });
      };
      window.visualViewport?.addEventListener("resize", this.onResize);
    }

    destroy() {
      this.destroyed = true;
      window.visualViewport?.removeEventListener("resize", this.onResize);
    }
  },
);

/** Touch-sized, quieter styling. Highest precedence so it wins over the shared themes. */
const phoneTheme = Prec.highest(
  EditorView.theme({
    "&.cm-focused": {
      outline: "none",
    },
    ".cm-content": {
      // Room to scroll the last lines clear of the keyboard toolbar
      padding: "12px 18px 45vh",
    },
    ".cm-line": {
      lineHeight: "1.6",
    },
    // A highlighted "current line" reads as a selection on a touch screen.
    // The extra ".cm-editor" and !important outrank themes that force a
    // line colour of their own (Hot Dog Stand).
    "&.cm-editor .cm-activeLine": {
      backgroundColor: "transparent !important",
    },
    ".cm-scroller": {
      overscrollBehavior: "contain",
    },
    // Drawn by hand: the native checkbox ignores the theme (a white box on
    // the dark themes) and is small for a thumb
    ".cm-lp-checkbox": {
      appearance: "none",
      WebkitAppearance: "none",
      position: "relative",
      width: "22px",
      height: "22px",
      margin: "0 10px 0 0",
      border: "2px solid var(--text-secondary)",
      borderRadius: "5px",
      backgroundColor: "transparent",
      verticalAlign: "-5px",
    },
    ".cm-lp-checkbox:checked": {
      backgroundColor: "var(--accent)",
      borderColor: "var(--accent)",
    },
    ".cm-lp-checkbox:checked::after": {
      content: '""',
      position: "absolute",
      left: "6px",
      top: "2px",
      width: "5px",
      height: "10px",
      border: "solid var(--bg-primary)",
      borderWidth: "0 2.5px 2.5px 0",
      transform: "rotate(45deg)",
    },
  }),
);

export interface PhoneEditorOptions {
  /** Keyboard autocorrect, auto-capitalisation and spell check. */
  autocorrect: boolean;
}

export function phoneEditorExtensions({ autocorrect }: PhoneEditorOptions): Extension[] {
  return [
    // CodeMirror keeps these off, and for now so do we unless the user opts
    // in: see `mobileAutocorrect` in settings.svelte.ts for what goes wrong
    EditorView.contentAttributes.of({
      autocapitalize: autocorrect ? "sentences" : "off",
      autocorrect: autocorrect ? "on" : "off",
      spellcheck: autocorrect ? "true" : "false",
    }),
    caretReveal,
    phoneTheme,
  ];
}
