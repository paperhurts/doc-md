//! How doc-md ends (#190, #191): with Quit in the tray menu, with the main
//! window's X when "Close to tray" is off, or because macOS asks it to (#196,
//! `quit_mac.rs`): ⌘Q, Quit in the Dock, signing out.
//!
//! What was typed last is still in the pages: the main window's, and each
//! sticky note's. So nobody ends doc-md over their heads: every window is
//! asked to save, answers with the names of the notes it could not save, and
//! only then doc-md ends. If something could not be saved, or a window does
//! not answer, the person decides.
//!
//! A window takes no more typing from the moment it is asked ("quitting") until
//! it hears that doc-md goes on ("staying"): its answer has to stay true, also
//! while another window takes its time (`answerQuit` in appWindow.ts).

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
    /// The question was asked, and named this many notes.
    asked: Option<usize>,
    /// There is something to ask, but an older question is still on the screen.
    due: bool,
}

/// What an answer, or patience running out, leads to.
#[derive(Debug, PartialEq)]
enum Next {
    Wait,
    End(EndsBy),
    Ask { attempt: u64, question: String },
    /// "Quit anyway", to a question that is out of date.
    StartOver,
}

impl Attempt {
    /// `on_screen`: a question is. There is never a second one (#191).
    fn ask(&mut self, on_screen: &mut bool) -> Next {
        self.due = *on_screen;
        if self.due {
            return Next::Wait;
        }
        *on_screen = true;
        self.asked = Some(self.unsaved.len());
        let mut says = String::new();
        if !self.unsaved.is_empty() {
            says += &format!("Could not save {}.\n\n", self.unsaved.join(", "));
        }
        if !self.waiting.is_empty() {
            says += "doc-md is still busy saving what you typed last.";
            says += if self.unsaved.is_empty() { " It ends by itself if everything can be saved.\n\n" } else { "\n\n" };
        }
        Next::Ask { attempt: self.number, question: says + "If you quit now, what is not saved is lost." }
    }
}

#[derive(Default)]
struct Attempts {
    count: u64,
    open: Option<Attempt>,
    /// A question is on the screen. It may be one of an attempt that is over:
    /// the main window can be brought back without answering it.
    question: bool,
    /// Somebody signs out, or another program asks doc-md to quit, and the
    /// system waits for a yes or no.
    system_waits: bool,
    /// It is settled that doc-md ends, and nobody can take that back.
    ended: bool,
}

/// How doc-md ends, once that is settled.
#[derive(Debug, PartialEq)]
enum EndsBy {
    Itself,
    /// With a yes to the system, which then ends it.
    System,
}

/// What was under way when doc-md was told to go on.
#[derive(Debug, PartialEq)]
struct Stays {
    /// The pages were told that doc-md ends, and are locked.
    was_ending: bool,
    /// The system waits, and has to hear a no.
    system_waits: bool,
}

impl Attempts {
    fn begin(&mut self, windows: HashSet<String>) -> Option<u64> {
        if self.open.is_some() {
            return None;
        }
        self.count += 1;
        let number = self.count;
        self.open = Some(Attempt { number, waiting: windows, unsaved: Vec::new(), asked: None, due: false });
        Some(number)
    }

    /// It is settled that doc-md ends. Noted in the same moment: after it, a
    /// "Go back" would tell the pages to go on, and doc-md would still end.
    fn end(&mut self) -> Next {
        if std::mem::replace(&mut self.ended, true) {
            return Next::Wait;
        }
        Next::End(if std::mem::take(&mut self.system_waits) { EndsBy::System } else { EndsBy::Itself })
    }
}

#[derive(Default)]
pub struct QuitState {
    attempts: Mutex<Attempts>,
    /// The main window was closed, and only sticky notes keep doc-md running.
    leaving: AtomicBool,
}

impl QuitState {
    fn lock(&self) -> MutexGuard<'_, Attempts> {
        self.attempts.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Start waiting for these windows. Not if a click before this one is still
    /// being seen to: every click starting over would put the end off.
    fn begin(&self, windows: HashSet<String>) -> Option<u64> {
        self.lock().begin(windows)
    }

