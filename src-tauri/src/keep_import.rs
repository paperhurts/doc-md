//! Google Keep import, the Rust half (#74, docs/MOBILE.md → Google Keep import).
//!
//! What to import and how a note is converted is decided in TypeScript
//! (`src/lib/services/keepImport.ts`, `keepImportRun.ts`). This side does the
//! file work, because an export lies outside the vault, where no other
//! command reaches, and because imported files must never replace anything.
//!
//! The rules, each of which closes a way to misuse these commands from a
//! script running in the webview:
//!
//! - **Where it reads:** only the folder a person chose in the operating
//!   system's own dialog, which this side opens. The page cannot name a
//!   folder. Inside it, only the files that were listed at that moment, by
//!   exactly the name they were listed under: plain files directly in the
//!   folder, no links, and of the hidden files only notes (`.x.json`). A
//!   folder with no notes in it is not remembered at all. The folder is
//!   forgotten when the import ends and whenever the page reloads.
//! - **What it hands back:** the text of `.json` files (the notes). Any other
//!   visible plain file of that folder can be copied into the vault, which
//!   is what an import does with attachments; so what the page gains, for as
//!   long as an import lasts, is the visible files of that one folder. That
//!   is why a person has to choose it, in a dialog whose title says what it
//!   is for.
//! - **Where it writes:** inside the open vault, through the same path check
//!   sync uses (`sync::files::inside`), and only by *creating* files
//!   (`sync::files::write_new`). A name that is in use is reported, never
//!   replaced.
//! - Main window only, and writes name the vault they are meant for, so an
//!   import cannot carry on into a vault that was opened meanwhile.

use crate::commands::vault::VaultState;
use crate::sync::files::{self, NewFileError};
use crate::sync::{blocking, bound_vault};
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};

/// A note's JSON larger than this is not a note.
const MAX_NOTE_BYTES: u64 = 20 * 1024 * 1024;
/// Attachments are copied through memory; Keep's are photos and voice notes.
const MAX_ATTACHMENT_BYTES: u64 = 200 * 1024 * 1024;

const NO_FOLDER: &str = "No export folder is chosen. Start the import again.";

/// The export folder of an import, and exactly which files it offered when
/// it was chosen.
///
/// Later requests are answered only for those names, compared as text. That
/// is stricter than checking what a requested name looks like, and it has to
/// be: one file answers to several names. On Windows `.npmrc` can also be
/// opened as `NPMRC~1`, `photo.jpg:stream` opens a stream inside a file, and
/// where capitals do not count every file has many spellings. None of those
/// are in the listing, so none of them are served.
struct Chosen {
    folder: PathBuf,
    names: HashSet<String>,
}

impl Chosen {
    fn new(folder: PathBuf, listing: &Listing) -> Self {
        Self { folder, names: listing.files.iter().map(|f| f.name.clone()).collect() }
    }
}

/// The export folder of the import in progress. Set by the folder dialog,
/// cleared when the import is over.
#[derive(Default)]
pub struct KeepImportState {
    source: Mutex<Option<Arc<Chosen>>>,
}

impl KeepImportState {
    fn chosen(&self) -> Result<Arc<Chosen>, String> {
        self.source
            .lock()
            .map_err(|_| "The import's state is unusable.".to_string())?
            .clone()
            .ok_or_else(|| NO_FOLDER.to_string())
    }

    fn set(&self, chosen: Option<Chosen>) {
        if let Ok(mut source) = self.source.lock() {
            *source = chosen.map(Arc::new);
        }
    }

    /// Drop the chosen folder. Called when an import ends, and by `lib.rs`
    /// when the main window's page (re)loads: a page that starts over has no
    /// import in progress, so nothing should still be readable for it.
    pub fn forget(&self) {
        self.set(None);
    }
}

/// A file directly inside the export folder.
#[derive(Debug, Serialize, PartialEq)]
pub struct SourceFile {
    name: String,
    size: u64,
}

