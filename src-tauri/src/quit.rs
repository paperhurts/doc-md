//! How doc-md ends (#190, #191): with Quit in the tray menu, or with the
//! main window's X when "Close to tray" is off.
//!
//! What was typed last is still in the pages: the main window's, and each
//! sticky note's. So nobody ends doc-md over their heads: every window is
//! asked to save, answers with the names of the notes it could not save, and
//! only then doc-md ends. If something could not be saved, or a window does
//! not answer, the person decides.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// When a window has not answered after this long, the person is asked what to
/// do. It may hang, or be saving to a drive that is slow or gone.
const PATIENCE: Duration = Duration::from_secs(10);

/// One click on Quit. It is over when doc-md ends, or when the main window is
/// wanted again.
struct Attempt {
    number: u64,
    /// Labels of the windows that have not answered yet.
    waiting: HashSet<String>,
    unsaved: Vec<String>,
    /// The question is on the screen.
    asked: bool,
}

/// What an answer, or patience running out, leads to.
#[derive(Debug, PartialEq)]
enum Next {
    Wait,
    End,
    Ask(String),
}

impl Attempt {
    fn ask(&mut self) -> Next {
        self.asked = true;
        let mut says = String::new();
        if !self.unsaved.is_empty() {
            says += &format!("Could not save {}.\n\n", self.unsaved.join(", "));
        }
        if !self.waiting.is_empty() {
            says += "doc-md is still busy saving what you typed last.\n\n";
        }
        Next::Ask(says + "If you quit now, what is not saved is lost.")
    }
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

    /// Start waiting for these windows. Not if a click before this one is still
    /// being seen to: every click starting over would put the end off.
    fn begin(&self, windows: HashSet<String>) -> Option<u64> {
        let mut attempt = self.lock();
        if attempt.1.is_some() {
            return None;
        }
        attempt.0 += 1;
        let number = attempt.0;
        attempt.1 = Some(Attempt { number, waiting: windows, unsaved: Vec::new(), asked: false });
        Some(number)
    }

    /// A window has saved what it could, or is gone.
    fn answer(&self, window: &str, unsaved: Vec<String>) -> Next {
        let mut attempt = self.lock();
        let Some(open) = attempt.1.as_mut() else { return Next::Wait };
        if !open.waiting.remove(window) {
            return Next::Wait;
        }
        open.unsaved.extend(unsaved);
        if !open.waiting.is_empty() {
            Next::Wait
        } else if open.unsaved.is_empty() {
            // Also when the question is on the screen: there is nothing left to ask
            Next::End
        } else if open.asked {
            Next::Wait
        } else {
            open.ask()
        }
    }

    /// Patience has run out for that click.
    fn give_up(&self, number: u64) -> Next {
        match self.lock().1.as_mut() {
            Some(open) if open.number == number && !open.asked => open.ask(),
            _ => Next::Wait,
        }
    }