    /// The same when the system asks, and waits for a yes or no: also for that
    /// of an attempt that is under way.
    #[cfg(any(target_os = "macos", test))]
    fn system_asks(&self, windows: HashSet<String>) -> Option<u64> {
        let mut attempts = self.lock();
        attempts.system_waits = !attempts.ended;
        attempts.begin(windows)
    }

    #[cfg(any(target_os = "macos", test))]
    fn ended(&self) -> bool {
        self.lock().ended
    }

    fn end(&self) -> Next {
        self.lock().end()
    }

    /// A window has saved what it could, or is gone.
    fn answer(&self, window: &str, unsaved: Vec<String>) -> Next {
        let mut attempts = self.lock();
        let Attempts { open, question, .. } = &mut *attempts;
        let Some(open) = open else { return Next::Wait };
        if !open.waiting.remove(window) {
            return Next::Wait;
        }
        open.unsaved.extend(unsaved);
        if !open.waiting.is_empty() {
            Next::Wait
        } else if open.unsaved.is_empty() {
            // Also when the question is on the screen: there is nothing left to ask
            attempts.end()
        } else if open.asked.is_some() {
            // Said when the person answers it: see `insist`
            Next::Wait
        } else {
            open.ask(question)
        }
    }

    /// Patience has run out for that click.
    fn give_up(&self, number: u64) -> Next {
        let Attempts { open, question, ended, .. } = &mut *self.lock();
        match open {
            Some(open) if open.number == number && open.asked.is_none() && !*ended => open.ask(question),
            _ => Next::Wait,
        }
    }

    /// "Quit anyway" was the answer to the question of that click. It is only
    /// good for what the question said: more may have turned out not to be
    /// saved since, or doc-md went on and more was typed.
    fn insist(&self, number: u64) -> Next {
        let mut attempts = self.lock();
        let Attempts { open, question, .. } = &mut *attempts;
        *question = false;
        match open {
            Some(open) if open.number != number && open.due => open.ask(question),
            // A newer click, which has not come to its question yet
            Some(open) if open.number != number => Next::Wait,
            Some(open) if open.asked.is_some_and(|named| open.unsaved.len() > named) => open.ask(question),
            Some(_) => attempts.end(),
            None => Next::StartOver,
        }
    }

    /// "Go back" was the answer. Whatever is open ends with `stay`.
    fn go_back(&self) {
        self.lock().question = false;
    }

    /// doc-md goes on, unless it is too late for that.
    fn stay(&self) -> Stays {
        self.leaving.store(false, Ordering::SeqCst);
        let mut attempts = self.lock();
        if attempts.ended {
            return Stays { was_ending: false, system_waits: false };
        }
        Stays { was_ending: attempts.open.take().is_some(), system_waits: std::mem::take(&mut attempts.system_waits) }
    }
}

fn is_sticky(label: &str) -> bool {
    label.starts_with("sticky-")
}

/// The main window's X, with "Close to tray" off. A sticky note stays on the
/// desktop, and what it needs lives in the main window's page (sync, the tray's
/// sticky toggle, the capture hotkey). So the window is only hidden then, and
/// doc-md ends with the last sticky note (#190). True if it ends now.
#[tauri::command]
pub fn close_main_window(app: AppHandle, state: tauri::State<'_, QuitState>) -> bool {
    if !app.webview_windows().keys().any(|label| is_sticky(label)) {
        quit(&app);
        return true;
    }
    state.leaving.store(true, Ordering::SeqCst);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    false
}

/// The main window is wanted again, so doc-md does not end now, unless that is
/// settled already.
pub fn stay(app: &AppHandle) {
    let stays = app.state::<QuitState>().stay();
    if stays.was_ending {
        let _ = app.emit("staying", ());
    }
    #[cfg(target_os = "macos")]
    if stays.system_waits {
        crate::quit_mac::answer(app, false);
    }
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

/// The windows that may have something to save. The capture overlay has not.
fn windows_to_ask(app: &AppHandle) -> HashSet<String> {
    app.webview_windows().into_keys().filter(|label| label == "main" || is_sticky(label)).collect()
}

/// macOS asks whether doc-md may quit. False: it may, there is nothing to save
/// any more. True: every window saves first. With `waits`, macOS then hears yes
/// or no; without, doc-md ends by itself.
#[cfg(target_os = "macos")]
pub fn system_asks(app: &AppHandle, waits: bool) -> bool {
    let windows = windows_to_ask(app);
    if windows.is_empty() {
        return false;
    }
    let state = app.state::<QuitState>();
    let started = if waits { state.system_asks(windows) } else { state.begin(windows) };
    if let Some(number) = started {
        tell_windows(app, number);
    }
    !state.ended()
}

/// Have every window save, then end doc-md.
pub fn quit(app: &AppHandle) {
    let state = app.state::<QuitState>();
    let windows = windows_to_ask(app);
    if windows.is_empty() {
        return go_on(app, state.end());
    }
    if let Some(number) = state.begin(windows) {
        tell_windows(app, number);
    }
}

/// Tell the windows of that attempt to save, and lose patience after a while.
fn tell_windows(app: &AppHandle, number: u64) {
    let _ = app.emit("quitting", ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(PATIENCE);
        go_on(&app, app.state::<QuitState>().give_up(number));
    });
}