/// What the page learns about the chosen folder.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KeepSource {
    /// The folder's last two names (`Takeout/Keep`), enough to recognise it.
    /// Not the whole path: it would end up in a report someone may paste.
    folder: String,
    files: Vec<SourceFile>,
    /// Entries that are not in `files` although they might have been notes:
    /// links, and names that are not valid Unicode. Shown to the user, so
    /// that nothing in the folder goes missing without a word.
    left_out: usize,
}

/// The plain files of a folder, and how many entries were passed over.
#[derive(Debug, PartialEq)]
struct Listing {
    files: Vec<SourceFile>,
    left_out: usize,
}

/// How a create-only write ended.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Placed {
    Written,
    /// The name is in use by a file with exactly these bytes: already imported.
    Same,
    /// The name is in use by something else.
    Taken,
}

fn main_window_only(window: &tauri::Window) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Importing is only available in the main window.".to_string())
    }
}

fn is_json(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".json")
}

/// The `._name` twins macOS writes beside files on disks that cannot hold
/// its metadata. Never a note, whatever the name ends in.
fn is_apple_double(name: &str) -> bool {
    name.starts_with("._")
}

/// Whether a file of the folder is offered to the page at all. A hidden file
/// only when it is a note by its name (a note titled ".something" is
/// exported as ".something.json"). Everything else that starts with a dot
/// stays out of reach: should a folder be picked by mistake, its `.npmrc`,
/// `.netrc` or shell history are neither listed nor readable nor copyable.
fn is_offered(name: &str) -> bool {
    !name.starts_with('.') || (is_json(name) && !is_apple_double(name))
}

/// Every plain file directly in `dir` that an import may use (`is_offered`).
/// Sub-folders are not part of a Keep export and are passed by. Links, and
/// names that are not valid Unicode, cannot be read by name and are counted
/// as left out.
fn list_source(dir: &Path) -> Result<Listing, String> {
    let entries = fs::read_dir(dir).map_err(|e| format!("Cannot read the folder: {}", e))?;
    let mut files = Vec::new();
    let mut left_out = 0;
    for entry in entries {
        let entry = entry.map_err(|e| format!("Cannot read the folder: {}", e))?;
        // `symlink_metadata` describes a link itself, not what it points to
        let meta = fs::symlink_metadata(entry.path());
        match (entry.file_name().to_str(), meta) {
            (Some(name), Ok(meta)) if meta.is_file() => {
                if is_offered(name) {
                    files.push(SourceFile { name: name.to_string(), size: meta.len() });
                }
            }
            (_, Ok(meta)) if meta.is_dir() => {}
            _ => left_out += 1,
        }
    }
    files.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(Listing { files, left_out })
}

/// True when a folder holds at least one note file. A folder that holds none
/// is not a Keep export, and is not remembered as one.
fn has_notes(listing: &Listing) -> bool {
    listing.files.iter().any(|f| is_json(&f.name))
}

/// True for a folder that is really there, not a link to one.
fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
}

/// The folder that holds the notes, given the folder that was picked: the
/// folder itself, or `Keep` / `Takeout/Keep` inside it when it has no notes
/// of its own (picking the unzipped `Takeout` folder is an easy slip).
///
/// It never leaves the picked folder: a `Keep` or `Takeout` that is a link
/// to somewhere else is not stepped into.
fn keep_folder(picked: &Path) -> PathBuf {
    let holds_notes = |dir: &Path| list_source(dir).is_ok_and(|found| has_notes(&found));
    if holds_notes(picked) {
        return picked.to_path_buf();
    }
    let keep = picked.join("Keep");
    if is_real_dir(&keep) && holds_notes(&keep) {
        return keep;
    }
    let takeout = picked.join("Takeout");
    let nested = takeout.join("Keep");
    if is_real_dir(&takeout) && is_real_dir(&nested) && holds_notes(&nested) {
        return nested;
    }
    picked.to_path_buf()
}

/// The last two names of a path, `/`-separated.
fn short_name(folder: &Path) -> String {
    let names: Vec<String> = folder
        .components()
        .filter_map(|c| match c {
            Component::Normal(name) => Some(name.to_string_lossy().to_string()),
            _ => None,
        })
        .collect();
    names[names.len().saturating_sub(2)..].join("/")
}

