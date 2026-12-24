//! Recently deleted, the Rust half (#174, docs/MOBILE.md → Recently deleted).
//!
//! A note deleted in the app is moved out of the vault into a folder of the
//! app's own and kept there for 30 days, so it can be put back. On a phone the
//! same happens to a note that was deleted on another device (`sync_delete`):
//!
//! ```text
//! <app data>/deleted/<vault id>/<entry id>/info.json      where it was, and when it was deleted
//! <app data>/deleted/<vault id>/<entry id>/item/<name>    the note itself
//! <app data>/deleted/<vault id>/<entry id>/too-old        when it was first found to be over its 30 days
//! <app data>/deleted/<vault id>/.gone-<entry id>/         an entry on its way out
//! ```
//!
//! Outside the vault on purpose: sync never sees it, and neither does another
//! program that uses the notes folder. On a phone both lie on the same volume,
//! so deleting and putting back are renames: the note keeps its bytes and its
//! date, and there is no moment in which it exists only by half.
//!
//! The promises, each with a test below:
//!
//! - **A note is moved or left alone.** If it cannot be moved here it stays
//!   in the vault and the caller hears why. It is never removed instead.
//! - **Putting back replaces nothing.** A name that is in use by now gets a
//!   number. Names that differ only in capitals are one name, for folders too,
//!   on every disk: other devices can hold only one of them (#184, #206).
//! - **What is kept can always be found.** `info.json` is written before the
//!   note moves. If it cannot be read later, the note is still listed and is
//!   put back at the top of the vault.
//! - **Nothing goes early.** Only `expire` (30 days, by the time in the entry)
//!   and `remove` (the person's word) delete anything. `expire` has to find a
//!   note too old twice, a day apart: a clock that is wrong for a moment must
//!   not empty the list.
//! - **Nothing outside is reached.** A path must lie in the open vault. An
//!   entry is named by its id, which can only be digits and one `-`; the page
//!   never sees or names a path in here. Links are not followed.
//! - Main window only.

use crate::commands::files::is_skipped_name;
use crate::commands::vault::{resolve_within, VaultState};
use crate::sync::{blocking, current_vault, files};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

const DELETED_DIR: &str = "deleted";
const INFO_FILE: &str = "info.json";
const ITEM_DIR: &str = "item";
const TOO_OLD_FILE: &str = "too-old";
/// An entry that is being removed is first renamed to this prefix plus its id.
const GONE_PREFIX: &str = ".gone-";
/// How long a deleted note is kept. The page says "30 days"; keep in step
/// with `KEPT_DAYS` in `src/lib/services/deleted.ts` (a test there checks).
const KEPT_DAYS: u64 = 30;
const DAY_MS: u64 = 24 * 60 * 60 * 1000;
/// The list shows a few lines of each note, not all of it.
const PREVIEW_BYTES: u64 = 4 * 1024;

/// `info.json`: what has to be known to put the note back.
#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Info {
    /// Vault-relative, `/`-separated.
    path: String,
    /// Milliseconds since 1970.
    deleted_at: u64,
}

/// One note in Recently deleted, for the list.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeletedNote {
    id: String,
    /// Where it was, vault-relative and `/`-separated.
    path: String,
    deleted_at: u64,
    /// The note's own date: when it was last edited.
    modified: Option<u64>,
    /// The start of its text.
    text: String,
}

/// What became of one note of a call: its entry id or its path in the vault,
/// or why it was left where it is. The reason names no note: it ends up in
/// the debug log.
#[derive(Debug, Serialize, PartialEq)]
pub struct Outcome {
    done: Option<String>,
    error: Option<String>,
    /// For a delete, with `error`: there was no note there any more.
    gone: bool,
}

impl From<Result<String, String>> for Outcome {
    fn from(result: Result<String, String>) -> Self {
        match result {
            Ok(done) => Outcome { done: Some(done), error: None, gone: false },
            Err(error) => Outcome { done: None, error: Some(error), gone: false },
        }
    }
}

fn millis(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH).ok().and_then(|d| u64::try_from(d.as_millis()).ok()).unwrap_or(0)
}

/// `<13 digits of milliseconds>-<number>`: sorts by time, and can never be
/// `.`, `..`, hidden, or a path.
fn is_id(id: &str) -> bool {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    id.split_once('-').is_some_and(|(time, n)| time.len() == 13 && n.len() <= 6 && digits(time) && digits(n))
}

/// The time in an id: what counts when `info.json` cannot be read.
fn id_time(id: &str) -> u64 {
    id.split_once('-').and_then(|(time, _)| time.parse().ok()).unwrap_or(0)
}

/// True for a real folder: not a link to one.
fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
}

/// The folder of the entry `id`, if there is one.
fn entry_dir(bin: &Path, id: &str) -> Result<PathBuf, String> {
    if !is_id(id) {
        return Err("Not a deleted note.".to_string());
    }
    let dir = bin.join(id);
    if is_real_dir(bin) && is_real_dir(&dir) {
        Ok(dir)
    } else {
        Err("This note is no longer in Recently deleted.".to_string())
    }
}

/// The ids of the entries in `bin`, newest first.
fn entry_ids(bin: &Path) -> Vec<String> {
    if !is_real_dir(bin) {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(bin) else {
        return Vec::new();
    };
    let mut ids: Vec<String> = entries
        .flatten()
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| is_id(name) && is_real_dir(&bin.join(name)))
        .collect();
    ids.sort_by(|a, b| b.cmp(a));
    ids
}

