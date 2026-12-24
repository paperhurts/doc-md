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

export async function initCloseToTray(saveAll: SaveAll): Promise<void> {
  if (!isTauri()) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
  if (win.label !== "main") return;
  await win.onCloseRequested(async (event) => {
    // Never closed by itself: see `close_main_window`
    event.preventDefault();
    if (settingsStore.settings.closeToTray) await win.hide();
    else await invoke("close_main_window");
    // Not left to the auto-save: timers may stand still in a hidden window
    await saveAll();
  });
}

/**
 * Take part in Quit: doc-md ends when every window has answered (`quit.rs`).
 * A window that has something it could not save says so, and the user is asked.
 */
export async function answerQuit(saveAll: SaveAll): Promise<void> {
  if (!isTauri()) return;
  await listenEvent("quitting", async () => {
    let unsaved: string[];
    try {
      unsaved = await saveAll();
    } catch (e) {
      console.error("[quit] saving failed:", e);
      unsaved = ["your last changes"];
    }
    await invoke("ready_to_quit", { unsaved });
  });
}