/// The path of one file of the export, by name. The name has to be one that
/// was listed when the folder was chosen (see `Chosen`), and still be a
/// plain file directly in the folder.
fn source_file(chosen: &Chosen, name: &str, max_bytes: u64) -> Result<PathBuf, String> {
    let bad = || format!("Not a file of the export: {}", name);
    if !chosen.names.contains(name) {
        return Err(bad());
    }
    // Belt and braces: a listed name is already a plain file name
    let mut components = Path::new(name).components();
    let plain = matches!((components.next(), components.next()), (Some(Component::Normal(_)), None));
    if !plain || name.contains('/') || name.contains('\\') || name.contains('\0') {
        return Err(bad());
    }
    let path = chosen.folder.join(name);
    let meta = fs::symlink_metadata(&path).map_err(|_| bad())?;
    if !meta.is_file() {
        return Err(bad());
    }
    if meta.len() > max_bytes {
        return Err(format!("Too large to import: {}", name));
    }
    Ok(path)
}

/// One attachment of the export, by name. Attachments are never hidden
/// files, so a name that starts with a dot is refused (see `is_offered`).
fn attachment_file(chosen: &Chosen, name: &str) -> Result<PathBuf, String> {
    if name.starts_with('.') {
        return Err(format!("Not a file of the export: {}", name));
    }
    source_file(chosen, name, MAX_ATTACHMENT_BYTES)
}

/// The text of one note file of the export.
fn read_note(chosen: &Chosen, name: &str) -> Result<String, String> {
    if !is_json(name) || is_apple_double(name) {
        return Err(format!("Not a note of the export: {}", name));
    }
    let path = source_file(chosen, name, MAX_NOTE_BYTES)?;
    let bytes = fs::read(&path).map_err(|e| format!("Read error: {}", e))?;
    String::from_utf8(bytes).map_err(|_| format!("Not text: {}", name))
}

