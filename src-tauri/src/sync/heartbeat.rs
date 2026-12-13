//! A clock for sync that does not live in the page (desktop, #21).
//!
//! The page's own timers cannot be trusted once the window is hidden or
//! covered: the system slows them down or stops them, and a note edited on
//! another device then never arrived until the window was clicked (seen on
//! the Mac, 2026-12-12). So the time-based part of sync is driven from
//! here: once a minute the main window is told that a minute has passed,
//! and the page decides whether a pass is due (`heartbeat()` in
//! `src/lib/stores/sync.svelte.ts`).
//!
//! Phones do not run this: iOS freezes a hidden app whatever its clock
//! says. They sync as the app is hidden and shown (`background.rs`).

use std::time::Duration;

use tauri::{AppHandle, Emitter};

/// The event the main window listens for.
pub const EVENT: &str = "sync-heartbeat";
/// Often enough that "20 seconds after an edit" and "every 5 minutes" are
/// met to within a minute in a hidden window; rare enough to cost nothing.
const PERIOD: Duration = Duration::from_secs(60);

/// Start the clock. Call once, at set-up. Runs for as long as the app does.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("sync-heartbeat".into())
        .spawn(move || loop {
            std::thread::sleep(PERIOD);
            // Only the main window syncs. No window yet, or none any more: nothing to do
            let _ = app.emit_to("main", EVENT, ());
        });
    if let Err(e) = spawned {
        // Sync still runs on focus, on edits and on the page's own timers
        eprintln!("[sync] could not start the heartbeat: {e}");
    }
}
