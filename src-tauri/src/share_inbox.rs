//! The share inbox, the Rust half (#76, docs/MOBILE.md → Share into doc-md).
//!
//! On iOS another app hands text, a link or pictures to doc-md through the
//! Share Extension (`src-tauri/ios-share`). The extension is a separate
//! program that cannot see the notes folder. It writes one folder per share
//! into a container the two programs have in common (an App Group):
//!
//! ```text
//! <container>/share-inbox/<id>/item.json     what was shared
//! <container>/share-inbox/<id>/1.jpg …       its pictures, as they came
//! <container>/share-inbox/.tmp-…/            a share still being written
//! <container>/share-inbox/.gone-<id>/        an item on its way out
//! <container>/share-set-aside/<id>/          items that cannot become notes
//! ```
//!
//! An item appears by one rename of its finished folder, so nothing here ever
//! sees half an item. What an item means and how it becomes a note is decided
//! in TypeScript (`src/lib/services/shareInbox.ts`); this side does the file
//! work, because the container lies outside the vault, where no other command
//! reaches.
//!
//! What the page can do with these commands:
//!
//! - **Where they reach:** only this app's own share inbox. The container is
//!   found here, by asking iOS; the page never sees or names a path. An item
//!   is named by its id, which may only hold letters, digits and `-`, so no
//!   id can lead anywhere else. A picture is served only when a file of
//!   exactly that name is listed in the item's folder at that moment, as a
//!   plain file: no links, no sub-paths.
//! - **What they hand back:** what the person shared, which is on its way
//!   into the notes folder anyway.
//! - **What they change:** an item is removed (its note is written), moved
//!   to the set-aside folder, moved back, or, for set-aside items and on the
//!   person's word, deleted. Nothing outside the two folders is touched. An
//!   item is removed by one rename (to a `.gone-` name) and deleted after
//!   that, so a removal that is cut short never leaves half an item behind.
//! - **The note itself** is written with `sync::files::place`: inside the
//!   open vault, create-only, bound to the vault the run started in, and
//!   only as a `.md` file that is not hidden.
//! - Main window only. On every platform but iOS there is no inbox: the
//!   commands answer "nothing waiting".

use crate::commands::vault::VaultState;
use crate::sync::files::{place, Placed};
use crate::sync::{blocking, bound_vault};
use serde::Serialize;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// The App Group both the app and the extension are signed for. Keep in
/// step with the two `.entitlements` files and `ShareInboxKit` (a test in
/// `shareExtensionProject.test.ts` checks all of them).
#[cfg(any(target_os = "ios", test))]
const APP_GROUP: &str = "group.com.paperhurts.docmd";

const INBOX_DIR: &str = "share-inbox";
const ASIDE_DIR: &str = "share-set-aside";
const ITEM_FILE: &str = "item.json";
/// The extension writes into a folder with this prefix and renames it when done.
const UNFINISHED_PREFIX: &str = ".tmp-";
/// An item that is being removed is first renamed to this prefix plus its id.
const GONE_PREFIX: &str = ".gone-";

/// An `item.json` larger than this is not handed to the page. The page then
/// sets the item aside: it must not sit in the inbox, unreadable, for good.
const MAX_ITEM_BYTES: u64 = 16 * 1024 * 1024;
/// A picture is handed to the page through memory. It is sync's own limit
/// for a file (`MAX_FILE_BYTES` in `src/lib/sync/plan.ts`), which
/// `shareInbox.ts` uses as well (a test checks).
const MAX_PICTURE_BYTES: u64 = 50 * 1024 * 1024;
/// A share that was still being written a day ago will never be finished.
const UNFINISHED_MAX_AGE: Duration = Duration::from_secs(24 * 60 * 60);

/// What is in the inbox.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    /// False where there is no inbox: not iOS, or the app is not signed for the group.
    available: bool,
    /// Ids of the items that are waiting, oldest first.
    waiting: Vec<String>,
    /// Ids of the items that were set aside and are still kept.
    set_aside: Vec<String>,
}

/// A file in an item's folder, beside `item.json`.
#[derive(Debug, Serialize, PartialEq)]
pub struct ItemFile {
    name: String,
    size: u64,
}

/// One item as it lies in the inbox.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    /// The text of `item.json`; empty when it is `too_large`.
    json: String,
    /// The other plain files of the folder: its pictures.
    files: Vec<ItemFile>,
    /// `item.json` is larger than `MAX_ITEM_BYTES` and was not read.
    too_large: bool,
}