/// The note in an entry: the plain file in its `item` folder that has the
/// note's name. Another program may have left a file of its own there (Finder's
/// `.DS_Store`). When `info.json` cannot be read, any file that is not hidden.
fn item_of(entry: &Path) -> Option<PathBuf> {
    let dir = entry.join(ITEM_DIR);
    if !is_real_dir(&dir) {
        return None;
    }
    let is_file = |path: &PathBuf| fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file());
    let named = info_of(entry).and_then(|info| info.path.rsplit('/').next().map(|name| dir.join(name)));
    named.filter(is_file).or_else(|| {
        let hidden = |path: &PathBuf| path.file_name().is_none_or(|name| name.to_string_lossy().starts_with('.'));
        fs::read_dir(&dir).ok()?.flatten().map(|file| file.path()).find(|path| is_file(path) && !hidden(path))
    })
}

fn info_of(entry: &Path) -> Option<Info> {
    serde_json::from_str(&fs::read_to_string(entry.join(INFO_FILE)).ok()?).ok()
}

/// Make a new, empty entry. Its number moves on from `next` until the name is
/// free; a batch passes the same `next` along, so it does not start over at 1
/// for each of its notes.
fn new_entry(bin: &Path, now: u64, next: &mut u32) -> Result<(String, PathBuf), String> {
    fs::create_dir_all(bin).map_err(|e| format!("Recently deleted cannot be written: {}", e))?;
    while *next <= 999_999 {
        let id = format!("{now:013}-{next:06}");
        *next += 1;
        let dir = bin.join(&id);
        // `create_dir` fails if the name is taken, so an entry is never shared
        match fs::create_dir(&dir) {
            Ok(()) => return Ok((id, dir)),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Recently deleted cannot be written: {}", e)),
        }
    }
    Err("Recently deleted cannot be written: no free entry.".to_string())
}

/// Move the note at `path` (absolute, inside the vault `root`) into `bin`.
/// Returns its entry id. On any error the note is still where it was.
/// `next`: see `new_entry`.
fn put(root: &Path, bin: &Path, path: &str, now: u64, next: &mut u32) -> Result<String, String> {
    // A link is looked at before it is resolved: moving what it points to
    // would take away another note than the one that was named
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => {}
        Ok(_) => return Err("Only a note can be moved to Recently deleted.".to_string()),
        Err(e) if e.kind() == ErrorKind::NotFound => return Err("The note is not there any more.".to_string()),
        Err(e) => return Err(format!("The note cannot be read: {}", e)),
    }
    let note = resolve_within(root, path).map_err(|_| "The note is outside the notes folder.".to_string())?;
    let rel = note
        .strip_prefix(root)
        .ok()
        .and_then(|rel| rel.components().map(|c| c.as_os_str().to_str()).collect::<Option<Vec<_>>>())
        .map(|parts| parts.join("/"))
        .ok_or("The note's name cannot be read.")?;
    let name = note.file_name().ok_or("The note's name cannot be read.")?;

    let (id, entry) = new_entry(bin, now, next)?;
    let moved = serde_json::to_string(&Info { path: rel, deleted_at: now })
        .map_err(|e| e.to_string())
        .and_then(|info| fs::write(entry.join(INFO_FILE), info).map_err(|e| e.to_string()))
        .and_then(|()| fs::create_dir(entry.join(ITEM_DIR)).map_err(|e| e.to_string()))
        // Last, and one step: before it the note is in the vault, after it here
        .and_then(|()| fs::rename(&note, entry.join(ITEM_DIR).join(name)).map_err(|e| e.to_string()));
    match moved {
        Ok(()) => Ok(id),
        Err(e) => {
            remove_empty(&entry);
            Err(format!("The note could not be moved to Recently deleted: {}", e))
        }
    }
}

/// `put` for many notes, each by itself. A note that somebody else took away
/// before its turn is told from one that is still there and could not be moved.
fn put_all(root: &Path, bin: &Path, paths: &[String], now: u64) -> Vec<Outcome> {
    let mut next = 1;
    let nothing_at = |path: &str| fs::symlink_metadata(path).is_err_and(|e| e.kind() == ErrorKind::NotFound);
    paths
        .iter()
        .map(|path| {
            let outcome = Outcome::from(put(root, bin, path, now, &mut next));
            // With the notes folder itself out of reach, nobody knows
            let gone = outcome.error.is_some() && nothing_at(path) && is_real_dir(root);
            Outcome { gone, ..outcome }
        })
        .collect()
}

/// `put` for the one note a sync pass is deleting, because another device did.
pub(crate) fn put_one(root: &Path, bin: &Path, path: &str) -> Result<(), String> {
    put(root, bin, path, millis(SystemTime::now()), &mut 1).map(|_| ())
}

/// The first bytes of a file as text. A character cut in half at the end is left out.
fn start_of(path: &Path) -> String {
    let mut bytes = Vec::new();
    let read = fs::File::open(path).and_then(|file| file.take(PREVIEW_BYTES).read_to_end(&mut bytes));
    if read.is_err() {
        return String::new();
    }
    match std::str::from_utf8(&bytes) {
        Ok(text) => text.to_string(),
        Err(e) => String::from_utf8_lossy(&bytes[..e.valid_up_to()]).into_owned(),
    }
}