    fn stay(&self) {
        self.leaving.store(false, Ordering::SeqCst);
        self.lock().1 = None;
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

/// The main window is wanted again, so doc-md does not end now.
pub fn stay(app: &AppHandle) {
    app.state::<QuitState>().stay();
}

/// A window is gone. If it was the last sticky note and the main window was
/// closed before, nothing is left to keep doc-md running for.
pub fn window_gone(app: &AppHandle, label: &str) {
    let state = app.state::<QuitState>();
    let last = is_sticky(label) && !app.webview_windows().keys().any(|other| is_sticky(other) && other != label);
    if last && state.leaving.load(Ordering::SeqCst) {
        quit(app);
    }
    // It saved, or asked, before it closed. It cannot answer any more
    go_on(app, state.answer(label, Vec::new()));
}

/// Have every window save, then end doc-md.
pub fn quit(app: &AppHandle) {
    // The capture overlay holds nothing to save
    let windows: HashSet<String> =
        app.webview_windows().into_keys().filter(|label| label == "main" || is_sticky(label)).collect();
    if windows.is_empty() {
        return app.exit(0);
    }
    let Some(number) = app.state::<QuitState>().begin(windows) else { return };
    let _ = app.emit("quitting", ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(PATIENCE);
        go_on(&app, app.state::<QuitState>().give_up(number));
    });
}

fn go_on(app: &AppHandle, next: Next) {
    let question = match next {
        Next::Wait => return,
        Next::End => return app.exit(0),
        Next::Ask(question) => question,
    };
    // Asked on a thread of its own: a dialog must not hold up the event loop
    let app = app.clone();
    std::thread::spawn(move || {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
        let quit = app
            .dialog()
            .message(question)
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

/// A window's answer to "quitting": the names of the notes it could not save.
#[tauri::command]
pub fn ready_to_quit(
    app: AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, QuitState>,
    unsaved: Vec<String>,
) {
    go_on(&app, state.answer(window.label(), unsaved));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn windows(labels: &[&str]) -> HashSet<String> {
        labels.iter().map(|label| label.to_string()).collect()
    }

    fn names(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    fn asks(next: Next, about: &str) {
        let Next::Ask(question) = next else { panic!("{:?}", next) };
        assert!(question.contains(about), "{}", question);
    }

    #[test]
    fn ends_with_the_last_answer_and_not_before() {
        let state = QuitState::default();
        assert_eq!(state.answer("main", vec![]), Next::Wait);
        state.begin(windows(&["main", "sticky-1"])).unwrap();
        assert_eq!(state.answer("sticky-1", vec![]), Next::Wait);
        // Twice, or from a window nobody asked: counts once, or not at all
        assert_eq!(state.answer("sticky-1", vec![]), Next::Wait);
        assert_eq!(state.answer("capture", vec![]), Next::Wait);
        assert_eq!(state.answer("main", vec![]), Next::End);
    }

    #[test]
    fn asks_once_when_something_could_not_be_saved() {
        let state = QuitState::default();
        let click = state.begin(windows(&["main", "sticky-1"])).unwrap();
        assert_eq!(state.answer("main", names(&["Plan.md"])), Next::Wait);
        asks(state.answer("sticky-1", vec![]), "Plan.md");
        // The question is on the screen: no second one, for no reason
        assert_eq!(state.give_up(click), Next::Wait);
        assert_eq!(state.begin(windows(&["main"])), None);

        // "Go back". A late answer does not end doc-md after that, and Quit works again
        state.stay();
        assert_eq!(state.answer("main", vec![]), Next::Wait);
        assert_eq!(state.give_up(click), Next::Wait);
        assert!(state.begin(windows(&["main"])).is_some());
    }

    #[test]
    fn a_window_that_does_not_answer_is_a_question_and_not_the_end() {
        let state = QuitState::default();
        let click = state.begin(windows(&["main", "sticky-1", "sticky-2"])).unwrap();
        // A second click does not start the wait over
        assert_eq!(state.begin(windows(&["main"])), None);
        assert_eq!(state.answer("main", names(&["Plan.md"])), Next::Wait);
        let Next::Ask(question) = state.give_up(click) else { panic!() };
        assert!(question.contains("Plan.md") && question.contains("still busy saving"), "{}", question);
        // The others answer while the question is on the screen
        assert_eq!(state.answer("sticky-1", names(&["Ideas.md"])), Next::Wait);
        assert_eq!(state.answer("sticky-2", vec![]), Next::Wait);

        // Nothing but slow: it ends by itself, there is nothing left to decide
        state.stay();
        let slow = state.begin(windows(&["main"])).unwrap();
        asks(state.give_up(slow), "still busy saving");
        assert_eq!(state.answer("main", vec![]), Next::End);
    }

    #[test]
    fn patience_runs_out_only_for_the_click_it_belongs_to() {
        let state = QuitState::default();
        let first = state.begin(windows(&["main"])).unwrap();
        state.stay();
        let second = state.begin(windows(&["main"])).unwrap();
        assert_eq!(state.give_up(first), Next::Wait);
        asks(state.give_up(second), "still busy saving");
    }
}