/// Letters, digits and `-` only: an id can never be `.`, `..`, hidden, or a path.
fn is_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// True for a real folder: not a link to one.
fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
}

/// True for a plain file: not a link, not a folder.
fn plain_file_size(path: &Path) -> Option<u64> {
    fs::symlink_metadata(path).ok().filter(|meta| meta.is_file()).map(|meta| meta.len())
}

/// The folder of the item `id` in `area`, if there is one.
fn item_dir(root: &Path, area: &str, id: &str) -> Result<PathBuf, String> {
    if !is_id(id) {
        return Err("Not a shared item.".to_string());
    }
    let area_dir = root.join(area);
    let dir = area_dir.join(id);
    // The area itself must be a real folder too: a link there would lead out
    if is_real_dir(&area_dir) && is_real_dir(&dir) {
        Ok(dir)
    } else {
        Err("No such shared item.".to_string())
    }
}

/// The names of the real sub-folders of `dir` that are ids; empty when `dir`
/// is not there (or is a link).
fn item_ids(dir: &Path) -> Vec<String> {
    if !is_real_dir(dir) {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut ids: Vec<String> = entries
        .flatten()
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| is_id(name) && is_real_dir(&dir.join(name)))
        .collect();
    // An id starts with its time, so this is oldest first
    ids.sort();
    ids
}

/// Clear out what is on its way out of `area`: folders a removal renamed to
/// a `.gone-` name and did not get to delete (the app was stopped), and, in
/// the inbox, shares that were never finished (the extension was stopped
/// while writing, a day or more ago). Nothing else is removed here.
fn sweep(root: &Path, area: &str, now: SystemTime) {
    let dir = root.join(area);
    if !is_real_dir(&dir) {
        return;
    }
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let path = entry.path();
        if !is_real_dir(&path) {
            continue;
        }
        let gone = name.starts_with(GONE_PREFIX);
        let abandoned = name.starts_with(UNFINISHED_PREFIX)
            && fs::symlink_metadata(&path)
                .and_then(|meta| meta.modified())
                .ok()
                .and_then(|modified| now.duration_since(modified).ok())
                .is_some_and(|age| age >= UNFINISHED_MAX_AGE);
        if gone || abandoned {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

/// Take the item folder `dir` (inside `area_dir`) away: one rename, which
/// either happened or did not, and then the delete, which may be cut short
/// without harm (`sweep` finishes it). Deleting in place could stop half
/// way, leaving an item without its pictures or pictures without an item.
fn remove_item(area_dir: &Path, dir: &Path, id: &str) -> Result<(), String> {
    let gone = area_dir.join(format!("{GONE_PREFIX}{id}"));
    // Left over from an earlier removal of the same id that was cut short
    if fs::symlink_metadata(&gone).is_ok() {
        fs::remove_dir_all(&gone).map_err(|e| format!("Delete error: {}", e))?;
    }
    fs::rename(dir, &gone).map_err(|e| format!("Delete error: {}", e))?;
    // The item is gone from the listing; what is left is only disk space
    let _ = fs::remove_dir_all(&gone);
    Ok(())
}

/// What is waiting and how much is set aside.
fn list(root: &Path) -> Listing {
    let inbox = root.join(INBOX_DIR);
    let waiting = item_ids(&inbox)
        .into_iter()
        // A folder without its item file is not an item (yet)
        .filter(|id| plain_file_size(&inbox.join(id).join(ITEM_FILE)).is_some())
        .collect();
    Listing { available: true, waiting, set_aside: item_ids(&root.join(ASIDE_DIR)) }
}

/// One waiting item: its JSON and the names and sizes of its other files.
fn read(root: &Path, id: &str) -> Result<Item, String> {
    let dir = item_dir(root, INBOX_DIR, id)?;
    let item_file = dir.join(ITEM_FILE);
    let too_large = match plain_file_size(&item_file) {
        Some(size) => size > MAX_ITEM_BYTES,
        None => return Err("No such shared item.".to_string()),
    };
    // Too large is an answer, not an error: an error would be met again at
    // every start, and the item would wait in the inbox for good
    let json = if too_large {
        String::new()
    } else {
        let bytes = fs::read(&item_file).map_err(|e| format!("Read error: {}", e))?;
        // Text that is not valid UTF-8 is handed on as it can be read; the
        // page then finds it is not an item and sets it aside, which keeps it
        String::from_utf8_lossy(&bytes).into_owned()
    };

    let mut files = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| format!("Read error: {}", e))?.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name == ITEM_FILE || name.starts_with('.') {
            continue;
        }
        if let Some(size) = plain_file_size(&entry.path()) {
            files.push(ItemFile { name, size });
        }
    }
    files.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(Item { json, files, too_large })
}