/// Everything in `bin`, the last deleted first.
fn list(bin: &Path) -> Vec<DeletedNote> {
    entry_ids(bin)
        .into_iter()
        .filter_map(|id| {
            let entry = bin.join(&id);
            let item = item_of(&entry)?;
            let name = item.file_name()?.to_string_lossy().into_owned();
            let info = info_of(&entry).unwrap_or(Info { path: name, deleted_at: id_time(&id) });
            Some(DeletedNote {
                path: info.path,
                deleted_at: info.deleted_at,
                modified: fs::metadata(&item).and_then(|meta| meta.modified()).ok().map(millis),
                text: start_of(&item),
                id,
            })
        })
        .collect()
}

/// `path`, then `path 2`, `path 3`, … with the extension kept.
fn numbered(rel: &str, n: u32) -> String {
    if n < 2 {
        return rel.to_string();
    }
    let name_start = rel.rfind('/').map_or(0, |i| i + 1);
    match rel[name_start..].rfind('.') {
        Some(dot) if dot > 0 => {
            let dot = name_start + dot;
            format!("{} {}{}", &rel[..dot], n, &rel[dot..])
        }
        _ => format!("{} {}", rel, n),
    }
}

/// Move `item` to `target` unless something has that name. `Ok(false)`: taken.
///
/// A rename would silently replace a file that appeared meanwhile; making a
/// second name for the note fails instead (as in `files::write_new`). Where
/// the volume has no hard links, look first and rename.
fn move_new(item: &Path, target: &Path) -> std::io::Result<bool> {
    if fs::symlink_metadata(target).is_ok() {
        return Ok(false);
    }
    match fs::hard_link(item, target) {
        // The note is in the vault. If the old name cannot be removed, the
        // entry goes with `take_away` a moment later
        Ok(()) => {
            let _ = fs::remove_file(item);
            Ok(true)
        }
        Err(e) if e.kind() == ErrorKind::AlreadyExists => Ok(false),
        Err(_) => fs::rename(item, target).map(|()| true),
    }
}

/// Put an entry back into the vault `root`: where it was, or at the top when
/// that place cannot be used. Returns where it is now, vault-relative.
fn restore(root: &Path, bin: &Path, id: &str) -> Result<String, String> {
    let entry = entry_dir(bin, id)?;
    let item = item_of(&entry).ok_or("This note is no longer in Recently deleted.")?;
    let name = item.file_name().and_then(|n| n.to_str()).ok_or("The note's name cannot be read.")?.to_string();
    let was = info_of(&entry).map(|info| info.path);

    let mut trouble = String::new();
    for home in [was, Some(name)].into_iter().flatten() {
        match restore_at(root, &item, &home) {
            Ok(path) => {
                take_away(bin, id);
                return Ok(path);
            }
            Err(e) => trouble = e,
        }
    }
    Err(format!("The note could not be put back: {}", trouble))
}

/// The names in a folder; none if there is no such folder.
fn names_in(dir: &Path) -> Vec<String> {
    let entries = fs::read_dir(dir).into_iter().flatten().flatten();
    entries.filter_map(|entry| entry.file_name().into_string().ok()).collect()
}

/// The folder `rel` (vault-relative, "" for the top) as the disk spells it
/// now: another device may have renamed it, in nothing but capitals, while
/// the note was away. A second folder beside it would never reach a computer.
fn folder_as_on_disk(root: &Path, rel: &str) -> String {
    let mut dir = root.to_path_buf();
    let mut spelled = Vec::new();
    for part in rel.split('/').filter(|part| !part.is_empty()) {
        let names = names_in(&dir);
        let mut alike = names.iter().filter(|name| {
            name.to_lowercase() == part.to_lowercase() && !is_skipped_name(name) && is_real_dir(&dir.join(name))
        });
        let now = match (alike.next(), alike.next()) {
            (Some(one), None) => one.clone(),
            // Not there, or more than one of them is: as it was
            _ => part.to_string(),
        };
        dir.push(&now);
        spelled.push(now);
    }
    spelled.join("/")
}

fn restore_at(root: &Path, item: &Path, home: &str) -> Result<String, String> {
    // A plain path downwards, or it is no place to put a note
    files::resolve(root, home).map_err(|_| "its folder cannot be used".to_string())?;
    let (folder, name) = home.rsplit_once('/').unwrap_or(("", home));
    let folder = folder_as_on_disk(root, folder);
    let home = if folder.is_empty() { name.to_string() } else { format!("{folder}/{name}") };
    let taken: HashSet<String> = names_in(&root.join(&folder)).iter().map(|name| name.to_lowercase()).collect();
    for n in 1..=9_999u32 {
        if taken.contains(&numbered(name, n).to_lowercase()) {
            continue;
        }
        let rel = numbered(&home, n);
        // Refuses `..`, links, and anything that is not inside the vault
        let target = match files::inside(root, &rel) {
            Ok(target) => target,
            // The disk takes it for another name that is there (they may
            // differ in more than capitals): taken
            Err(_) if fs::symlink_metadata(root.join(&rel)).is_ok() => continue,
            Err(_) => return Err("its folder cannot be used".to_string()),
        };
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        if move_new(item, &target).map_err(|e| e.to_string())? {
            return Ok(rel);
        }
    }
    Err("no free name".to_string())
}

