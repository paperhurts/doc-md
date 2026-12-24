/**
 * What closing the main window means, and what every window does before
 * doc-md ends. The tray icon and the way out live in Rust
 * (src-tauri/src/lib.rs, quit.rs); the page takes part because the setting is
 * in localStorage and the text typed last is in the editor.
 */
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./env";
import { listenEvent } from "./events";
import { settingsStore } from "../stores/settings.svelte";

/** Save everything; resolves to the names of the notes that could not be saved. */
type SaveAll = () => Promise<string[]>;

/**
 * Leave the text box that is being typed in: a card on a board, a new name.
 * It hands its text on when the cursor leaves it, and nothing counts as
 * unsaved before (#216). The editor is no such box: its text is in the note.
 */
function finishTyping() {
  const field = document.activeElement;
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.blur();
}

export async function initCloseToTray(saveAll: SaveAll): Promise<void> {
  if (!isTauri()) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
  if (win.label !== "main") return;
  await win.onCloseRequested(async (event) => {
    // Never closed by itself: see `close_main_window`
    event.preventDefault();
    finishTyping();
    if (settingsStore.settings.closeToTray) await win.hide();
    // Quit sees to the saving, and says what could not be saved (#238)
    else if (await invoke<boolean>("close_main_window")) return;
    // Not left to the auto-save: timers may stand still in a hidden window
    await saveAll();
  });
}

/**
 * Ask before the page starts over (F5, or Reload in the right-click menu)
 * while something typed is not on disk yet. Saving takes more than one trip
 * to the backend, and a page on its way out gets no answers any more; while
 * the question is on the screen, it does. Returns an undo.
 */
export function askBeforeReload(hasUnsaved: () => boolean, saveAll: SaveAll): () => void {
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    finishTyping();
    if (!hasUnsaved()) return;
    event.preventDefault();
    void saveAll();
  };
  window.addEventListener("beforeunload", onBeforeUnload);
  return () => window.removeEventListener("beforeunload", onBeforeUnload);
}

/** Whatever had the cursor when the page was locked. */
let focused: Element | null = null;

/** Take no more typing and clicks in this window, or take them again. */
function lockPage(locked: boolean) {
  if (locked && !document.body.hasAttribute("inert")) {
    focused = document.activeElement;
    finishTyping();
  }
  document.body.toggleAttribute("inert", locked);
  if (locked) return;
  // A message that came up while the page was locked could not take the
  // keyboard. Without it, typing would go into the note behind (#191)
  const dialog = [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].pop();
  if (dialog && !dialog.contains(focused)) (dialog.querySelector<HTMLElement>("input, textarea") ?? dialog).focus();
  else if (focused instanceof HTMLElement) focused.focus();
  focused = null;
}

/**
 * Take part in Quit: doc-md ends when every window has answered (`quit.rs`).
 * A window that has something it could not save says so, and the user is asked.
 *
 * From the question on, nothing can be typed here: another window may take
 * its time, and what is typed after the answer would be lost. If doc-md goes
 * on after all, the backend says so, and `tell` gets what could not be saved:
 * the question may have been asked before that was known.
 */
export async function answerQuit(saveAll: SaveAll, tell: (unsaved: string[]) => void = () => {}): Promise<void> {
  if (!isTauri()) return;
  let stays = 0;
  let unsaved: string[] = [];
  const goOn = () => {
    if (unsaved.length > 0) tell(unsaved);
    unsaved = [];
  };
  const answer = async () => {
    lockPage(true);
    const before = stays;
    try {
      unsaved = await saveAll();
    } catch (e) {
      console.error("[quit] saving failed:", e);
      unsaved = ["your last changes"];
    }
    // doc-md went on meanwhile: this is no answer to a Quit that came after
    if (stays !== before) return goOn();
    await invoke("ready_to_quit", { unsaved });
  };
  await listenEvent("staying", () => {
    stays++;
    lockPage(false);
    goOn();
  });
  await listenEvent("quitting", answer);
  // It may have been said before this page could hear it: while it was
  // loading, or because it was loaded again
  if ((await invoke("is_quitting")) && stays === 0) await answer();
}