/// The bytes of one picture of a waiting item. `name` must be the name of a
/// plain file that is in the item's folder right now: it is looked up in the
/// folder's own listing, never joined to a path as it came.
fn picture(root: &Path, id: &str, name: &str) -> Result<Vec<u8>, String> {
    let item = read(root, id)?;
    let file = item
        .files
        .iter()
        .find(|file| file.name == name)
        .ok_or_else(|| "No such picture in the shared item.".to_string())?;
    if file.size > MAX_PICTURE_BYTES {
        return Err("The picture is too large to read.".to_string());
    }
    let path = item_dir(root, INBOX_DIR, id)?.join(&file.name);
    fs::read(&path).map_err(|e| format!("Read error: {}", e))
}

/// The item's note is written: remove the item. An item that is already
/// gone is fine (a second call after the first one was cut short).
fn done(root: &Path, id: &str) -> Result<(), String> {
    match item_dir(root, INBOX_DIR, id) {
        Ok(dir) => remove_item(&root.join(INBOX_DIR), &dir, id),
        Err(_) if is_id(id) => Ok(()),
        Err(e) => Err(e),
    }
}

/// Move a waiting item out of the inbox, and keep it.
fn set_aside(root: &Path, id: &str) -> Result<(), String> {
    let from = item_dir(root, INBOX_DIR, id)?;
    let aside = root.join(ASIDE_DIR);
    match fs::symlink_metadata(&aside) {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => return Err("The set-aside folder is not a folder.".to_string()),
        Err(e) if e.kind() == ErrorKind::NotFound => {
            fs::create_dir(&aside).map_err(|e| format!("Create dir error: {}", e))?;
        }
        Err(e) => return Err(format!("Cannot look at the set-aside folder: {}", e)),
    }
    let to = aside.join(id);
    if fs::symlink_metadata(&to).is_ok() {
        return Err("An item with this id is already set aside.".to_string());
    }
    fs::rename(&from, &to).map_err(|e| format!("Move error: {}", e))
}

/// Put every set-aside item back into the inbox, to be tried again. An item
/// whose id is in use there stays where it is. Returns how many moved.
fn retry(root: &Path) -> Result<usize, String> {
    let aside = root.join(ASIDE_DIR);
    let ids = item_ids(&aside);
    if ids.is_empty() {
        return Ok(0);
    }
    let inbox = root.join(INBOX_DIR);
    if fs::symlink_metadata(&inbox).is_err() {
        fs::create_dir(&inbox).map_err(|e| format!("Create dir error: {}", e))?;
    }
    if !is_real_dir(&inbox) {
        return Err("The share inbox is not a folder.".to_string());
    }
    let mut moved = 0;
    for id in ids {
        let to = inbox.join(&id);
        if fs::symlink_metadata(&to).is_err() && fs::rename(aside.join(&id), &to).is_ok() {
            moved += 1;
        }
    }
    Ok(moved)
}

/// Delete the set-aside items `ids`, for good: the ones the person was
/// asked about, and no item that was set aside since. An id that is not set
/// aside (any more) is passed over. Returns how many were deleted.
fn discard(root: &Path, ids: &[String]) -> Result<usize, String> {
    let aside = root.join(ASIDE_DIR);
    let mut deleted = 0;
    for id in ids {
        if let Ok(dir) = item_dir(root, ASIDE_DIR, id) {
            remove_item(&aside, &dir, id)?;
            deleted += 1;
        }
    }
    Ok(deleted)
}

/// True for a vault-relative path that names a note: a `.md` file, with no
/// hidden file or folder on the way. The page asks for `<folder>/<name>.md`;
/// nothing else is written for a share.
fn is_note_path(rel: &str) -> bool {
    rel.to_ascii_lowercase().ends_with(".md")
        && rel.split(['/', '\\']).all(|part| !part.is_empty() && !part.starts_with('.'))
}