/// Create the vault file `rel` with `bytes`, unless the name is in use.
/// `root` must be the vault's canonical path.
fn place(root: &Path, rel: &str, bytes: &[u8], modified: Option<u64>) -> Result<Placed, String> {
    let target = files::resolve(root, rel)?;
    match fs::symlink_metadata(&target) {
        Ok(meta) => {
            // Something has this name. It only counts as "the same file" when
            // it is a plain file, reached by exactly this spelling and by no
            // link, holding exactly these bytes.
            let same = meta.is_file()
                // Sizes first: no need to read a large file to learn it is another one
                && meta.len() == bytes.len() as u64
                && files::inside(root, rel).is_ok()
                && fs::read(&target).is_ok_and(|existing| existing == bytes);
            Ok(if same { Placed::Same } else { Placed::Taken })
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {
            let checked = files::inside(root, rel)?;
            match files::write_new(&checked, bytes, modified) {
                Ok(()) => Ok(Placed::Written),
                // Something took the name between the look and the write
                Err(NewFileError::Exists) => Ok(Placed::Taken),
                Err(NewFileError::Other(message)) => Err(message),
            }
        }
        Err(e) => Err(format!("Cannot look at {}: {}", rel, e)),
    }
}

/// Ask for the export folder with the system's folder dialog.
#[cfg(desktop)]
fn pick_folder(app: &tauri::AppHandle) -> Result<Option<PathBuf>, String> {
    use tauri_plugin_dialog::DialogExt;
    match app
        .dialog()
        .file()
        .set_title("Choose the Keep folder of your Google Takeout export")
        .blocking_pick_folder()
    {
        Some(picked) => picked.into_path().map(Some).map_err(|e| format!("Cannot use that folder: {}", e)),
        None => Ok(None),
    }
}

#[cfg(mobile)]
fn pick_folder(_app: &tauri::AppHandle) -> Result<Option<PathBuf>, String> {
    Err("Importing from Google Keep is done in the desktop app.".to_string())
}

/// Let the user choose the export folder and list what is in it. Resolves to
/// `None` when the dialog was cancelled. The page never names a folder: the
/// only folder the other commands read is the one chosen here.
#[tauri::command]
pub async fn keep_import_pick(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, KeepImportState>,
) -> Result<Option<KeepSource>, String> {
    main_window_only(&window)?;
    state.set(None);
    let found = blocking(move || {
        let Some(picked) = pick_folder(&app)? else {
            return Ok(None);
        };
        let picked = fs::canonicalize(&picked).map_err(|e| format!("Cannot open that folder: {}", e))?;
        let folder = keep_folder(&picked);
        let listing = list_source(&folder)?;
        Ok(Some((folder, listing)))
    })
    .await?;
    let Some((folder, listing)) = found else {
        return Ok(None);
    };
    if !has_notes(&listing) {
        // Not a Keep export (the wrong folder was picked): nothing of it is
        // remembered, listed or readable. The app says so and offers to
        // choose again.
        return Ok(Some(KeepSource { folder: short_name(&folder), files: Vec::new(), left_out: 0 }));
    }
    // What is remembered is this listing: nothing that is not in it is served later
    state.set(Some(Chosen::new(folder.clone(), &listing)));
    Ok(Some(KeepSource { folder: short_name(&folder), files: listing.files, left_out: listing.left_out }))
}

/// The text of one `.json` file in the chosen folder.
#[tauri::command]
pub async fn keep_import_read(
    window: tauri::Window,
    state: tauri::State<'_, KeepImportState>,
    name: String,
) -> Result<String, String> {
    main_window_only(&window)?;
    let chosen = state.chosen()?;
    blocking(move || read_note(&chosen, &name)).await
}

/// Copy one file of the chosen folder to the vault-relative path `dest`,
/// unless that name is in use.
#[tauri::command]
pub async fn keep_import_copy(
    window: tauri::Window,
    state: tauri::State<'_, KeepImportState>,
    vault_state: tauri::State<'_, VaultState>,
    vault: String,
    name: String,
    dest: String,
    modified: Option<u64>,
) -> Result<Placed, String> {
    main_window_only(&window)?;
    let chosen = state.chosen()?;
    let vault = bound_vault(&vault_state, &vault).await?;
    blocking(move || {
        let source = attachment_file(&chosen, &name)?;
        let bytes = fs::read(&source).map_err(|e| format!("Read error: {}", e))?;
        place(&vault.root, &dest, &bytes, modified)
    })
    .await
}

/// Write a new note at the vault-relative path `path`, unless that name is
/// in use. `modified` becomes the file's last-modified time: the time the
/// note was last edited in Keep, which the phone sorts by and sync carries.
#[tauri::command]
pub async fn keep_import_write(
    window: tauri::Window,
    vault_state: tauri::State<'_, VaultState>,
    vault: String,
    path: String,
    text: String,
    modified: Option<u64>,
) -> Result<Placed, String> {
    main_window_only(&window)?;
    let vault = bound_vault(&vault_state, &vault).await?;
    blocking(move || place(&vault.root, &path, text.as_bytes(), modified)).await
}

/// The import is over: forget the export folder, so nothing can read from it
/// afterwards.
#[tauri::command]
pub async fn keep_import_close(
    window: tauri::Window,
    state: tauri::State<'_, KeepImportState>,
) -> Result<(), String> {
    main_window_only(&window)?;
    state.forget();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("docmd-keep-import-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(&dir).unwrap()
    }

    fn modified_ms(path: &Path) -> u64 {
        let time = fs::metadata(path).unwrap().modified().unwrap();
        time.duration_since(UNIX_EPOCH).unwrap().as_millis() as u64
    }

    fn names(files: &[SourceFile]) -> Vec<&str> {
        files.iter().map(|f| f.name.as_str()).collect()
    }

    /// The folder as an import would hold it: with the listing taken now.
    fn chosen(dir: &Path) -> Chosen {
        Chosen::new(dir.to_path_buf(), &list_source(dir).unwrap())
    }

    #[test]
    fn lists_the_plain_files_of_the_export_with_their_sizes() {
        let dir = temp_dir("list");
        fs::write(dir.join("Groceries.json"), "{}").unwrap();
        fs::write(dir.join("Groceries.html"), "<html>").unwrap();
        fs::write(dir.join("夏祭り 🎉.json"), "{}").unwrap();
        fs::write(dir.join("18c.aa.jpg"), [1u8, 2, 3]).unwrap();
        fs::write(dir.join(".DS_Store"), "x").unwrap();
        fs::create_dir_all(dir.join("subfolder")).unwrap();
        fs::write(dir.join("subfolder").join("inner.json"), "{}").unwrap();

        fs::write(dir.join(".starts with a dot.json"), "{}").unwrap();
        fs::write(dir.join("._Groceries.json"), [0u8, 5, 22, 7]).unwrap();
        fs::write(dir.join(".npmrc"), "secret=1").unwrap();

        let found = list_source(&dir).unwrap();

        // Of the hidden files only notes are listed (a note titled ".something"
        // is exported under such a name): never .DS_Store, a ._ twin, or a
        // dot-file that happens to sit in a folder picked by mistake
        assert_eq!(
            names(&found.files),
            [".starts with a dot.json", "18c.aa.jpg", "Groceries.html", "Groceries.json", "夏祭り 🎉.json"]
        );
        assert_eq!(found.files[1].size, 3);
        // A sub-folder is not part of a Keep export and is not counted as left out
        assert_eq!(found.left_out, 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn links_in_the_export_are_neither_listed_nor_read() {
        let dir = temp_dir("links");
        let elsewhere = temp_dir("links-elsewhere");
        fs::write(elsewhere.join("secret.json"), "{\"private\": true}").unwrap();
        std::os::unix::fs::symlink(elsewhere.join("secret.json"), dir.join("link.json")).unwrap();
        std::os::unix::fs::symlink(&elsewhere, dir.join("linked-folder")).unwrap();

        // Not listed, but counted: the user is told that something was left out
        let found = list_source(&dir).unwrap();
        assert!(found.files.is_empty());
        assert_eq!(found.left_out, 2);
        assert!(read_note(&chosen(&dir), "link.json").is_err());
        assert!(source_file(&chosen(&dir), "link.json", MAX_ATTACHMENT_BYTES).is_err());
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&elsewhere);
    }

    #[test]
    fn steps_into_the_keep_folder_when_takeout_was_picked() {
        let root = temp_dir("folder");
        let keep = root.join("Takeout").join("Keep");
        fs::create_dir_all(&keep).unwrap();
        fs::write(keep.join("Note.json"), "{}").unwrap();
        fs::write(root.join("Takeout").join("archive_browser.html"), "x").unwrap();

        // The Keep folder itself, the Takeout folder, and the folder the zip was opened in
        assert_eq!(keep_folder(&keep), keep);
        assert_eq!(keep_folder(&root.join("Takeout")), keep);
        assert_eq!(keep_folder(&root), keep);
        // A folder with no notes anywhere stays what it is (the app then says so)
        let empty = root.join("empty");
        fs::create_dir_all(&empty).unwrap();
        assert_eq!(keep_folder(&empty), empty);
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn never_steps_through_a_link_to_find_the_notes() {
        let elsewhere = temp_dir("folder-elsewhere");
        fs::create_dir_all(elsewhere.join("Keep")).unwrap();
        fs::write(elsewhere.join("Keep").join("Private.json"), "{}").unwrap();
        fs::write(elsewhere.join("Other.json"), "{}").unwrap();

        // `Keep` is a link to a folder outside the one that was picked
        let picked = temp_dir("folder-link-keep");
        std::os::unix::fs::symlink(&elsewhere, picked.join("Keep")).unwrap();
        assert_eq!(keep_folder(&picked), picked);

        // `Takeout` is a link, with a real-looking `Keep` behind it
        let picked_two = temp_dir("folder-link-takeout");
        std::os::unix::fs::symlink(&elsewhere, picked_two.join("Takeout")).unwrap();
        assert_eq!(keep_folder(&picked_two), picked_two);

        for dir in [&elsewhere, &picked, &picked_two] {
            let _ = fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn shows_only_the_end_of_the_folder_path() {
        assert_eq!(short_name(Path::new("/Users/someone/Downloads/Takeout/Keep")), "Takeout/Keep");
        assert_eq!(short_name(Path::new("/Keep")), "Keep");
        assert_eq!(short_name(Path::new("/")), "");
    }

    #[test]
    fn reads_a_note_by_its_plain_name_only() {
        let dir = temp_dir("read");
        fs::write(dir.join("Note.json"), "{\"title\": \"Note\"}").unwrap();
        fs::write(dir.join("Shouty.JSON"), "{}").unwrap();
        fs::write(dir.join("photo.jpg"), [0xffu8, 0xd8]).unwrap();
        fs::write(dir.join("binary.json"), [0xffu8, 0xfe, 0x00]).unwrap();
        fs::write(dir.join(".hidden.json"), "{\"title\": \".hidden\"}").unwrap();
        fs::create_dir_all(dir.join("folder.json")).unwrap();
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("sub").join("inner.json"), "{}").unwrap();
        let outside = dir.parent().unwrap().join(format!("docmd-keep-outside-{}.json", std::process::id()));
        fs::write(&outside, "{\"outside\": true}").unwrap();

        assert_eq!(read_note(&chosen(&dir), "Note.json").unwrap(), "{\"title\": \"Note\"}");
        assert_eq!(read_note(&chosen(&dir), "Shouty.JSON").unwrap(), "{}");
        assert_eq!(read_note(&chosen(&dir), ".hidden.json").unwrap(), "{\"title\": \".hidden\"}");
        fs::write(dir.join("._Note.json"), "{}").unwrap();

        let outside_name = outside.file_name().unwrap().to_string_lossy().to_string();
        for name in [
            "",
            "photo.jpg",
            "binary.json",
            "folder.json",
            "._Note.json",
            ".",
            "missing.json",
            "sub/inner.json",
            "sub\\inner.json",
            "./Note.json",
            "..",
            &format!("../{}", outside_name),
            &outside.to_string_lossy(),
            "nul\0.json",
        ] {
            assert!(read_note(&chosen(&dir), name).is_err(), "{:?} should be refused", name);
        }
        let _ = fs::remove_file(&outside);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn never_copies_a_hidden_file() {
        // Attachments of a Keep export are never hidden files. If the home
        // folder were picked by mistake, its dot-files (.npmrc, .netrc, shell
        // history) must not be copyable into the vault, where the page could
        // read them.
        let dir = temp_dir("hidden-copy");
        fs::write(dir.join(".npmrc"), "secret=1").unwrap();
        fs::write(dir.join(".note.json"), "{}").unwrap();
        fs::write(dir.join("photo.jpg"), [1u8]).unwrap();

        assert!(attachment_file(&chosen(&dir), ".npmrc").is_err());
        assert!(attachment_file(&chosen(&dir), ".note.json").is_err());
        assert!(attachment_file(&chosen(&dir), "photo.jpg").is_ok());
        // And a hidden file can only be read as a note when it is one by name
        assert!(read_note(&chosen(&dir), ".npmrc").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_names_from_the_listing_are_accepted() {
        // The check is not "does this name look harmless" but "was this exact
        // name offered when the folder was chosen". A file can be reached
        // under names that look nothing like its own: on Windows `.npmrc` also
        // answers to a short name such as `NPMRC~1`, `x.jpg:stream` opens a
        // stream inside x.jpg, and where capitals do not count every file has
        // many spellings.
        let dir = temp_dir("listed-only");
        fs::write(dir.join("Note.json"), "{}").unwrap();
        fs::write(dir.join("photo.jpg"), [1u8]).unwrap();
        fs::write(dir.join(".npmrc"), "secret=1").unwrap();
        let held = chosen(&dir);
        // Arrives after the folder was chosen
        fs::write(dir.join("Later.json"), "{}").unwrap();
        fs::write(dir.join("later.jpg"), [2u8]).unwrap();

        assert!(read_note(&held, "Note.json").is_ok());
        assert!(attachment_file(&held, "photo.jpg").is_ok());

        for name in ["Later.json", "note.json", "NOTE.JSON", "NOTE~1.JSO", "Note.json::$DATA"] {
            assert!(read_note(&held, name).is_err(), "{:?} should be refused", name);
        }
        for name in ["later.jpg", "PHOTO.JPG", "Photo.jpg", "NPMRC~1", "photo.jpg:stream", ".npmrc", "Note.json "] {
            assert!(attachment_file(&held, name).is_err(), "{:?} should be refused", name);
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_folder_without_notes_is_not_one_to_remember() {
        let dir = temp_dir("no-notes");
        fs::write(dir.join("holiday.jpg"), [1u8]).unwrap();
        fs::write(dir.join("todo.txt"), "x").unwrap();
        assert!(!has_notes(&list_source(&dir).unwrap()));

        fs::write(dir.join("Note.json"), "{}").unwrap();
        assert!(has_notes(&list_source(&dir).unwrap()));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_a_file_over_the_size_limit() {
        let dir = temp_dir("size");
        fs::write(dir.join("big.bin"), [0u8; 64]).unwrap();
        assert!(source_file(&chosen(&dir), "big.bin", 64).is_ok());
        assert!(source_file(&chosen(&dir), "big.bin", 63).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn places_a_new_file_with_its_folders_and_its_time() {
        let vault = temp_dir("place");
        let when = 1_707_673_510_000u64;

        assert_eq!(place(&vault, "keep/Groceries.md", b"- [ ] Milk\n", Some(when)).unwrap(), Placed::Written);

        let file = vault.join("keep").join("Groceries.md");
        assert_eq!(fs::read_to_string(&file).unwrap(), "- [ ] Milk\n");
        assert!(modified_ms(&file).abs_diff(when) < 2_000);
        let _ = fs::remove_dir_all(&vault);
    }

    #[test]
    fn never_replaces_a_file_and_knows_one_it_wrote_before() {
        let vault = temp_dir("place-taken");
        let file = vault.join("keep").join("Ideas.md");
        fs::create_dir_all(vault.join("keep")).unwrap();
        fs::write(&file, "my own note").unwrap();
        let an_hour_ago = std::time::SystemTime::now() - Duration::from_secs(3600);
        fs::File::options().write(true).open(&file).unwrap().set_modified(an_hour_ago).unwrap();
        let before = modified_ms(&file);

        // Other content: the name is taken, and the file is untouched down to its time
        assert_eq!(place(&vault, "keep/Ideas.md", b"from Keep", Some(1_000)).unwrap(), Placed::Taken);
        assert_eq!(fs::read_to_string(&file).unwrap(), "my own note");
        assert_eq!(modified_ms(&file), before);

        // The same content: already there, and still untouched
        assert_eq!(place(&vault, "keep/Ideas.md", b"my own note", Some(1_000)).unwrap(), Placed::Same);
        assert_eq!(modified_ms(&file), before);

        // A folder with that name is "taken" too
        fs::create_dir_all(vault.join("keep").join("Folder.md")).unwrap();
        assert_eq!(place(&vault, "keep/Folder.md", b"x", None).unwrap(), Placed::Taken);
        let _ = fs::remove_dir_all(&vault);
    }

    #[test]
    fn a_second_run_knows_notes_with_emoji_accents_and_other_scripts_in_their_names() {
        let vault = temp_dir("place-unicode");
        // Accents both ways: one composed character, and a letter plus a combining mark
        for rel in ["keep/🎉 Fête d'été — 夏祭り.md", "keep/Cafe\u{301} menu.md", "keep/Caf\u{e9} list.md"] {
            assert_eq!(place(&vault, rel, b"text", Some(1_000_000)).unwrap(), Placed::Written, "{rel}");
            assert_eq!(place(&vault, rel, b"text", Some(1_000_000)).unwrap(), Placed::Same, "{rel}");
            assert_eq!(place(&vault, rel, b"other", None).unwrap(), Placed::Taken, "{rel}");
        }
        assert_eq!(fs::read_dir(vault.join("keep")).unwrap().count(), 3);
        let _ = fs::remove_dir_all(&vault);
    }

    #[test]
    fn a_name_that_differs_only_in_capitals_is_taken_where_the_disk_says_so() {
        let vault = temp_dir("place-case");
        fs::create_dir_all(vault.join("keep")).unwrap();
        fs::write(vault.join("keep").join("Ideas.md"), "same text").unwrap();

        let result = place(&vault, "keep/ideas.md", b"same text", None).unwrap();

        if vault.join("keep").join("IDEAS.MD").exists() {
            // Capitals do not tell names apart here: never "same", never written
            assert_eq!(result, Placed::Taken);
            assert_eq!(fs::read_dir(vault.join("keep")).unwrap().count(), 1);
        } else {
            assert_eq!(result, Placed::Written);
        }
        let _ = fs::remove_dir_all(&vault);
    }

    #[test]
    fn refuses_to_place_anything_outside_the_vault() {
        let vault = temp_dir("place-out");
        for rel in ["", "../escape.md", "keep/../../escape.md", "/tmp/escape.md", "keep\\x.md", "./x.md"] {
            assert!(place(&vault, rel, b"x", None).is_err(), "{:?} should be refused", rel);
        }
        assert_eq!(fs::read_dir(&vault).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&vault);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_to_place_a_file_through_a_link() {
        let vault = temp_dir("place-link");
        let outside = temp_dir("place-link-outside");
        fs::write(outside.join("there.md"), "outside").unwrap();
        std::os::unix::fs::symlink(&outside, vault.join("keep")).unwrap();

        // A new name behind the link: refused. An existing one: "taken", and untouched.
        assert!(place(&vault, "keep/new.md", b"x", None).is_err());
        assert_eq!(place(&vault, "keep/there.md", b"outside", None).unwrap(), Placed::Taken);
        assert!(!outside.join("new.md").exists());
        assert_eq!(fs::read_to_string(outside.join("there.md")).unwrap(), "outside");
        let _ = fs::remove_dir_all(&vault);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn answers_have_the_shape_the_page_expects() {
        // src/lib/services/keepImportRun.ts: PlaceResult = "written" | "same" | "taken"
        assert_eq!(serde_json::to_string(&Placed::Written).unwrap(), "\"written\"");
        assert_eq!(serde_json::to_string(&Placed::Same).unwrap(), "\"same\"");
        assert_eq!(serde_json::to_string(&Placed::Taken).unwrap(), "\"taken\"");
        // src/lib/services/keepImportBackend.ts: KeepSource
        let source = KeepSource {
            folder: "Takeout/Keep".to_string(),
            files: vec![SourceFile { name: "Note.json".to_string(), size: 2 }],
            left_out: 1,
        };
        assert_eq!(
            serde_json::to_value(&source).unwrap(),
            serde_json::json!({
                "folder": "Takeout/Keep",
                "files": [{ "name": "Note.json", "size": 2 }],
                "leftOut": 1
            })
        );
    }

    #[test]
    fn the_chosen_folder_is_forgotten_when_the_import_closes() {
        let state = KeepImportState::default();
        assert_eq!(state.chosen().err(), Some(NO_FOLDER.to_string()));
        let listing = Listing { files: vec![SourceFile { name: "Note.json".to_string(), size: 2 }], left_out: 0 };
        state.set(Some(Chosen::new(PathBuf::from("/somewhere/Takeout/Keep"), &listing)));
        let held = state.chosen().unwrap();
        assert_eq!(held.folder, PathBuf::from("/somewhere/Takeout/Keep"));
        assert!(held.names.contains("Note.json"));
        state.forget();
        assert_eq!(state.chosen().err(), Some(NO_FOLDER.to_string()));
    }
}