/// Remove an entry: out of the list by one rename, then deleted. If that is
/// cut short, `expire` clears the rest.
fn take_away(bin: &Path, id: &str) -> bool {
    let gone = bin.join(format!("{GONE_PREFIX}{id}"));
    if fs::rename(bin.join(id), &gone).is_err() {
        return false;
    }
    let _ = fs::remove_dir_all(&gone);
    true
}

/// Remove an entry that has no note in it. One folder at a time: if there is
/// something in it after all, it stays.
fn remove_empty(entry: &Path) {
    let item = entry.join(ITEM_DIR);
    if fs::remove_dir(&item).is_err() && fs::symlink_metadata(&item).is_ok() {
        return;
    }
    for file in [INFO_FILE, TOO_OLD_FILE] {
        let _ = fs::remove_file(entry.join(file));
    }
    let _ = fs::remove_dir(entry);
}

/// Whether an entry goes now. Not when it is first found `too_old`: that is
/// only noted, and it goes when it is still too old a day or more later. If
/// it is not too old any more, the clock was wrong, and the note is dropped.
fn goes_now(entry: &Path, too_old: bool, now: u64) -> bool {
    let file = entry.join(TOO_OLD_FILE);
    if !too_old {
        let _ = fs::remove_file(&file);
        return false;
    }
    let since = fs::read_to_string(&file).ok().and_then(|text| text.parse::<u64>().ok());
    match since.filter(|since| *since <= now) {
        Some(since) => now - since >= DAY_MS,
        None => {
            let _ = fs::write(&file, now.to_string());
            false
        }
    }
}

/// Delete entries for good. Returns how many went.
fn remove(bin: &Path, ids: &[String]) -> usize {
    ids.iter().filter(|id| entry_dir(bin, id).is_ok() && take_away(bin, id)).count()
}

/// Delete what has been kept for 30 days, in every vault's folder: a vault
/// that is not opened again (or was moved, on a computer) would keep its
/// deleted notes for ever. Also clears what a cut-short removal or a
/// cut-short delete (an entry without a note) left behind.
fn expire(all: &Path, now: u64) -> usize {
    if !is_real_dir(all) {
        return 0;
    }
    let Ok(vaults) = fs::read_dir(all) else {
        return 0;
    };
    let mut expired = 0;
    for bin in vaults.flatten().map(|vault| vault.path()).filter(|path| is_real_dir(path)) {
        for id in entry_ids(&bin) {
            let entry = bin.join(&id);
            let age = |since: u64| now.saturating_sub(since);
            if item_of(&entry).is_none() {
                // Not a fresh one: a delete may be under way
                if age(id_time(&id)) > DAY_MS {
                    remove_empty(&entry);
                }
                continue;
            }
            let deleted_at = info_of(&entry).map_or(id_time(&id), |info| info.deleted_at);
            if goes_now(&entry, age(deleted_at) > KEPT_DAYS * DAY_MS, now) {
                expired += usize::from(take_away(&bin, &id));
            }
        }
        for left in fs::read_dir(&bin).into_iter().flatten().flatten() {
            let name = left.file_name();
            if name.to_string_lossy().starts_with(GONE_PREFIX) && is_real_dir(&left.path()) {
                let _ = fs::remove_dir_all(left.path());
            }
        }
    }
    expired
}

// ---------------------------------------------------------------- commands

fn main_window_only(window: &tauri::Window) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Deleted notes are only available in the main window.".to_string())
    }
}

pub(crate) fn all_deleted(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let data = app.path().app_data_dir().map_err(|e| format!("No app data folder: {}", e))?;
    Ok(data.join(DELETED_DIR))
}

/// Move notes to Recently deleted. Answers in the order asked; a note that
/// could not be moved is still in the vault, and the others are moved.
#[tauri::command]
pub async fn deleted_put(
    window: tauri::Window,
    app: tauri::AppHandle,
    vault_state: tauri::State<'_, VaultState>,
    paths: Vec<String>,
) -> Result<Vec<Outcome>, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    let bin = all_deleted(&app)?.join(&vault.id);
    blocking(move || Ok(put_all(&vault.root, &bin, &paths, millis(SystemTime::now())))).await
}

/// What is in Recently deleted for the open vault, the last deleted first.
#[tauri::command]
pub async fn deleted_list(
    window: tauri::Window,
    app: tauri::AppHandle,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<Vec<DeletedNote>, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    let bin = all_deleted(&app)?.join(&vault.id);
    blocking(move || Ok(list(&bin))).await
}

/// Put notes back into the vault. Answers in the order asked, with where each
/// one is now.
#[tauri::command]
pub async fn deleted_restore(
    window: tauri::Window,
    app: tauri::AppHandle,
    vault_state: tauri::State<'_, VaultState>,
    ids: Vec<String>,
) -> Result<Vec<Outcome>, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    let bin = all_deleted(&app)?.join(&vault.id);
    blocking(move || Ok(ids.iter().map(|id| restore(&vault.root, &bin, id).into()).collect())).await
}

