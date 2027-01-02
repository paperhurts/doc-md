mod background;
mod commands;
mod copy_tree;
mod deleted;
mod keep_import;
#[cfg(desktop)]
mod quit;
#[cfg(target_os = "macos")]
mod quit_mac;
mod screenshot;
mod share_inbox;
mod sync;
mod transcription;
mod watcher;

use commands::{
    create_directory, create_file, delete_file, get_current_vault, list_files, read_file, read_files,
    rename_file, save_file, set_current_vault, write_binary_file,
};
use commands::vault::VaultState;
use deleted::{deleted_expire, deleted_list, deleted_put, deleted_remove, deleted_restore};
use keep_import::{
    keep_import_close, keep_import_copy, keep_import_pick, keep_import_read, keep_import_write,
};
use share_inbox::{
    share_inbox_discard, share_inbox_done, share_inbox_list, share_inbox_picture, share_inbox_read,
    share_inbox_retry, share_inbox_set_aside, share_inbox_write_note,
};
use screenshot::{
    cancel_capture, finish_capture, get_capture_frame, get_capture_shortcut_error,
    set_capture_shortcut, show_capture_overlay, trigger_capture,
};
use transcription::{
    download_transcription_model, get_transcription_models, start_transcription,
    stop_transcription,
};
use sync::{
    github_api, sync_confirm, sync_connect, sync_delete, sync_disconnect, sync_download_blob, sync_hash,
    sync_load_state, sync_read_text, sync_respell, sync_save_state, sync_scan, sync_status, sync_upload_blob,
    sync_write_text,
};
use watcher::{start_watching, stop_watching};
#[cfg(desktop)]
use tauri::menu::{Menu, MenuItem};
#[cfg(desktop)]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
#[cfg(desktop)]
use tauri::{AppHandle, Emitter};
use tauri::Manager;

