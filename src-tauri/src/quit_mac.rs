//! macOS asks an app whether it may quit, and can wait for the answer: on ⌘Q,
//! on Quit in the app's menu or in the Dock, and when somebody signs out,
//! restarts or shuts down (#196).
//!
//! The question goes to the app's delegate, as `applicationShouldTerminate:`.
//! The one that `tao`, the window library under Tauri, brings along does not
//! have that method, and then macOS ends the app on the spot, with everything
//! typed last still in the pages. So the method is added here, and
//! `quit.rs` does the rest, as for Quit in the tray menu.
//!
//! What macOS hears depends on who asks:
//! - Signing out, the Dock and other programs send an Apple Event: "later".
//!   macOS then waits for `answer`, and the sign-out with it.
//! - ⌘Q and the app's menu do not: "no", and doc-md ends by itself once all is
//!   saved. With "later", macOS would take doc-md for one that is ending, and
//!   say so to a sign-out that comes while the question of that ⌘Q is still on
//!   the screen. After "Go back", the sign-out would then wait for nothing.

use objc2::ffi::class_addMethod;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{sel, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply};
use objc2_foundation::NSAppleEventManager;
use std::sync::OnceLock;
use tauri::AppHandle;

/// For the method below, which gets nothing of ours from macOS.
static APP: OnceLock<AppHandle> = OnceLock::new();

/// Hear of it when macOS wants to end doc-md. Once, on the main thread, when
/// the app is ready: the delegate is there by then.
pub fn listen(app: &AppHandle) {
    let Some(main_thread) = MainThreadMarker::new() else { return };
    let Some(delegate) = NSApplication::sharedApplication(main_thread).delegate() else {
        return eprintln!("[quit] no app delegate: what is typed last is not saved on ⌘Q");
    };
    if APP.set(app.clone()).is_err() {
        return;
    }
    let delegate: &AnyObject = (*delegate).as_ref();
    let class: *const AnyClass = delegate.class();
    type Method = extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> NSApplicationTerminateReply;
    // SAFETY: `Imp` stands for a method of any signature. This one has that of
    // `applicationShouldTerminate:`, and the types say so: it returns an
    // NSUInteger (Q) and takes self (@), the selector (:) and the app (@).
    let added = unsafe {
        let method = std::mem::transmute::<Method, Imp>(should_terminate);
        class_addMethod(class.cast_mut(), sel!(applicationShouldTerminate:), method, c"Q@:@".as_ptr())
    };
    if !added.as_bool() {
        // It has one of its own by now. Ours stays out, and this file has to go
        eprintln!("[quit] the app delegate answers macOS itself: what is typed last may not be saved on ⌘Q");
    }
}

extern "C-unwind" fn should_terminate(_: *mut AnyObject, _: Sel, _: *mut AnyObject) -> NSApplicationTerminateReply {
    let waits = NSAppleEventManager::sharedAppleEventManager().currentAppleEvent().is_some();
    if !APP.get().is_some_and(|app| crate::quit::system_asks(app, waits)) {
        NSApplicationTerminateReply::TerminateNow
    } else if waits {
        NSApplicationTerminateReply::TerminateLater
    } else {
        NSApplicationTerminateReply::TerminateCancel
    }
}

/// The answer that macOS waits for since `should_terminate` said "later".
pub fn answer(app: &AppHandle, may_quit: bool) {
    let _ = app.run_on_main_thread(move || {
        if let Some(main_thread) = MainThreadMarker::new() {
            NSApplication::sharedApplication(main_thread).replyToApplicationShouldTerminate(may_quit);
        }
    });
}
