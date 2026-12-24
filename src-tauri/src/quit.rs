//! How doc-md ends (#190, #191): with Quit in the tray menu, or with the
//! main window's X when "Close to tray" is off.
//!
//! What was typed last is still in the pages: the main window's, and each
//! sticky note's. So nobody ends doc-md over their heads: every window is
//! asked to save, answers with the names of the notes it could not save, and
//! only then doc-md ends. If something could not be saved, the person decides.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// A page that does not answer (it hangs, or never loaded) does not keep
/// doc-md from ending for longer than this. Long enough for a slow disk.
const PATIENCE: Duration = Duration::from_secs(10);

/// One click on Quit.
struct Attempt {
    number: u64,
    /// Labels of the windows that have not answered yet.
    waiting: HashSet<String>,
    unsaved: Vec<String>,
}

#[derive(Default)]
pub struct QuitState {
    attempt: Mutex<(u64, Option<Attempt>)>,
    /// The main window was closed, and only sticky notes keep doc-md running.
    leaving: AtomicBool,
}

impl QuitState {
    fn lock(&self) -> MutexGuard<'_, (u64, Option<Attempt>)> {
        self.attempt.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Start waiting for these windows. A second click starts over.
    fn begin(&self, windows: HashSet<String>) -> u64 {
        let mut attempt = self.lock();
        attempt.0 += 1;
        let number = attempt.0;
        attempt.1 = Some(Attempt { number, waiting: windows, unsaved: Vec::new() });
        number
    }

    /// A window has saved what it could. With the last answer: everything
    /// that could not be saved, in all windows.
    fn answer(&self, window: &str, unsaved: Vec<String>) -> Option<Vec<String>> {
        let mut attempt = self.lock();
        let open = attempt.1.as_mut()?;
        if !open.waiting.remove(window) {
            return None;
        }
        open.unsaved.extend(unsaved);
        if !open.waiting.is_empty() {
            return None;
        }
        attempt.1.take().map(|done| done.unsaved)
    }

    /// Patience has run out. True if that click is still being waited for.
    fn give_up(&self, number: u64) -> bool {
        self.lock().1.take_if(|open| open.number == number).is_some()
    }
}

fn is_sticky(label: &str) -> bool {
    label.starts_with("sticky-")
}

/// The main window's X, with "Close to tray" off. A sticky note stays on the
/// desktop, and what it needs lives in the main window's page (sync, the tray's
/// sticky toggle, the capture hotkey). So the window is only hidden then, and
/// doc-md ends with the last sticky note (#190).
#[tauri::command]
pub fn close_main_window(app: AppHandle, state: tauri::State<'_, QuitState>) {
    if !app.webview_windows().keys().any(|label| is_sticky(label)) {
        return quit(&app);
    }
    state.leaving.store(true, Ordering::SeqCst);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
}

/// The main window is wanted again.
pub fn stay(app: &AppHandle) {
    app.state::<QuitState>().leaving.store(false, Ordering::SeqCst);
}

/// A window is gone. If it was the last sticky note and the main window was
/// closed before, nothing is left to keep doc-md running for.
pub fn window_gone(app: &AppHandle, label: &str) {
    let last = is_sticky(label) && !app.webview_windows().keys().any(|other| is_sticky(other) && other != label);
    if last && app.state::<QuitState>().leaving.load(Ordering::SeqCst) {
        quit(app);
    }
}

/// Have every window save, then end doc-md.
pub fn quit(app: &AppHandle) {
    // The capture overlay holds nothing to save
    let windows: HashSet<String> =
        app.webview_windows().into_keys().filter(|label| label == "main" || is_sticky(label)).collect();
    if windows.is_empty() {
        return app.exit(0);
    }
    let number = app.state::<QuitState>().begin(windows);
    let _ = app.emit("quitting", ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(PATIENCE);
        if app.state::<QuitState>().give_up(number) {
            eprintln!("[quit] a window did not answer; ending anyway");
            app.exit(0);
        }
    });
}

/// A window's answer to "quitting": the names of the notes it could not save.
#[tauri::command]
pub fn ready_to_quit(
    app: AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, QuitState>,
    unsaved: Vec<String>,
) {
    let Some(unsaved) = state.answer(window.label(), unsaved) else { return };
    if unsaved.is_empty() {
        return app.exit(0);
    }
    // Asked on a thread of its own: a dialog must not hold up the event loop
    std::thread::spawn(move || {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
        let quit = app
            .dialog()
            .message(format!("Could not save {}.\n\nIf you quit now, what you typed there is lost.", unsaved.join(", ")))
            .title("Quit doc-md?")
            .buttons(MessageDialogButtons::OkCancelCustom("Quit anyway".to_string(), "Go back".to_string()))
            .blocking_show();
        if quit {
            app.exit(0);
        } else {
            crate::show_main_window(&app);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn windows(labels: &[&str]) -> HashSet<String> {
        labels.iter().map(|label| label.to_string()).collect()
    }

    #[test]
    fn ends_with_the_last_answer_and_not_before() {
        let state = QuitState::default();
        state.begin(windows(&["main", "sticky-1", "sticky-2"]));
        assert_eq!(state.answer("sticky-1", vec![]), None);
        // Twice, or from a window nobody asked: counts once, or not at all
        assert_eq!(state.answer("sticky-1", vec![]), None);
        assert_eq!(state.answer("capture", vec![]), None);
        assert_eq!(state.answer("main", vec!["Plan.md".to_string()]), None);
        assert_eq!(state.answer("sticky-2", vec![]), Some(vec!["Plan.md".to_string()]));
        // Over: a late answer does not end doc-md after "Go back"
        assert_eq!(state.answer("main", vec![]), None);
    }

    #[test]
    fn patience_runs_out_only_for_the_click_it_belongs_to() {
        let state = QuitState::default();
        let first = state.begin(windows(&["main"]));
        let second = state.begin(windows(&["main"]));
        assert!(!state.give_up(first));
        assert!(state.give_up(second));
        assert!(!state.give_up(second));

        let answered = state.begin(windows(&["main"]));
        assert_eq!(state.answer("main", vec![]), Some(vec![]));
        assert!(!state.give_up(answered));
    }
}