/// The App Group container, where iOS has one for this app.
#[cfg(target_os = "ios")]
fn container() -> Option<PathBuf> {
    use objc2_foundation::{ns_string, NSFileManager};
    // Nil when the app is not signed for the group
    let url = NSFileManager::defaultManager()
        .containerURLForSecurityApplicationGroupIdentifier(ns_string!(APP_GROUP))?;
    Some(PathBuf::from(url.path()?.to_string()))
}

/// Only iOS has share extensions of this kind (Android: #79).
#[cfg(not(target_os = "ios"))]
fn container() -> Option<PathBuf> {
    None
}

const NO_INBOX: &str = "There is no share inbox on this device.";

fn main_window_only(window: &tauri::Window) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Shared items are only available in the main window.".to_string())
    }
}

/// What is waiting in the share inbox. Also clears out what a removal or an
/// unfinished share left behind (see `sweep`).
#[tauri::command]
pub async fn share_inbox_list(window: tauri::Window) -> Result<Listing, String> {
    main_window_only(&window)?;
    blocking(|| {
        Ok(match container() {
            Some(root) => {
                let now = SystemTime::now();
                sweep(&root, INBOX_DIR, now);
                sweep(&root, ASIDE_DIR, now);
                list(&root)
            }
            None => Listing { available: false, waiting: Vec::new(), set_aside: Vec::new() },
        })
    })
    .await
}

/// One waiting item: the text of its `item.json` and its other files.
#[tauri::command]
pub async fn share_inbox_read(window: tauri::Window, id: String) -> Result<Item, String> {
    main_window_only(&window)?;
    blocking(move || read(&container().ok_or(NO_INBOX)?, &id)).await
}