fn go_on(app: &AppHandle, next: Next) {
    let (attempt, question) = match next {
        Next::Wait => return,
        #[cfg(target_os = "macos")]
        Next::End(EndsBy::System) => return crate::quit_mac::answer(app, true),
        Next::End(_) => return app.exit(0),
        Next::StartOver => return quit(app),
        Next::Ask { attempt, question } => (attempt, question),
    };
    // Asked on a thread of its own: a dialog must not hold up the event loop
    let app = app.clone();
    std::thread::spawn(move || {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
        let insists = app
            .dialog()
            .message(question)
            .title("Quit doc-md?")
            .buttons(MessageDialogButtons::OkCancelCustom("Quit anyway".to_string(), "Go back".to_string()))
            .blocking_show();
        if insists {
            go_on(&app, app.state::<QuitState>().insist(attempt));
        } else {
            app.state::<QuitState>().go_back();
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

/// For a page that has just loaded: "quitting" may have been said before it
/// could hear it.
#[tauri::command]
pub fn is_quitting(state: tauri::State<'_, QuitState>) -> bool {
    state.lock().open.is_some()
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
        let Next::Ask { question, .. } = next else { panic!("{:?}", next) };
        assert!(question.contains(about), "{}", question);
    }

    #[test]
    fn ends_with_the_last_answer_and_not_before() {
        let state = QuitState::default();
        assert_eq!(state.answer("main", vec![]), Next::Wait);
        let click = state.begin(windows(&["main", "sticky-1"])).unwrap();
        assert_eq!(state.answer("sticky-1", vec![]), Next::Wait);
        // Twice, or from a window nobody asked: counts once, or not at all
        assert_eq!(state.answer("sticky-1", vec![]), Next::Wait);
        assert_eq!(state.answer("capture", vec![]), Next::Wait);
        assert_eq!(state.answer("main", vec![]), Next::End(EndsBy::Itself));
        // No question to somebody who sees doc-md end, or the Mac shut down
        assert_eq!(state.give_up(click), Next::Wait);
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
        state.go_back();
        assert!(state.stay().was_ending);
        assert!(!state.stay().was_ending);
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
        let Next::Ask { question, .. } = state.give_up(click) else { panic!() };
        assert!(question.contains("Plan.md") && question.contains("still busy saving"), "{}", question);
        assert!(!question.contains("ends by itself"), "{}", question);
        // The others answer while the question is on the screen
        assert_eq!(state.answer("sticky-1", names(&["Ideas.md"])), Next::Wait);
        assert_eq!(state.answer("sticky-2", vec![]), Next::Wait);

        // Nothing but slow: it ends by itself, there is nothing left to decide
        state.go_back();
        state.stay();
        let slow = state.begin(windows(&["main"])).unwrap();
        asks(state.give_up(slow), "ends by itself");
        assert_eq!(state.answer("main", vec![]), Next::End(EndsBy::Itself));
    }

    #[test]
    fn quit_anyway_is_good_only_for_what_the_question_said() {
        let state = QuitState::default();
        let click = state.begin(windows(&["main", "sticky-1"])).unwrap();
        asks(state.give_up(click), "still busy saving");
        // It turns out while the question is on the screen
        assert_eq!(state.answer("main", names(&["Plan.md"])), Next::Wait);
        asks(state.insist(click), "Plan.md");
        // Now they know. The other window may go on trying
        assert_eq!(state.insist(click), Next::End(EndsBy::Itself));

        // The main window was brought back meanwhile, and more was typed
        let state = QuitState::default();
        let click = state.begin(windows(&["main"])).unwrap();
        asks(state.give_up(click), "still busy saving");
        state.stay();
        assert_eq!(state.insist(click), Next::StartOver);
        let next = state.begin(windows(&["main"])).unwrap();
        asks(state.give_up(next), "still busy saving");
        assert_eq!(state.insist(next), Next::End(EndsBy::Itself));
    }

    #[test]
    fn there_is_never_a_second_question_on_the_screen() {
        let state = QuitState::default();
        let click = state.begin(windows(&["main"])).unwrap();
        asks(state.give_up(click), "still busy saving");
        // Not answered. The window is brought back from the tray, and then Quit again
        state.stay();
        let next = state.begin(windows(&["main"])).unwrap();
        assert_eq!(state.answer("main", names(&["Plan.md"])), Next::Wait);
        assert_eq!(state.give_up(next), Next::Wait);
        // "Quit anyway" to the old one: it did not say what is lost now
        asks(state.insist(click), "Plan.md");
        assert_eq!(state.insist(next), Next::End(EndsBy::Itself));

        // The same, but nothing has turned out yet: the new click asks by itself
        let state = QuitState::default();
        let old = state.begin(windows(&["main"])).unwrap();
        asks(state.give_up(old), "still busy saving");
        state.stay();
        let new = state.begin(windows(&["main"])).unwrap();
        assert_eq!(state.insist(old), Next::Wait);
        asks(state.give_up(new), "still busy saving");

        // "Go back" takes the question off the screen
        state.go_back();
        state.stay();
        let last = state.begin(windows(&["main"])).unwrap();
        asks(state.give_up(last), "still busy saving");
    }

    #[test]
    fn does_not_promise_to_end_by_itself_whatever_happens() {
        let state = QuitState::default();
        let click = state.begin(windows(&["main"])).unwrap();
        asks(state.give_up(click), "It ends by itself if everything can be saved.");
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

    // The system asks whether doc-md may quit (quit_mac.rs, #196). Signing out
    // waits for the answer.

    #[test]
    fn the_system_hears_yes_once_when_everything_is_saved() {
        let state = QuitState::default();
        state.system_asks(windows(&["main", "sticky-1"])).unwrap();
        assert_eq!(state.answer("main", vec![]), Next::Wait);
        assert!(!state.ended());
        assert_eq!(state.answer("sticky-1", vec![]), Next::End(EndsBy::System));
        assert!(state.ended());
    }

    #[test]
    fn the_system_joins_a_quit_that_is_under_way() {
        let state = QuitState::default();
        state.begin(windows(&["main"])).unwrap();
        assert_eq!(state.system_asks(windows(&["main"])), None);
        assert_eq!(state.answer("main", vec![]), Next::End(EndsBy::System));
    }

    #[test]
    fn the_system_hears_no_once_when_doc_md_stays() {
        let state = QuitState::default();
        state.system_asks(windows(&["main"])).unwrap();
        asks(state.answer("main", names(&["Plan.md"])), "Plan.md");
        state.go_back();
        assert_eq!(state.stay(), Stays { was_ending: true, system_waits: true });
        assert_eq!(state.stay(), Stays { was_ending: false, system_waits: false });
        // The next one is from the tray menu, and the system does not wait
        state.begin(windows(&["main"])).unwrap();
        assert_eq!(state.answer("main", vec![]), Next::End(EndsBy::Itself));
    }

    #[test]
    fn what_was_decided_is_not_taken_back() {
        let state = QuitState::default();
        let click = state.begin(windows(&["main"])).unwrap();
        asks(state.give_up(click), "busy saving");
        assert_eq!(state.answer("main", vec![]), Next::End(EndsBy::Itself));
        // In the very next moment somebody clicks "Go back", or on the Dock:
        // the page must not take typing again
        assert_eq!(state.stay(), Stays { was_ending: false, system_waits: false });
        // And nobody starts over, asks again, or ends it twice
        assert_eq!(state.system_asks(windows(&["main"])), None);
        assert_eq!(state.begin(windows(&["main"])), None);
        assert_eq!(state.insist(click), Next::Wait);
        assert_eq!(state.give_up(click), Next::Wait);
        assert!(state.ended());
    }
}
