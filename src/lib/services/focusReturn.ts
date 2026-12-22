import { tick } from "svelte";
import { EditorView } from "@codemirror/view";

/**
 * Keyboard focus for things that open over the app and take focus for
 * themselves: the command palette, search, Settings, the graph, the in-app
 * dialogs. When one closes, focus goes back to whatever had it, so typing
 * carries on in the note (#129, #131).
 *
 * Use, in the overlay:
 *
 *   const giveFocusBack = rememberFocus(); // as it opens, BEFORE it focuses anything of its own
 *   ...
 *   giveFocusBack(overlayElement);         // as it closes
 *
 * Giving focus back does nothing when:
 * - nothing had focus when the overlay opened;
 * - focus has already gone somewhere else, outside the overlay. A command
 *   that opens Settings, Search or a dialog puts focus there, and that must
 *   not be pulled back out to the note.
 *
 * Two cases need more than "focus the element again":
 * - One overlay opening another (the palette's "Search notes"). By the time
 *   the second one opens, the first may already be gone from the page and
 *   focus with it. The second one then takes over what the first remembered.
 * - The note that had focus was replaced by another note while the overlay
 *   was up ("Open file…", a search result, a node in the graph). Its editor
 *   is gone, so the cursor goes to the note that is showing now.
 */

/** Overlays that are open now, and what had focus before the first of them opened. */
let openOverlays = 0;
let origin: HTMLElement | null = null;

/** An element that really holds focus. `body` is where focus rests when nothing has it. */
function holdsFocus(el: Element | null): el is HTMLElement {
  return el instanceof HTMLElement && el !== document.body;
}

/**
 * A CodeMirror editor is focused through the editor: its focus() also puts
 * the cursor back where the editor's state has it. Focusing the editable
 * element directly leaves the cursor to the browser, and the editor then
 * adopts whatever position the browser chose.
 */
function focusElement(el: HTMLElement) {
  const content = el.closest<HTMLElement>(".cm-content");
  const view = content ? EditorView.findFromDOM(content) : null;
  if (view) view.focus();
  else el.focus({ preventScroll: true });
}

export function rememberFocus(): (overlay?: Element | null) => void {
  const active = document.activeElement;
  const previous = holdsFocus(active) ? active : origin;
  const wasNoteEditor = previous?.closest(".cm-editor") != null;
  origin = previous;
  openOverlays++;
  let given = false;

  return (overlay) => {
    if (given) return;
    given = true;
    openOverlays--;
    if (openOverlays === 0) origin = null;
    if (!previous) return;

    const now = document.activeElement;
    if (holdsFocus(now) && now !== previous && !overlay?.contains(now)) return; // focus has moved on

    if (previous.isConnected) {
      focusElement(previous);
    } else if (wasNoteEditor) {
      // The incoming note's editor is created in the update that is running
      // now; it exists once that update has finished.
      void tick().then(() => {
        if (!holdsFocus(document.activeElement)) EditorView.findFromDOM(document.body)?.focus();
      });
    }
  };
}
