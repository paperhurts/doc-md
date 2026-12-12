//! Finishing work after the app has been put away (iOS, #21).
//!
//! iOS freezes a hidden app's page about a second after it is hidden. A
//! sync pass started as the app was hidden stopped there, half done, and a
//! note just written stayed on the phone until the app was opened again
//! (found on the real iPhone, 2026-12-12).
//!
//! When iOS says the app entered the background, this module:
//!
//! 1. asks for a background task: the short extra time (about half a
//!    minute) iOS grants an app to finish what it was doing. That keeps this
//!    process running, and with it the network calls of a sync pass;
//! 2. calls the page's hook with `callAsyncJavaScript`. WebKit keeps the
//!    page's own process running until the promise of such a call settles.
//!    A plain script call or an event would not: the page would run for one
//!    turn and be frozen again;
//! 3. gives the time back when the hook has finished, or when iOS says the
//!    time is up. iOS kills an app that holds a task past its time, so every
//!    path out of here ends the task.
//!
//! The page decides what the work is (`src/lib/services/background.ts`):
//! nothing here knows about sync. On every other platform `init` does
//! nothing.

/// Body of the async function WebKit runs in the page. It settles when the
/// page's work has, and hands nothing back. The hook's name is the page's
/// `BACKGROUND_HOOK` (`src/lib/services/background.ts`); a test checks that
/// the two stay in step.
#[cfg(any(target_os = "ios", test))]
const HOOK_BODY: &str =
    "const hook = window.__docmdEnterBackground; if (typeof hook === 'function') { await hook(); } return null;";

/// Start listening for the app going to the background. Call once, at set-up.
#[cfg(target_os = "ios")]
pub fn init(app: &tauri::AppHandle) {
    ios::init(app);
}

/// Only iOS freezes the page like this (Android: #79).
#[cfg(not(target_os = "ios"))]
pub fn init(_app: &tauri::AppHandle) {}

#[cfg(target_os = "ios")]
mod ios {
    use std::ffi::c_void;
    use std::ptr::NonNull;
    use std::sync::Mutex;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send, MainThreadMarker};
    use objc2_foundation::{ns_string, NSError, NSNotification, NSNotificationCenter};
    use objc2_ui_kit::{
        UIApplication, UIApplicationDidEnterBackgroundNotification, UIBackgroundTaskIdentifier,
        UIBackgroundTaskInvalid,
    };
    use tauri::{AppHandle, Manager};

    use super::HOOK_BODY;

    /// The background task iOS is granting right now, if any. One at a time.
    static TASK: Mutex<Option<UIBackgroundTaskIdentifier>> = Mutex::new(None);

    pub fn init(app: &AppHandle) {
        let app = app.clone();
        let on_background =
            RcBlock::new(move |_note: NonNull<NSNotification>| entered_background(&app));
        // SAFETY: the name is UIKit's own constant; no sender filter; with no
        // queue the block runs on the thread that posts, which for this
        // notification is the main thread. The centre keeps the observer for
        // as long as the app runs, which is how long it is wanted.
        let _observer = unsafe {
            NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
                Some(UIApplicationDidEnterBackgroundNotification),
                None,
                None,
                &on_background,
            )
        };
    }

    /// iOS: "your app is now in the background". Main thread.
    fn entered_background(app: &AppHandle) {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let Some(window) = app.get_webview_window("main") else {
            return;
        };

        // Hidden, shown and hidden again within seconds: start afresh
        end(None);

        let time_is_up = RcBlock::new(|| end(None));
        let task = UIApplication::sharedApplication(mtm).beginBackgroundTaskWithName_expirationHandler(
            Some(ns_string!("doc-md sync")),
            Some(&time_is_up),
        );
        // SAFETY: a constant UIKit exports.
        if task == unsafe { UIBackgroundTaskInvalid } {
            // iOS grants no time right now. The page's own attempt as it was
            // hidden is all there is; the next time the app opens finishes it.
            return;
        }
        *TASK.lock().unwrap_or_else(|e| e.into_inner()) = Some(task);

        let asked = window.with_webview(move |webview| run_hook(webview.inner(), task));
        if asked.is_err() {
            end(Some(task));
        }
    }

    /// Call the page's hook and hold `task` until its promise settles.
    /// Main thread (`with_webview` runs its closure there).
    fn run_hook(webview: *mut c_void, task: UIBackgroundTaskIdentifier) {
        // SAFETY: on iOS Tauri hands out its WKWebView here, alive for as
        // long as the window is.
        let Some(webview) = (unsafe { webview.cast::<AnyObject>().as_ref() }) else {
            end(Some(task));
            return;
        };
        let finished = RcBlock::new(move |_result: *mut AnyObject, error: *mut NSError| {
            // SAFETY: WebKit passes nil or a valid NSError.
            if let Some(error) = unsafe { error.as_ref() } {
                eprintln!("[background] the page's hook failed: {}", error.localizedDescription());
            }
            end(Some(task));
        });
        // SAFETY: `callAsyncJavaScript:arguments:inFrame:inContentWorld:
        // completionHandler:` (iOS 14+; this app needs 15) takes the function
        // body, optional arguments, an optional frame (nil: the main one),
        // a content world and a block taking (id, NSError *). The page world
        // is where the app's own script, and so the hook, lives.
        unsafe {
            let world: Retained<AnyObject> = msg_send![class!(WKContentWorld), pageWorld];
            let _: () = msg_send![
                webview,
                callAsyncJavaScript: ns_string!(HOOK_BODY),
                arguments: Option::<&AnyObject>::None,
                inFrame: Option::<&AnyObject>::None,
                inContentWorld: &*world,
                completionHandler: &*finished,
            ];
        }
    }

    /// Give the background time back: `only` that task if it is still the
    /// current one (a late answer from an earlier hide must not end a newer
    /// task), or whichever is current.
    fn end(only: Option<UIBackgroundTaskIdentifier>) {
        let Some(mtm) = MainThreadMarker::new() else {
            // UIKit and WebKit call back on the main thread; anything else
            // would be a bug here. iOS ends the task itself when time is up.
            eprintln!("[background] asked to end a task off the main thread");
            return;
        };
        let task = {
            let mut current = TASK.lock().unwrap_or_else(|e| e.into_inner());
            match *current {
                Some(task) if only.map_or(true, |wanted| wanted == task) => {
                    *current = None;
                    task
                }
                _ => return,
            }
        };
        UIApplication::sharedApplication(mtm).endBackgroundTask(task);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The function the page registers on `window`.
    const HOOK: &str = "__docmdEnterBackground";

    #[test]
    fn the_page_and_the_native_side_name_the_same_hook() {
        let page = include_str!("../../src/lib/services/background.ts");
        assert!(
            page.contains(&format!("BACKGROUND_HOOK = \"{HOOK}\"")),
            "background.ts no longer registers `{HOOK}`"
        );
        assert!(HOOK_BODY.contains(&format!("window.{HOOK};")));
    }

    #[test]
    fn the_script_waits_for_the_hook_and_survives_a_page_without_one() {
        assert!(HOOK_BODY.contains("await hook()"));
        assert!(HOOK_BODY.contains("typeof hook === 'function'"));
        assert!(HOOK_BODY.trim_end().ends_with("return null;"));
    }
}