/// Delete notes in Recently deleted for good. Returns how many were deleted.
#[tauri::command]
pub async fn deleted_remove(
    window: tauri::Window,
    app: tauri::AppHandle,
    vault_state: tauri::State<'_, VaultState>,
    ids: Vec<String>,
) -> Result<usize, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    let bin = all_deleted(&app)?.join(&vault.id);
    blocking(move || Ok(remove(&bin, &ids))).await
}

/// Delete what has been kept for 30 days. Returns how many notes that were.
#[tauri::command]
pub async fn deleted_expire(window: tauri::Window, app: tauri::AppHandle) -> Result<usize, String> {
    main_window_only(&window)?;
    let all = all_deleted(&app)?;
    blocking(move || Ok(expire(&all, millis(SystemTime::now())))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    const NOW: u64 = 1_798_100_000_000;

    /// A vault and the folder all deleted notes go to, side by side.
    struct Place {
        root: PathBuf,
        all: PathBuf,
        bin: PathBuf,
    }

    fn place(tag: &str) -> Place {
        let dir = std::env::temp_dir().join(format!("docmd-deleted-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("vault")).unwrap();
        let dir = fs::canonicalize(&dir).unwrap();
        let all = dir.join("data").join(DELETED_DIR);
        Place { root: dir.join("vault"), bin: all.join("mobile"), all }
    }

    impl Place {
        /// Write a note last edited an hour before 2026-12-23, and return its path.
        fn note(&self, rel: &str, text: &str) -> String {
            let path = self.root.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, text).unwrap();
            let file = fs::OpenOptions::new().write(true).open(&path).unwrap();
            file.set_modified(UNIX_EPOCH + Duration::from_millis(EDITED)).unwrap();
            path.to_string_lossy().into_owned()
        }
        fn put(&self, path: &str) -> Result<String, String> {
            put(&self.root, &self.bin, path, NOW, &mut 1)
        }
        fn restore(&self, id: &str) -> Result<String, String> {
            restore(&self.root, &self.bin, id)
        }
        fn read(&self, rel: &str) -> String {
            fs::read_to_string(self.root.join(rel)).unwrap()
        }
        fn ids(&self) -> Vec<String> {
            list(&self.bin).into_iter().map(|note| note.id).collect()
        }
    }

    const EDITED: u64 = 1_797_900_000_000;

    #[test]
    fn a_deleted_note_leaves_the_vault_and_comes_back_as_it_was() {
        let p = place("round-trip");
        let text = "# Übung\r\n\r\nkept to the byte\n";
        let path = p.note("lists/Old list.md", text);

        let id = p.put(&path).unwrap();
        assert!(!Path::new(&path).exists());
        assert_eq!(
            list(&p.bin),
            vec![DeletedNote {
                id: id.clone(),
                path: "lists/Old list.md".into(),
                deleted_at: NOW,
                modified: Some(EDITED),
                text: text.into(),
            }]
        );

        assert_eq!(p.restore(&id).unwrap(), "lists/Old list.md");
        assert_eq!(p.read("lists/Old list.md"), text);
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        assert_eq!(millis(modified), EDITED, "a note put back keeps its date");
        assert!(list(&p.bin).is_empty());
        assert_eq!(fs::read_dir(&p.bin).unwrap().count(), 0, "nothing is left behind");
    }

    #[test]
    fn notes_deleted_in_the_same_moment_do_not_get_in_each_others_way() {
        let p = place("same-name");
        let a = p.put(&p.note("a/Note.md", "first")).unwrap();
        let b = p.put(&p.note("b/Note.md", "second")).unwrap();
        assert_ne!(a, b);
        assert_eq!(p.restore(&b).unwrap(), "b/Note.md");
        assert_eq!(p.restore(&a).unwrap(), "a/Note.md");
        assert_eq!((p.read("a/Note.md"), p.read("b/Note.md")), ("first".into(), "second".into()));
    }

    #[test]
    fn putting_back_never_replaces_a_note() {
        let p = place("taken");
        let id = p.put(&p.note("Ideas.md", "old")).unwrap();
        p.note("Ideas.md", "new");
        p.note("Ideas 2.md", "newer");
        assert_eq!(p.restore(&id).unwrap(), "Ideas 3.md");
        assert_eq!(p.read("Ideas.md"), "new");
        assert_eq!(p.read("Ideas 2.md"), "newer");
        assert_eq!(p.read("Ideas 3.md"), "old");
    }

    #[test]
    fn a_name_that_differs_only_in_capitals_is_taken() {
        // On every disk: a computer could not hold both, and would leave one out
        let p = place("capitals");
        let id = p.put(&p.note("ideas.md", "old")).unwrap();
        p.note("Ideas.md", "new");
        assert_eq!(p.restore(&id).unwrap(), "ideas 2.md");
        assert_eq!(p.read("Ideas.md"), "new");
    }

    #[test]
    fn a_folder_that_has_other_capitals_by_now_is_the_same_folder() {
        let p = place("folder-capitals");
        let id = p.put(&p.note("inbox/lists/a.md", "old")).unwrap();
        fs::remove_dir_all(p.root.join("inbox")).unwrap();
        p.note("Inbox/Lists/b.md", "other");
        assert_eq!(p.restore(&id).unwrap(), "Inbox/Lists/a.md");
        assert_eq!(names_in(&p.root), ["Inbox"]);
        assert_eq!(p.read("Inbox/Lists/a.md"), "old");
    }

    #[test]
    fn a_folder_that_doc_md_never_shows_is_no_place_for_a_note() {
        let p = place("folder-hidden");
        let id = p.put(&p.note("Target/a.md", "old")).unwrap();
        fs::remove_dir_all(p.root.join("Target")).unwrap();
        fs::create_dir(p.root.join("target")).unwrap();
        let path = p.restore(&id).unwrap();
        assert!(!path.starts_with("target/"), "{path}");
        assert_eq!(p.read(&path), "old");
    }

    #[test]
    fn a_note_that_is_not_there_any_more_is_told_from_one_that_could_not_be_moved() {
        let p = place("gone");
        let path = p.note("a.md", "x");
        fs::remove_file(&path).unwrap();
        fs::create_dir(p.root.join("folder")).unwrap();
        let folder = p.root.join("folder").to_string_lossy().into_owned();
        let outcomes = put_all(&p.root, &p.bin, &[path, folder], NOW);
        assert_eq!(outcomes.iter().map(|o| (o.done.is_some(), o.gone)).collect::<Vec<_>>(), [(false, true), (false, false)]);
        // The notes folder itself out of reach says nothing about the note
        let elsewhere = p.root.join("not-here");
        let outcomes = put_all(&elsewhere, &p.bin, &[elsewhere.join("a.md").to_string_lossy().into_owned()], NOW);
        assert!(!outcomes[0].gone);
    }

    #[test]
    fn a_folder_that_is_gone_is_made_again() {
        let p = place("folder-gone");
        let id = p.put(&p.note("trips/2026/Lisbon.md", "x")).unwrap();
        fs::remove_dir_all(p.root.join("trips")).unwrap();
        assert_eq!(p.restore(&id).unwrap(), "trips/2026/Lisbon.md");
    }

    #[test]
    fn a_note_whose_folder_cannot_be_used_comes_back_at_the_top() {
        let p = place("folder-is-file");
        let id = p.put(&p.note("trips/Lisbon.md", "x")).unwrap();
        fs::remove_dir(p.root.join("trips")).unwrap();
        fs::write(p.root.join("trips"), "a file now").unwrap();
        assert_eq!(p.restore(&id).unwrap(), "Lisbon.md");
        assert_eq!(p.read("Lisbon.md"), "x");
        assert_eq!(p.read("trips"), "a file now");
    }

    #[test]
    fn a_note_that_cannot_be_moved_stays_in_the_vault() {
        let p = place("no-bin");
        let path = p.note("Keep me.md", "x");
        // Something else sits where the folder should be
        fs::create_dir_all(p.all.parent().unwrap()).unwrap();
        fs::write(&p.all, "not a folder").unwrap();
        assert!(p.put(&path).is_err());
        assert_eq!(p.read("Keep me.md"), "x");
    }

    #[cfg(unix)]
    #[test]
    fn a_failed_move_leaves_the_note_and_no_entry() {
        use std::os::unix::fs::PermissionsExt;
        let p = place("read-only");
        let path = p.note("locked/Keep me.md", "x");
        let locked = p.root.join("locked");
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o555)).unwrap();
        let result = p.put(&path);
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        let error = result.unwrap_err();
        assert!(!error.contains("Keep me"), "the reason goes to the log and names no note: {error}");
        assert_eq!(p.read("locked/Keep me.md"), "x");
        assert_eq!(fs::read_dir(&p.bin).unwrap().count(), 0);
    }

    /// As above, but where removing the note would work: only the move cannot,
    /// because its new path is longer than the system allows.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn a_note_whose_new_path_is_too_long_stays_in_the_vault() {
        let longest = if cfg!(target_os = "macos") { 1024 } else { 4096 };
        let p = place("too-long");
        let name = format!("{}.md", "n".repeat(200));
        let path = p.note(&name, "x");
        // Room for the entry and its info.json, none for item/<name>
        let mut bin = p.bin.clone();
        while bin.as_os_str().len() < longest - 120 {
            let left = longest - 120 - bin.as_os_str().len();
            bin.push("d".repeat(left.clamp(1, 200)));
        }
        let error = put(&p.root, &bin, &path, NOW, &mut 1).unwrap_err();
        assert!(error.contains("could not be moved"), "{error}");
        assert_eq!(p.read(&name), "x");
        assert_eq!(fs::read_dir(&bin).unwrap().count(), 0);
    }

    #[test]
    fn only_notes_inside_the_vault_can_be_deleted() {
        let p = place("outside");
        let outside = p.root.parent().unwrap().join("outside.md");
        fs::write(&outside, "not yours").unwrap();
        let up = p.root.join("../outside.md").to_string_lossy().into_owned();
        for path in [outside.to_str().unwrap(), &up, p.root.to_str().unwrap(), "", "nothing.md"] {
            assert!(p.put(path).is_err(), "{path}");
        }
        assert_eq!(fs::read_to_string(&outside).unwrap(), "not yours");
        assert!(p.root.is_dir());
        // Folders are for the computer's file list, later
        p.note("lists/A.md", "x");
        assert!(p.put(p.root.join("lists").to_str().unwrap()).is_err());
        assert_eq!(p.read("lists/A.md"), "x");
    }

    #[cfg(unix)]
    #[test]
    fn links_are_not_followed() {
        use std::os::unix::fs::symlink;
        let p = place("links");
        let outside = p.root.parent().unwrap().join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("secret.md"), "x").unwrap();
        let real = p.note("Real.md", "real");

        // A link to another note: that note stays
        symlink(&real, p.root.join("Link.md")).unwrap();
        assert!(p.put(p.root.join("Link.md").to_str().unwrap()).is_err());
        assert_eq!(p.read("Real.md"), "real");
        // A file reached through a linked folder that leads outside
        symlink(&outside, p.root.join("door")).unwrap();
        assert!(p.put(p.root.join("door/secret.md").to_str().unwrap()).is_err());
        assert!(outside.join("secret.md").exists());

        // Putting back does not write through a link either
        let id = p.put(&p.note("trips/Lisbon.md", "x")).unwrap();
        fs::remove_dir(p.root.join("trips")).unwrap();
        symlink(&outside, p.root.join("trips")).unwrap();
        assert_eq!(p.restore(&id).unwrap(), "Lisbon.md");
        assert!(!outside.join("Lisbon.md").exists());

        // An entry that is a link is no entry
        symlink(&outside, p.bin.join("1798100000000-000009")).unwrap();
        assert!(p.ids().is_empty());
        assert_eq!(remove(&p.bin, &["1798100000000-000009".into()]), 0);
        assert!(outside.join("secret.md").exists());
    }

    #[test]
    fn an_id_can_lead_nowhere_else() {
        let p = place("ids");
        let id = p.put(&p.note("A.md", "x")).unwrap();
        assert!(is_id(&id), "{id}");
        // A real entry of another vault: the one thing a forged id could reach
        let theirs = put(&p.root, &p.all.join("other"), &p.note("Theirs.md", "x"), NOW, &mut 1).unwrap();
        let reach = format!("../other/{theirs}");
        let forged = [
            reach.as_str(), "", ".", "..", "../other", "../../vault", "/", "info.json", "1798100000000", "1798100000000-",
            "-1", "1798100000000-1/..", "1798100000000-..", ".gone-1798100000000-000001", "179810000000a-1",
        ];
        for bad in forged {
            assert!(!is_id(bad), "{bad}");
            assert!(p.restore(bad).is_err(), "{bad}");
        }
        assert_eq!(remove(&p.bin, &forged.map(String::from)), 0);
        assert_eq!(p.ids(), vec![id]);
        assert!(p.root.is_dir());
        assert_eq!(list(&p.all.join("other")).len(), 1);
        assert!(!p.root.join("Theirs.md").exists());
    }

    #[test]
    fn a_forged_origin_cannot_lead_out_of_the_vault() {
        let p = place("forged-origin");
        for (n, origin) in ["../out.md", "/etc/out.md", "a/../../out.md", ""].iter().enumerate() {
            let id = p.put(&p.note("A.md", "x")).unwrap();
            let info = serde_json::to_string(&Info { path: origin.to_string(), deleted_at: NOW }).unwrap();
            fs::write(p.bin.join(&id).join(INFO_FILE), info).unwrap();
            let expected = if n == 0 { "A.md".to_string() } else { format!("A {}.md", n + 1) };
            assert_eq!(p.restore(&id).unwrap(), "A.md", "{origin}");
            // Make room for the next round
            fs::rename(p.root.join("A.md"), p.root.join(format!("kept-{expected}"))).unwrap();
        }
        assert!(!p.root.parent().unwrap().join("out.md").exists());
    }

    #[test]
    fn a_note_whose_origin_cannot_be_read_is_still_listed_and_put_back() {
        let p = place("bad-info");
        let id = p.put(&p.note("lists/A.md", "x")).unwrap();
        fs::write(p.bin.join(&id).join(INFO_FILE), "{ cut sho").unwrap();
        let listed = list(&p.bin);
        assert_eq!((listed[0].path.as_str(), listed[0].deleted_at), ("A.md", NOW));
        assert_eq!(p.restore(&id).unwrap(), "A.md");
    }

    #[test]
    fn deleting_for_good_takes_only_what_was_named() {
        let p = place("remove");
        let a = p.put(&p.note("A.md", "a")).unwrap();
        let b = p.put(&p.note("B.md", "b")).unwrap();
        assert_eq!(remove(&p.bin, &[a.clone(), a.clone()]), 1, "naming a note twice deletes it once");
        assert_eq!(p.ids(), vec![b.clone()]);
        assert!(p.restore(&a).is_err());
        assert_eq!(p.restore(&b).unwrap(), "B.md");
    }

    #[test]
    fn a_note_is_kept_for_thirty_days_and_not_longer() {
        let p = place("expire");
        let id = p.put(&p.note("A.md", "a")).unwrap();
        let limit = NOW + 30 * DAY_MS;
        assert_eq!(expire(&p.all, NOW), 0);
        assert_eq!(expire(&p.all, limit), 0);
        // A clock that was set back does not make a note old
        assert_eq!(expire(&p.all, NOW - 40 * DAY_MS), 0);
        assert_eq!(p.ids(), vec![id]);
        // Too old: noted at the first look, gone at the first one a day later
        assert_eq!(expire(&p.all, limit + 1), 0);
        assert_eq!(expire(&p.all, limit + DAY_MS), 0);
        assert_eq!(p.ids().len(), 1);
        assert_eq!(expire(&p.all, limit + 1 + DAY_MS), 1);
        assert!(p.ids().is_empty());
    }

    #[test]
    fn expiry_reaches_every_vault_and_what_was_cut_short() {
        let p = place("expire-all");
        let other = p.all.join("0123456789abcdef");
        put(&p.root, &other, &p.note("A.md", "a"), NOW - 31 * DAY_MS, &mut 1).unwrap();
        let kept = p.put(&p.note("B.md", "b")).unwrap();
        // A removal that was cut short, and a delete that was, two days ago and just now
        fs::create_dir_all(p.bin.join(".gone-1798000000000-000001/item")).unwrap();
        let old = format!("{:013}-000001", NOW - 2 * DAY_MS);
        fs::create_dir(p.bin.join(&old)).unwrap();
        let fresh = format!("{:013}-000009", NOW);
        fs::create_dir(p.bin.join(&fresh)).unwrap();

        assert_eq!(expire(&p.all, NOW), 0);
        assert_eq!(expire(&p.all, NOW + DAY_MS), 1, "only notes are counted");
        assert_eq!(fs::read_dir(&other).unwrap().count(), 0);
        assert_eq!(p.ids(), vec![kept]);
        assert!(!p.bin.join(".gone-1798000000000-000001").exists());
        assert!(!p.bin.join(&old).exists());
        assert!(p.bin.join(&fresh).exists(), "a delete may be under way");
    }

    #[test]
    fn a_clock_that_was_wrong_for_a_moment_deletes_nothing() {
        let p = place("clock");
        // Deleted today; the app is opened with the clock two months ahead, then put right
        let id = p.put(&p.note("A.md", "a")).unwrap();
        assert_eq!(expire(&p.all, NOW + 60 * DAY_MS), 0);
        assert_eq!(expire(&p.all, NOW + DAY_MS), 0);
        // ...and once more, weeks later: the first time does not count any more
        assert_eq!(expire(&p.all, NOW + 90 * DAY_MS), 0);
        assert_eq!(expire(&p.all, NOW + 2 * DAY_MS), 0);
        assert_eq!(p.ids(), vec![id]);
    }

    #[test]
    fn another_programs_file_in_an_entry_is_not_taken_for_the_note() {
        let p = place("stray");
        let id = p.put(&p.note("lists/A.md", "a")).unwrap();
        for stray in [".DS_Store", "0.txt"] {
            fs::write(p.bin.join(&id).join(ITEM_DIR).join(stray), "junk").unwrap();
        }
        assert_eq!(list(&p.bin)[0].text, "a");
        assert_eq!(p.restore(&id).unwrap(), "lists/A.md");
        assert_eq!(p.read("lists/A.md"), "a");
    }

    #[test]
    fn a_hidden_file_is_never_offered_as_a_note() {
        let p = place("hidden");
        let id = p.put(&p.note("A.md", "a")).unwrap();
        let entry = p.bin.join(&id);
        fs::write(entry.join(ITEM_DIR).join(".DS_Store"), "junk").unwrap();
        fs::remove_file(entry.join(ITEM_DIR).join("A.md")).unwrap();
        // With and without knowing what the note was called
        assert!(list(&p.bin).is_empty());
        fs::remove_file(entry.join(INFO_FILE)).unwrap();
        assert!(list(&p.bin).is_empty());
        assert!(p.restore(&id).is_err());
    }

    #[test]
    fn an_entry_that_only_looks_empty_is_not_removed() {
        let p = place("looks-empty");
        let old = p.bin.join(format!("{:013}-000001", NOW - 2 * DAY_MS));
        fs::create_dir_all(old.join(ITEM_DIR).join("a folder")).unwrap();
        fs::write(old.join(ITEM_DIR).join("a folder/Inside.md"), "x").unwrap();
        assert_eq!(expire(&p.all, NOW), 0);
        assert!(old.join(ITEM_DIR).join("a folder/Inside.md").exists());
    }

    #[test]
    fn nothing_deleted_yet_is_an_empty_list() {
        let p = place("empty");
        assert!(list(&p.bin).is_empty());
        assert_eq!(expire(&p.all, NOW), 0);
        assert_eq!(remove(&p.bin, &["1798100000000-000001".into()]), 0);
        assert!(!p.all.exists(), "looking makes no folder");
    }

    #[test]
    fn the_list_shows_the_start_of_a_long_note() {
        let p = place("preview");
        // An odd number of bytes before two-byte letters: the cut falls inside one
        let text = format!("x{}", "ü".repeat(PREVIEW_BYTES as usize));
        p.put(&p.note("Long.md", &text)).unwrap();
        let shown = &list(&p.bin)[0].text;
        assert!(text.starts_with(shown.as_str()));
        assert_eq!(shown.len(), PREVIEW_BYTES as usize - 1);
    }

    #[test]
    fn numbers_go_before_the_extension() {
        assert_eq!(numbered("a/b.md", 1), "a/b.md");
        assert_eq!(numbered("a/b.md", 2), "a/b 2.md");
        assert_eq!(numbered("a.b/c", 2), "a.b/c 2");
        assert_eq!(numbered("v1.2 notes.md", 3), "v1.2 notes 3.md");
    }
}