/// Bring the main window forward, out of the tray if need be.
///
/// It is there as long as doc-md runs, only hidden at times: its page is
/// where sync, the tray's sticky toggle and the screenshots are looked after,
/// so it is never closed while something else keeps doc-md running
/// (`quit::close_main_window`, #190). The one time it is missing is
/// while doc-md is starting, and then it is on its way.
#[cfg(desktop)]
pub(crate) fn show_main_window(app: &AppHandle) {
    quit::stay(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg(desktop)]
fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Show doc-md", true, None::<&str>)?;
    let stickies = MenuItem::with_id(app, "toggle-stickies", "Toggle sticky notes", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit doc-md", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &stickies, &quit])?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("doc-md")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main_window(app),
            "toggle-stickies" => {
                // Frontend owns sticky-note state; it reacts to this event
                let _ = app.emit("toggle-stickies", ());
            }
            "quit" => quit::quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    // One running copy (#185). Closing the window only hides it, so a second
    // start is easy; two copies would both sync the vault, and Disconnect in
    // one would not reach the other. The second copy ends here, before it has
    // a window or has read anything, and the first one comes forward, out of
    // the tray if need be. "The same app" goes by the identifier: a plain
    // development build counts, one with an identifier of its own does not
    // (docs/TECHNICAL_CONTEXT.md). Has to be the first plugin.
    //
    // It may hear of a second start while the first is still busy with
    // `setup` below, so what `show_main_window` needs is there before that.
    #[cfg(desktop)]
    let builder = builder.manage(quit::QuitState::default()).plugin(tauri_plugin_single_instance::init(
        |app, _args, _cwd| show_main_window(app),
    ));

    builder
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();

            // Screenshot capture: global-shortcut plugin + default hotkey
            // (registration failure is stored for Settings, never fatal)
            #[cfg(desktop)]
            {
                handle.plugin(tauri_plugin_global_shortcut::Builder::new().build())?;
                screenshot::init(&handle);
            }

            #[cfg(all(desktop, feature = "transcription"))]
            app.manage(transcription::TranscriptionState::default());

            // Initialize vault state (loads last-used vault from config). Nothing
            // here may touch the vault itself: its drive can be busy or gone, and
            // the window does not answer before this function is done (#280)
            app.manage(VaultState::new(&handle));

            // Vault sync (#21): keychain, GitHub client, per-vault sync files
            app.manage(std::sync::Arc::new(sync::SyncHost::new(&handle)));

            // Google Keep import (#74): the export folder of an import in progress
            app.manage(keep_import::KeepImportState::default());

            // iOS: time to finish a sync after the app is put away (#21)
            background::init(&handle);

            // Desktop only: vault watcher state (empty until a vault is
            // opened) and the system tray (close-to-tray restore, sticky
            // toggle, quit). Neither exists on iOS/Android.
            #[cfg(desktop)]
            {
                app.manage(watcher::WatcherState::new());
                setup_tray(app)?;
                // Sync's clock: page timers stall in a hidden window (#21)
                sync::heartbeat::start(&handle);
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_files,
            read_file,
            read_files,
            save_file,
            create_file,
            write_binary_file,
            delete_file,
            rename_file,
            create_directory,
            get_current_vault,
            set_current_vault,
            start_watching,
            stop_watching,
            get_capture_frame,
            finish_capture,
            cancel_capture,
            show_capture_overlay,
            trigger_capture,
            #[cfg(desktop)]
            quit::ready_to_quit,
            #[cfg(desktop)]
            quit::is_quitting,
            #[cfg(desktop)]
            quit::close_main_window,
            set_capture_shortcut,
            get_capture_shortcut_error,
            get_transcription_models,
            download_transcription_model,
            start_transcription,
            stop_transcription,
            sync_connect,
            sync_confirm,
            sync_disconnect,
            sync_status,
            github_api,
            sync_scan,
            sync_hash,
            sync_read_text,
            sync_write_text,
            sync_delete,
            sync_respell,
            sync_upload_blob,
            sync_download_blob,
            sync_load_state,
            sync_save_state,
            keep_import_pick,
            keep_import_read,
            keep_import_copy,
            keep_import_write,
            keep_import_close,
            share_inbox_list,
            share_inbox_read,
            share_inbox_picture,
            share_inbox_write_note,
            share_inbox_done,
            share_inbox_set_aside,
            share_inbox_retry,
            share_inbox_discard,
            deleted_put,
            deleted_list,
            deleted_restore,
            deleted_remove,
            deleted_expire,
        ])
        .on_page_load(|webview, payload| {
            // A page that starts over knows nothing of what the one before
            // had under way, so nothing of it may go on by itself
            if webview.label() == "main" && payload.event() == tauri::webview::PageLoadEvent::Started {
                // An import: the export folder must not stay readable (#74)
                if let Some(state) = webview.try_state::<keep_import::KeepImportState>() {
                    state.forget();
                }
                // A connect that waits for an answer: nobody would hear it (#190)
                if let Some(host) = webview.try_state::<std::sync::Arc<sync::SyncHost>>() {
                    host.give_up_connects();
                }
                // A recording: the new page could not stop it (#190)
                #[cfg(all(desktop, feature = "transcription"))]
                transcription::end_session(webview.app_handle());
            }
        })
        .on_window_event(|window, event| {
            // However the capture overlay dies (finish, Escape, Alt+F4),
            // drop the frozen frame and restore the main window
            #[cfg(desktop)]
            if let tauri::WindowEvent::Destroyed = event {
                if window.label() == "capture" {
                    screenshot::on_overlay_destroyed(window.app_handle());
                }
                quit::window_gone(window.app_handle(), window.label());
            }
            #[cfg(not(desktop))]
            let _ = (window, event);
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            match _event {
                // ⌘Q, the Dock and signing out save first, too (#196)
                tauri::RunEvent::Ready => quit_mac::listen(_app),
                // macOS starts no second copy of an app that is running, so the
                // plugin above hears nothing there. It tells the running one.
                tauri::RunEvent::Reopen { .. } => show_main_window(_app),
                _ => {}
            }
        });
}