/// The bytes of one picture of a waiting item, as they were shared. They go
/// to the page as bytes, not as text: a photo is several megabytes.
#[tauri::command]
pub async fn share_inbox_picture(
    window: tauri::Window,
    id: String,
    name: String,
) -> Result<tauri::ipc::Response, String> {
    main_window_only(&window)?;
    let bytes = blocking(move || picture(&container().ok_or(NO_INBOX)?, &id, &name)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Write the note of a shared item at the vault-relative path `path`,
/// unless that name is in use. `modified` becomes the file's last-modified
/// time: the moment of the share, which the phone sorts by and sync carries.
#[tauri::command]
pub async fn share_inbox_write_note(
    window: tauri::Window,
    vault_state: tauri::State<'_, VaultState>,
    vault: String,
    path: String,
    text: String,
    modified: Option<u64>,
) -> Result<Placed, String> {
    main_window_only(&window)?;
    if !is_note_path(&path) {
        return Err("A shared item becomes a note: a .md file that is not hidden.".to_string());
    }
    let vault = bound_vault(&vault_state, &vault).await?;
    blocking(move || place(&vault.root, &path, text.as_bytes(), modified)).await
}

/// The item's note is written: remove the item from the inbox.
#[tauri::command]
pub async fn share_inbox_done(window: tauri::Window, id: String) -> Result<(), String> {
    main_window_only(&window)?;
    blocking(move || done(&container().ok_or(NO_INBOX)?, &id)).await
}

/// The item cannot become a note: move it out of the inbox, and keep it.
#[tauri::command]
pub async fn share_inbox_set_aside(window: tauri::Window, id: String) -> Result<(), String> {
    main_window_only(&window)?;
    blocking(move || set_aside(&container().ok_or(NO_INBOX)?, &id)).await
}

/// Put the set-aside items back into the inbox. Returns how many moved.
#[tauri::command]
pub async fn share_inbox_retry(window: tauri::Window) -> Result<usize, String> {
    main_window_only(&window)?;
    blocking(|| retry(&container().ok_or(NO_INBOX)?)).await
}

/// Delete the set-aside items `ids` for good. Returns how many were deleted.
#[tauri::command]
pub async fn share_inbox_discard(window: tauri::Window, ids: Vec<String>) -> Result<usize, String> {
    main_window_only(&window)?;
    blocking(move || discard(&container().ok_or(NO_INBOX)?, &ids)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "20261222T154501123Z-0a1b2c3d";
    const LATER: &str = "20261222T154901000Z-4e5f6071";

    /// A folder for one test, removed when the test ends, also when it fails:
    /// the process id in its name means that no later run finds it (#281).
    struct TempRoot(PathBuf);

    impl std::ops::Deref for TempRoot {
        type Target = Path;
        fn deref(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn temp_root(tag: &str) -> TempRoot {
        let dir = std::env::temp_dir().join(format!("docmd-share-inbox-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        TempRoot(fs::canonicalize(&dir).unwrap())
    }

    /// The names in a folder, sorted; empty when it is not there.
    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .map(|entries| entries.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default();
        names.sort();
        names
    }

    /// Put a finished item into `area`, the way the extension's rename does.
    fn put(root: &Path, area: &str, id: &str, json: &str, files: &[(&str, &[u8])]) -> PathBuf {
        let dir = root.join(area).join(id);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(ITEM_FILE), json).unwrap();
        for (name, bytes) in files {
            fs::write(dir.join(name), bytes).unwrap();
        }
        dir
    }

    #[test]
    fn an_inbox_that_was_never_written_to_is_empty() {
        let root = temp_root("empty");
        assert_eq!(list(&root), Listing { available: true, waiting: vec![], set_aside: vec![] });
        assert_eq!(retry(&root).unwrap(), 0);
        assert_eq!(discard(&root, &[ID.to_string()]).unwrap(), 0);
    }

    #[test]
    fn lists_finished_items_oldest_first_and_nothing_else() {
        let root = temp_root("list");
        put(&root, INBOX_DIR, LATER, "{}", &[]);
        put(&root, INBOX_DIR, ID, "{}", &[]);
        let inbox = root.join(INBOX_DIR);
        // A share still being written, a folder without its item file, a
        // stray file, a hidden folder, and a name that is not an id
        fs::create_dir_all(inbox.join(".tmp-abc")).unwrap();
        fs::write(inbox.join(".tmp-abc").join(ITEM_FILE), "{}").unwrap();
        fs::create_dir_all(inbox.join("20261222T160000000Z-00000000")).unwrap();
        fs::write(inbox.join("stray.json"), "{}").unwrap();
        fs::create_dir_all(inbox.join(".hidden")).unwrap();
        put(&root, INBOX_DIR, "not an id", "{}", &[]);
        put(&root, ASIDE_DIR, "20261222T150000000Z-aaaaaaaa", "{}", &[]);

        assert_eq!(
            list(&root),
            Listing {
                available: true,
                waiting: vec![ID.to_string(), LATER.to_string()],
                set_aside: vec!["20261222T150000000Z-aaaaaaaa".to_string()],
            }
        );
    }

    #[test]
    fn reads_an_item_and_names_its_pictures() {
        let root = temp_root("read");
        let dir = put(&root, INBOX_DIR, ID, r#"{"version":1}"#, &[("2.png", b"png"), ("1.jpg", b"jpeg!")]);
        fs::create_dir(dir.join("folder")).unwrap();
        fs::write(dir.join(".hidden"), "x").unwrap();

        let item = read(&root, ID).unwrap();

        assert_eq!(item.json, r#"{"version":1}"#);
        assert_eq!(
            item.files,
            vec![ItemFile { name: "1.jpg".into(), size: 5 }, ItemFile { name: "2.png".into(), size: 3 }]
        );
        assert_eq!(picture(&root, ID, "1.jpg").unwrap(), b"jpeg!");
    }

    #[test]
    fn text_that_is_not_utf8_is_still_handed_on_so_the_item_can_be_set_aside() {
        let root = temp_root("lossy");
        let dir = root.join(INBOX_DIR).join(ID);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(ITEM_FILE), [0xff, 0xfe, b'{']).unwrap();
        assert!(read(&root, ID).unwrap().json.ends_with('{'));
    }

    #[test]
    fn an_id_cannot_lead_out_of_the_inbox() {
        let root = temp_root("ids");
        put(&root, INBOX_DIR, ID, "{}", &[("1.jpg", b"x")]);
        fs::write(root.join("secret.txt"), "outside").unwrap();
        fs::create_dir_all(root.join("elsewhere")).unwrap();
        fs::write(root.join("elsewhere").join(ITEM_FILE), "{}").unwrap();

        for id in ["", ".", "..", "../elsewhere", "a/b", "a\\b", ".tmp-abc", "id with space", "id\0", &"a".repeat(81)] {
            assert!(read(&root, id).is_err(), "read {:?}", id);
            assert!(picture(&root, id, "1.jpg").is_err(), "picture {:?}", id);
            assert!(set_aside(&root, id).is_err(), "set_aside {:?}", id);
            assert!(done(&root, id).is_err(), "done {:?}", id);
        }
        assert!(root.join("secret.txt").exists());
        assert!(root.join("elsewhere").join(ITEM_FILE).exists());
        assert!(root.join(INBOX_DIR).join(ID).exists());
    }

    #[test]
    fn a_picture_name_cannot_lead_out_of_the_item() {
        let root = temp_root("names");
        put(&root, INBOX_DIR, ID, "{}", &[("1.jpg", b"x")]);
        put(&root, INBOX_DIR, LATER, "{}", &[("other.jpg", b"y")]);
        fs::write(root.join("secret.txt"), "outside").unwrap();

        let other = format!("../{LATER}/other.jpg");
        for name in ["", ".", "..", "../../secret.txt", other.as_str(), "item.json", "1.JPG", "1.jpg/", "/etc/passwd"] {
            assert!(picture(&root, ID, name).is_err(), "{:?}", name);
        }
    }

    #[cfg(unix)]
    #[test]
    fn links_are_never_followed() {
        use std::os::unix::fs::symlink;
        let root = temp_root("links");
        let outside = temp_root("links-outside");
        fs::write(outside.join("secret.jpg"), "outside").unwrap();
        fs::write(outside.join(ITEM_FILE), r#"{"outside":true}"#).unwrap();

        // A picture that is a link, and an item file that is a link
        let dir = put(&root, INBOX_DIR, ID, "{}", &[]);
        symlink(outside.join("secret.jpg"), dir.join("1.jpg")).unwrap();
        assert_eq!(read(&root, ID).unwrap().files, vec![]);
        assert!(picture(&root, ID, "1.jpg").is_err());

        let linked_item = root.join(INBOX_DIR).join(LATER);
        fs::create_dir_all(&linked_item).unwrap();
        symlink(outside.join(ITEM_FILE), linked_item.join(ITEM_FILE)).unwrap();
        assert!(read(&root, LATER).is_err());

        // An item folder that is a link to a folder elsewhere
        let linked_dir = "20261222T160000000Z-11111111";
        symlink(&*outside, root.join(INBOX_DIR).join(linked_dir)).unwrap();
        assert!(read(&root, linked_dir).is_err());
        assert!(done(&root, linked_dir).is_ok(), "an id with no real folder counts as already gone");
        assert!(set_aside(&root, linked_dir).is_err());

        assert_eq!(list(&root).waiting, vec![ID.to_string()]);
        assert!(outside.join("secret.jpg").exists());
        assert!(outside.join(ITEM_FILE).exists());
    }

    #[cfg(unix)]
    #[test]
    fn an_inbox_that_is_a_link_is_not_an_inbox() {
        use std::os::unix::fs::symlink;
        let root = temp_root("linked-inbox");
        let outside = temp_root("linked-inbox-outside");
        put(&outside, ".", ID, "{}", &[]);
        symlink(&*outside, root.join(INBOX_DIR)).unwrap();

        assert_eq!(list(&root).waiting, Vec::<String>::new());
        assert!(read(&root, ID).is_err());
        assert!(set_aside(&root, ID).is_err());
        assert!(outside.join(ID).join(ITEM_FILE).exists());
    }

    #[test]
    fn files_too_large_are_refused_before_they_are_read() {
        let root = temp_root("large");
        let dir = put(&root, INBOX_DIR, ID, "{}", &[]);
        // Sparse files: the size is what counts, not what is on disk
        fs::File::create(dir.join("huge.jpg")).unwrap().set_len(MAX_PICTURE_BYTES + 1).unwrap();
        assert_eq!(read(&root, ID).unwrap().files[0].size, MAX_PICTURE_BYTES + 1);
        assert!(picture(&root, ID, "huge.jpg").is_err());

        let big = root.join(INBOX_DIR).join(LATER);
        fs::create_dir_all(&big).unwrap();
        fs::File::create(big.join(ITEM_FILE)).unwrap().set_len(MAX_ITEM_BYTES + 1).unwrap();
        fs::write(big.join("1.jpg"), "x").unwrap();
        // Found in review: this used to be an error, met again at every
        // start, so the item waited in the inbox for good. Now the page is
        // told, and sets the item aside
        let item = read(&root, LATER).unwrap();
        assert!(item.too_large);
        assert_eq!(item.json, "");
        assert_eq!(item.files, vec![ItemFile { name: "1.jpg".into(), size: 1 }]);
        assert!(!read(&root, ID).unwrap().too_large);
    }

    #[test]
    fn done_removes_the_item_and_only_the_item() {
        let root = temp_root("done");
        put(&root, INBOX_DIR, ID, "{}", &[("1.jpg", b"x")]);
        put(&root, INBOX_DIR, LATER, "{}", &[]);

        done(&root, ID).unwrap();

        assert!(!root.join(INBOX_DIR).join(ID).exists());
        assert_eq!(list(&root).waiting, vec![LATER.to_string()]);
        // Asked again after a first call that was cut short: nothing to do
        done(&root, ID).unwrap();
    }

    #[test]
    fn set_aside_keeps_every_byte_and_retry_brings_it_back() {
        let root = temp_root("aside");
        put(&root, INBOX_DIR, ID, r#"{"version":9}"#, &[("1.jpg", b"picture")]);

        set_aside(&root, ID).unwrap();

        assert_eq!(list(&root), Listing { available: true, waiting: vec![], set_aside: vec![ID.to_string()] });
        let kept = root.join(ASIDE_DIR).join(ID);
        assert_eq!(fs::read_to_string(kept.join(ITEM_FILE)).unwrap(), r#"{"version":9}"#);
        assert_eq!(fs::read(kept.join("1.jpg")).unwrap(), b"picture");
        // It is no longer an item of the inbox
        assert!(read(&root, ID).is_err());

        assert_eq!(retry(&root).unwrap(), 1);
        assert_eq!(list(&root), Listing { available: true, waiting: vec![ID.to_string()], set_aside: vec![] });
        assert_eq!(picture(&root, ID, "1.jpg").unwrap(), b"picture");
    }

    #[test]
    fn set_aside_never_replaces_an_item_already_set_aside() {
        let root = temp_root("aside-twice");
        put(&root, ASIDE_DIR, ID, "first", &[]);
        put(&root, INBOX_DIR, ID, "second", &[]);

        assert!(set_aside(&root, ID).is_err());

        assert_eq!(fs::read_to_string(root.join(ASIDE_DIR).join(ID).join(ITEM_FILE)).unwrap(), "first");
        assert_eq!(fs::read_to_string(root.join(INBOX_DIR).join(ID).join(ITEM_FILE)).unwrap(), "second");
        // And retry leaves the set-aside one where it is while the name is in use
        assert_eq!(retry(&root).unwrap(), 0);
        assert_eq!(list(&root).set_aside, vec![ID.to_string()]);
    }

    #[test]
    fn discard_deletes_the_named_items_and_nothing_else() {
        let root = temp_root("discard");
        put(&root, ASIDE_DIR, ID, "{}", &[("1.jpg", b"x")]);
        // Set aside after the person was asked about the first one
        let since = "20261222T160000000Z-22222222";
        put(&root, ASIDE_DIR, since, "{}", &[]);
        put(&root, INBOX_DIR, LATER, "{}", &[]);

        // An id that is waiting, one that does not exist and one that is no id are passed over
        let asked = [ID.to_string(), LATER.to_string(), "20200101T000000000Z-00000000".to_string(), "../x".to_string()];
        assert_eq!(discard(&root, &asked).unwrap(), 1);

        assert_eq!(
            list(&root),
            Listing { available: true, waiting: vec![LATER.to_string()], set_aside: vec![since.to_string()] }
        );
        assert_eq!(names(&root.join(ASIDE_DIR)), vec![since.to_string()]);
    }

    // Found in review: deleting an item's folder in place can stop half way
    // (the app is killed), leaving an item without its pictures, which was
    // then set aside although its note existed, or pictures without an item,
    // which nothing ever cleared. Now an item leaves by one rename.
    #[test]
    fn a_removal_that_was_cut_short_leaves_no_half_item() {
        let root = temp_root("gone");
        let inbox = root.join(INBOX_DIR);
        put(&root, INBOX_DIR, ID, "{}", &[("1.jpg", b"x")]);
        put(&root, INBOX_DIR, LATER, "{}", &[]);

        // What a kill between the rename and the delete leaves: the item
        // under its ".gone-" name, here with half its files already deleted
        fs::rename(inbox.join(ID), inbox.join(format!("{GONE_PREFIX}{ID}"))).unwrap();
        fs::remove_file(inbox.join(format!("{GONE_PREFIX}{ID}")).join(ITEM_FILE)).unwrap();

        // It is not an item any more, whatever state it is in
        assert_eq!(list(&root).waiting, vec![LATER.to_string()]);
        assert!(read(&root, ID).is_err());
        // And the next look at the inbox clears it away, without waiting a day
        sweep(&root, INBOX_DIR, SystemTime::now());
        assert_eq!(names(&inbox), vec![LATER.to_string()]);
    }

    #[test]
    fn done_and_discard_leave_nothing_behind() {
        let root = temp_root("clean");
        put(&root, INBOX_DIR, ID, "{}", &[("1.jpg", b"x"), ("2.png", b"y")]);
        put(&root, ASIDE_DIR, LATER, "{}", &[("1.jpg", b"x")]);

        done(&root, ID).unwrap();
        assert_eq!(discard(&root, &[LATER.to_string()]).unwrap(), 1);

        assert_eq!(names(&root.join(INBOX_DIR)), Vec::<String>::new());
        assert_eq!(names(&root.join(ASIDE_DIR)), Vec::<String>::new());
    }

    #[test]
    fn a_leftover_of_an_earlier_removal_does_not_block_the_next_one() {
        let root = temp_root("gone-twice");
        let inbox = root.join(INBOX_DIR);
        fs::create_dir_all(inbox.join(format!("{GONE_PREFIX}{ID}"))).unwrap();
        fs::write(inbox.join(format!("{GONE_PREFIX}{ID}")).join("1.jpg"), "old").unwrap();
        put(&root, INBOX_DIR, ID, "{}", &[]);

        done(&root, ID).unwrap();

        assert_eq!(names(&inbox), Vec::<String>::new());
    }

    #[test]
    fn a_share_can_only_be_written_as_a_note() {
        for ok in ["2026-12-22 1545.md", "inbox/2026-12-22 1545.md", "a/b/Note.MD", "inbox\\x.md"] {
            assert!(is_note_path(ok), "{ok}");
        }
        for bad in [
            "", "note.txt", "inbox/picture.jpg", ".hidden.md", "inbox/.hidden.md", ".github/workflows/x.md",
            "inbox//x.md", "/x.md", "x.md/", "inbox/x.md.exe", ".md",
        ] {
            assert!(!is_note_path(bad), "{bad:?}");
        }
    }

    #[test]
    fn only_shares_left_unfinished_for_a_day_are_swept() {
        let root = temp_root("sweep");
        let inbox = root.join(INBOX_DIR);
        put(&root, INBOX_DIR, ID, "{}", &[]);
        fs::create_dir_all(inbox.join(".tmp-old")).unwrap();
        fs::write(inbox.join(".tmp-old").join("1.jpg"), "half").unwrap();
        fs::create_dir_all(inbox.join(".tmp-new")).unwrap();
        let now = SystemTime::now();

        // Just made: neither is old enough
        sweep(&root, INBOX_DIR, now);
        assert!(inbox.join(".tmp-old").exists() && inbox.join(".tmp-new").exists());

        // A day later, by the clock handed in
        sweep(&root, INBOX_DIR, now + UNFINISHED_MAX_AGE + Duration::from_secs(1));
        assert!(!inbox.join(".tmp-old").exists() && !inbox.join(".tmp-new").exists());
        // A finished item is never swept, however old
        assert!(inbox.join(ID).join(ITEM_FILE).exists());
    }

    #[test]
    fn the_page_and_this_side_agree_on_names_and_limits() {
        let page = include_str!("../../src/lib/services/shareInbox.ts");
        let sync = include_str!("../../src/lib/sync/plan.ts");
        assert!(
            page.contains("MAX_SHARE_PICTURE_BYTES = MAX_FILE_BYTES")
                && sync.contains("MAX_FILE_BYTES = 50 * 1024 * 1024"),
            "shareInbox.ts no longer has the picture limit this side enforces"
        );
        assert_eq!(MAX_PICTURE_BYTES, 50 * 1024 * 1024);
        assert!(page.contains("name !== \"item.json\""));
        assert_eq!(ITEM_FILE, "item.json");
        assert_eq!(APP_GROUP, "group.com.paperhurts.docmd");
    }
}
