//! Recently deleted, the Rust half (#174, docs/MOBILE.md → Recently deleted).
//!
//! What is deleted in the app, a note, another file or a whole folder, is moved
//! out of the vault into a folder of the app's own and kept there for 30 days,
//! so it can be put back. The same happens to a note that was deleted on
//! another device (`sync_delete`):
//!
//! ```text
//! <app data>/deleted/<vault id>/<entry id>/info.json      where it was, and when it was deleted
//! <app data>/deleted/<vault id>/<entry id>/item/<name>    the note, file or folder itself
//! <app data>/deleted/<vault id>/<entry id>/coming/<name>  a copy that is still being made (another drive)
//! <app data>/deleted/<vault id>/<entry id>/too-old        when it was first found to be over its 30 days
//! <app data>/deleted/<vault id>/.gone-<entry id>/         an entry on its way out
//! ```
//!
//! Outside the vault on purpose: sync never sees it, and neither does another
//! program that uses the notes folder. Where both lie on the same volume, as
//! they do on a phone, deleting and putting back are renames: an item keeps its
//! bytes and its date, and there is no moment in which it exists only by half.
//!
//! **On a computer the notes can be on another drive**, where a rename does not
//! reach. Then an item is copied, and the original goes only after the two were
//! compared byte by byte:
//!
//! ```text
//! 1. copy to coming/, then call that item/: now it is in the list
//! 2. move the original aside, to <its folder>/.docmd-away-<entry id>/<name>
//! 3. compare; call that folder .docmd-gone-<entry id>/ and remove it, or give
//!    the original its name back and drop the entry
//! ```
//!
//! Putting back goes through `<its folder>/.docmd-back-<entry id>/` in the same
//! way. The app may end at any point in between; `tidy` finishes it when the
//! vault is opened again. These folders are hidden, and `files::scan` passes them
//! by without a word: to sync, a new hidden folder beside a missing one looks
//! like a folder that was renamed (#217), and it would bring the notes back.
//!
//! The promises, each with a test below:
//!
//! - **An item is moved or left alone.** If it cannot be moved here it stays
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
//!   never sees or names a path in here. Links are not followed: one that is
//!   deleted is kept as a link, and what it leads to stays where it is (#218).
//! - Main window only.

use crate::commands::files::is_skipped_name;
use crate::commands::vault::{entry_within, resolve_within, VaultState};
use crate::copy_tree::{
    bytes_up_to, copy, has_hidden_files, is_companion, is_covered, is_partly_in_icloud, new_private_folder,
    remove_folder, shown_files,
};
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
const COMING_DIR: &str = "coming";
const TOO_OLD_FILE: &str = "too-old";
/// An entry that is being removed is first renamed to this prefix plus its id.
const GONE_PREFIX: &str = ".gone-";
/// Folders of ours in the vault, for a moment, each named by this plus an entry
/// id, beside the item's own place. When the vault is on another drive: an
/// original that has been copied here, and a copy that is being put back.
const AWAY_MARK: &str = ".docmd-away-";
const BACK_MARK: &str = ".docmd-back-";
/// What may be removed, whatever else is or is not there any more: an original
/// that was compared with its copy, or a folder that is deleted for good
/// (`remove_whole`). A removal that stops halfway goes on with the next `tidy`.
const GONE_MARK: &str = ".docmd-gone-";
/// More than this is not copied to another drive: saving waits meanwhile.
const MOST_COPIED: u64 = 200 * 1024 * 1024;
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

/// What an entry holds.
#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Note,
    /// Any other file, or a link.
    File,
    Folder,
}

/// One entry of Recently deleted, for the list. Mostly a note, hence the name.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeletedNote {
    id: String,
    kind: Kind,
    /// Where it was, vault-relative and `/`-separated.
    path: String,
    deleted_at: u64,
    /// The file's own date: when it was last edited. Not for a folder.
    modified: Option<u64>,
    /// The start of a note's text; empty for anything else.
    text: String,
    /// How many files a folder has that doc-md shows; 1 for a file.
    files: usize,
    /// A folder has files that doc-md does not show.
    hidden: bool,
}

/// What became of one item of a call: its entry id or its path in the vault,
/// or why it was left where it is. The reason names no note: it ends up in
/// the debug log. For a delete the page puts it behind "could not be moved to
/// Recently deleted:".
#[derive(Debug, Default, Serialize, PartialEq)]
pub struct Outcome {
    done: Option<String>,
    error: Option<String>,
    /// For a delete, with `error`: there was nothing there any more.
    gone: bool,
    /// For a delete, with `error`: it cannot be kept, but it could be deleted
    /// for good. Not when something is in the way that would be in the way of
    /// that, too, or will be out of it in a moment.
    #[serde(rename = "forGood")]
    for_good: bool,
    /// For what was put back: each file that is in the vault again,
    /// vault-relative. Sync has to know them one by one (`putBack.ts`).
    files: Vec<String>,
}

impl From<Result<String, String>> for Outcome {
    fn from(result: Result<String, String>) -> Self {
        match result {
            Ok(done) => Outcome { done: Some(done), ..Default::default() },
            Err(error) => Outcome { error: Some(error), ..Default::default() },
        }
    }
}

/// Why an item was left where it is.
#[derive(Debug)]
struct Refused {
    why: String,
    /// See `Outcome::for_good`.
    for_good: bool,
}

impl<T: Into<String>> From<T> for Refused {
    fn from(why: T) -> Self {
        Refused { why: why.into(), for_good: false }
    }
}

/// There is no way to keep it.
fn cannot_be_kept(why: impl ToString) -> Refused {
    Refused { why: why.to_string(), for_good: true }
}

/// A rename or a copy did not work. There is no way to keep the item only if
/// it would be the same however often it is tried: no room, or a name or a
/// thing that this place cannot hold. Everything else may be over in a moment
/// (another program uses it, it is locked, the drive was unplugged), and then
/// nobody should be asked to give it up.
fn did_not_move(e: std::io::Error) -> Refused {
    match e.kind() {
        ErrorKind::StorageFull
        | ErrorKind::QuotaExceeded
        | ErrorKind::InvalidFilename
        // Two names in a folder that are one name here (`Plan.md`, `plan.md`)
        | ErrorKind::AlreadyExists
        | ErrorKind::Unsupported => cannot_be_kept(e),
        _ => e.to_string().into(),
    }
}

/// How something is moved between the vault and here. The real one is `DISK`;
/// in a test it can say, as the system does, that the two are on different
/// drives.
#[derive(Clone, Copy)]
struct Disk {
    rename: fn(&Path, &Path) -> std::io::Result<()>,
    link: fn(&Path, &Path) -> std::io::Result<()>,
    /// Where these two do not reach (`copy_tree::copy`).
    copy: fn(&Path, &Path) -> std::io::Result<()>,
}

const DISK: Disk =
    Disk { rename: |from, to| fs::rename(from, to), link: |from, to| fs::hard_link(from, to), copy };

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

/// What an entry holds: the thing in its `item` folder that has the name in
/// `info.json`. Another program may have left a file of its own there (Finder's
/// `.DS_Store`). When `info.json` cannot be read, anything that is not hidden.
fn item_of(entry: &Path) -> Option<PathBuf> {
    let dir = entry.join(ITEM_DIR);
    if !is_real_dir(&dir) {
        return None;
    }
    let is_there = |path: &PathBuf| fs::symlink_metadata(path).is_ok();
    // `resolve`: joined to the folder, "" would be the folder itself, and ".." the entry
    let named = info_of(entry).and_then(|info| files::resolve(&dir, info.path.rsplit('/').next()?).ok());
    named.filter(is_there).or_else(|| {
        let hidden = |path: &PathBuf| path.file_name().is_none_or(|name| name.to_string_lossy().starts_with('.'));
        fs::read_dir(&dir).ok()?.flatten().map(|file| file.path()).find(|path| !hidden(path))
    })
}

/// Links count as files: what they lead to is not looked at.
fn kind_of(item: &Path) -> Kind {
    let name = item.file_name().unwrap_or_default().to_string_lossy();
    match fs::symlink_metadata(item) {
        Ok(meta) if meta.is_dir() => Kind::Folder,
        // The page's rule for what a note is (`noteExt` in paths.ts)
        Ok(meta) if meta.is_file() && (name.ends_with(".md") || name.ends_with(".markdown")) => Kind::Note,
        _ => Kind::File,
    }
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

/// Move what is at `path` (absolute, inside the vault `root`) into `bin`: a
/// file, a folder with everything in it, or a link. Returns its entry id. On
/// any error it is still where it was. `next`: see `new_entry`.
fn put(root: &Path, bin: &Path, path: &str, now: u64, next: &mut u32, disk: Disk) -> Result<String, Refused> {
    // A link is looked at before it is resolved: moving what it points to
    // would take away another note than the one that was named
    let link = match fs::symlink_metadata(path) {
        Ok(meta) => meta.file_type().is_symlink(),
        Err(e) if e.kind() == ErrorKind::NotFound => return Err("it is not there any more".into()),
        Err(e) => return Err(format!("it cannot be read: {}", e).into()),
    };
    let item = if link { entry_within(root, path) } else { resolve_within(root, path) }
        .map_err(|_| "it is outside the notes folder")?;
    let rel = item
        .strip_prefix(root)
        .ok()
        .and_then(|rel| rel.components().map(|c| c.as_os_str().to_str()).collect::<Option<Vec<_>>>())
        .map(|parts| parts.join("/"))
        .ok_or("its name cannot be read")?;
    if rel.is_empty() {
        return Err("it is the notes folder itself".into());
    }
    let name = item.file_name().ok_or("its name cannot be read")?;
    // Possible on a Mac and on Linux. No path of ours can have it (`files::resolve`)
    if name.to_string_lossy().contains('\\') {
        return Err(cannot_be_kept("there is a \\ in its name, so doc-md could not put it back"));
    }
    if is_real_dir(&item) && is_partly_in_icloud(&item) {
        return Err("part of it is only in iCloud, and has to be downloaded first".into());
    }

    let (id, entry) = new_entry(bin, now, next).map_err(cannot_be_kept)?;
    let moved = serde_json::to_string(&Info { path: rel, deleted_at: now })
        .map_err(cannot_be_kept)
        .and_then(|info| fs::write(entry.join(INFO_FILE), info).map_err(cannot_be_kept))
        .and_then(|()| fs::create_dir(entry.join(ITEM_DIR)).map_err(cannot_be_kept))
        // Last, and one step: before it the item is in the vault, after it here
        .and_then(|()| {
            (disk.rename)(&item, &entry.join(ITEM_DIR).join(name)).or_else(|e| match e.kind() {
                ErrorKind::CrossesDevices => put_from_another_drive(&item, bin, &id, disk),
                _ => Err(did_not_move(e)),
            })
        });
    match moved {
        Ok(()) => Ok(id),
        Err(e) => {
            remove_empty(&entry);
            Err(e)
        }
    }
}

/// `put` where a rename does not reach: see the top of this file. The entry is
/// there, with an empty `item` folder. On any error the item is where it was,
/// and what was copied is gone again.
fn put_from_another_drive(item: &Path, bin: &Path, id: &str, disk: Disk) -> Result<(), Refused> {
    let name = item.file_name().ok_or("its name cannot be read")?;
    let entry = bin.join(id);
    let coming = entry.join(COMING_DIR);
    let copied = bytes_up_to(item, MOST_COPIED).map_err(did_not_move).and_then(|bytes| {
        if bytes > MOST_COPIED {
            let most = MOST_COPIED / 1024 / 1024;
            return Err(cannot_be_kept(format!("it is on another drive, and has more than {most} MB")));
        }
        new_private_folder(&coming).and_then(|()| (disk.copy)(item, &coming.join(name))).map_err(did_not_move)
    });
    if let Err(e) = copied {
        // The original has not been touched: this is only a part of a copy
        let _ = remove_folder(&coming);
        return Err(e);
    }
    // In the list from here on, so the original is never the only one that is
    // out of sight
    fs::remove_dir(entry.join(ITEM_DIR))
        .and_then(|()| fs::rename(&coming, entry.join(ITEM_DIR)))
        .map_err(|e| {
            let _ = remove_folder(&coming);
            did_not_move(e)
        })?;
    let away = item.with_file_name(format!("{AWAY_MARK}{id}"));
    if let Err(e) = fs::create_dir(&away).and_then(|()| fs::rename(item, away.join(name))) {
        let _ = fs::remove_dir(&away);
        take_away(bin, id);
        return Err(e.to_string().into());
    }
    if finish_away(&away, bin, id) {
        return Ok(());
    }
    // It has its place again (or is still aside, and `tidy` tries once more).
    // Nothing of it was removed, so the older copy is not needed
    if !is_real_dir(&away) {
        take_away(bin, id);
    }
    Err("it was changed, or used by another program, while it was being copied".into())
}

/// Finish with an original that was moved aside (`AWAY_MARK`): remove it if
/// all of it is in the entry `id`, or else put it back in its place. False if
/// it was put back.
///
/// Also if there is no such entry: then this is the folder of another computer
/// that uses the same drive, or something is not as it should be. What comes
/// back once too often can be deleted again. For the same reason the entry is
/// left alone here.
fn finish_away(away: &Path, bin: &Path, id: &str) -> bool {
    let copy = entry_dir(bin, id).map(|entry| entry.join(ITEM_DIR));
    let gone = away.with_file_name(format!("{GONE_MARK}{id}"));
    // With this name it goes, also when the entry is gone by then. Without it,
    // what a removal leaves (something in it is protected, or in use) would
    // come back as soon as the entry has been deleted for good
    if copy.is_ok_and(|copy| is_covered(away, &copy)) && fs::rename(away, &gone).is_ok() {
        let _ = remove_folder(&gone);
        return true;
    }
    let Some(home) = away.parent() else { return false };
    // All looked at before the first one moves: a companion moves with its file
    let inside = fs::read_dir(away).into_iter().flatten().flatten();
    let originals: Vec<_> = inside.filter(|entry| !is_companion(&entry.path())).collect();
    for original in originals {
        let name = original.file_name().to_string_lossy().into_owned();
        let folder = is_real_dir(&original.path());
        let mut places = (1..=9_999).map(|n| home.join(numbered(&name, n, folder)));
        let _ = places.any(|place| !matches!(move_new(&original.path(), &place, DISK), Ok(false)));
    }
    // Leaves a folder that has something in it
    let _ = fs::remove_dir(away);
    false
}

/// `put` for many items, each by itself. One that somebody else took away
/// before its turn is told from one that is still there and could not be moved.
///
/// Nobody of ours writes to an item while it is being moved (`files::alone`):
/// a sticky note could otherwise save into one that has just been compared.
fn put_all(root: &Path, bin: &Path, paths: &[String], now: u64) -> Vec<Outcome> {
    let mut next = 1;
    let nothing_at = |path: &str| fs::symlink_metadata(path).is_err_and(|e| e.kind() == ErrorKind::NotFound);
    paths
        .iter()
        .map(|path| {
            match files::alone(|| put(root, bin, path, now, &mut next, DISK)) {
                Ok(id) => Outcome::from(Ok(id)),
                Err(Refused { why, for_good }) => Outcome {
                    // With the notes folder itself out of reach, nobody knows
                    gone: nothing_at(path) && is_real_dir(root),
                    for_good,
                    ..Outcome::from(Err(why))
                },
            }
        })
        .collect()
}

/// `put` for the one note a sync pass is deleting, because another device did.
/// The caller is alone already (`files::take_expected`).
pub(crate) fn put_one(root: &Path, bin: &Path, path: &str) -> Result<(), String> {
    put(root, bin, path, millis(SystemTime::now()), &mut 1, DISK).map(|_| ()).map_err(|refused| refused.why)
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
            let kind = kind_of(&item);
            // Not `metadata`: that would look at what a link leads to
            let modified = fs::symlink_metadata(&item).and_then(|meta| meta.modified()).ok().map(millis);
            Some(DeletedNote {
                kind,
                path: info.path,
                deleted_at: info.deleted_at,
                modified: modified.filter(|_| kind != Kind::Folder),
                text: if kind == Kind::Note { start_of(&item) } else { String::new() },
                files: if kind == Kind::Folder { shown_files(&item).len() } else { 1 },
                hidden: kind == Kind::Folder && has_hidden_files(&item),
                id,
            })
        })
        .collect()
}

/// `path`, then `path 2`, `path 3`, … with the extension kept. A folder has
/// none: `v1.2` becomes `v1.2 2`.
fn numbered(rel: &str, n: u32, folder: bool) -> String {
    if n < 2 {
        return rel.to_string();
    }
    let name_start = rel.rfind('/').map_or(0, |i| i + 1);
    match rel[name_start..].rfind('.') {
        Some(dot) if dot > 0 && !folder => {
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
/// the volume has no hard links, look first and rename. A folder and a link
/// cannot have a second name; a rename replaces an empty folder at most.
fn move_new(item: &Path, target: &Path, disk: Disk) -> std::io::Result<bool> {
    if fs::symlink_metadata(target).is_ok() {
        return Ok(false);
    }
    if !fs::symlink_metadata(item)?.is_file() {
        return (disk.rename)(item, target).map(|()| true);
    }
    match (disk.link)(item, target) {
        // The note is in the vault. If the old name cannot be removed, the
        // entry goes with `take_away` a moment later
        Ok(()) => {
            let _ = fs::remove_file(item);
            Ok(true)
        }
        Err(e) if e.kind() == ErrorKind::AlreadyExists => Ok(false),
        Err(_) => (disk.rename)(item, target).map(|()| true),
    }
}

/// `move_new` from here to the vault, also where the vault is on another
/// drive: then a copy is made beside the target, compared, and moved into
/// place. The entry's own item stays; it goes with the entry.
fn bring_back(item: &Path, target: &Path, id: &str, disk: Disk) -> std::io::Result<bool> {
    match move_new(item, target, disk) {
        Err(e) if e.kind() == ErrorKind::CrossesDevices => {}
        moved => return moved,
    }
    let beside = target.with_file_name(format!("{BACK_MARK}{id}"));
    // Left by an earlier try that was cut short: a copy, and maybe half of one
    let _ = remove_folder(&beside);
    new_private_folder(&beside)?;
    let coming = beside.join(target.file_name().unwrap_or_default());
    let moved = (disk.copy)(item, &coming).and_then(|()| {
        if !is_covered(item, &coming) {
            return Err(std::io::Error::other("the copy is not whole"));
        }
        move_new(&coming, target, DISK)
    });
    let _ = remove_folder(&beside);
    moved
}

/// Put an entry back into the vault `root`: where it was, or at the top when
/// that place cannot be used. Returns where it is now, vault-relative, and
/// each file that is in the vault again.
fn restore(root: &Path, bin: &Path, id: &str, disk: Disk) -> Result<(String, Vec<String>), String> {
    let entry = entry_dir(bin, id)?;
    let item = item_of(&entry).ok_or("This note is no longer in Recently deleted.")?;
    let name = item.file_name().and_then(|n| n.to_str()).ok_or("The note's name cannot be read.")?.to_string();
    let was = info_of(&entry).map(|info| info.path);
    let inside = if is_real_dir(&item) { Some(shown_files(&item)) } else { None };

    let mut trouble = String::new();
    for home in [was, Some(name)].into_iter().flatten() {
        match restore_at(root, &item, &home, id, disk) {
            Ok(path) => {
                take_away(bin, id);
                let files = match inside {
                    Some(files) => files.iter().map(|file| format!("{path}/{file}")).collect(),
                    None => vec![path.clone()],
                };
                return Ok((path, files));
            }
            Err(e) => trouble = e,
        }
    }
    Err(format!("The note could not be put back: {}", trouble))
}

fn restore_all(root: &Path, bin: &Path, ids: &[String]) -> Vec<Outcome> {
    let restored = ids.iter().map(|id| restore(root, bin, id, DISK));
    restored
        .map(|result| match result {
            Ok((path, files)) => Outcome { files, ..Outcome::from(Ok(path)) },
            Err(e) => Outcome::from(Err(e)),
        })
        .collect()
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

fn restore_at(root: &Path, item: &Path, home: &str, id: &str, disk: Disk) -> Result<String, String> {
    // A plain path downwards, or it is no place to put a note
    files::resolve(root, home).map_err(|_| "its folder cannot be used".to_string())?;
    let (folder, name) = home.rsplit_once('/').unwrap_or(("", home));
    let folder = folder_as_on_disk(root, folder);
    let home = if folder.is_empty() { name.to_string() } else { format!("{folder}/{name}") };
    let is_folder = is_real_dir(item);
    let taken: HashSet<String> = names_in(&root.join(&folder)).iter().map(|name| name.to_lowercase()).collect();
    for n in 1..=9_999u32 {
        if taken.contains(&numbered(name, n, is_folder).to_lowercase()) {
            continue;
        }
        let rel = numbered(&home, n, is_folder);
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
        if bring_back(item, &target, id, disk).map_err(|e| e.to_string())? {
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
    let _ = remove_folder(&gone);
    true
}

/// Remove an entry that has nothing in it. One folder at a time: if there is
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

/// Delete entries for good. Returns how many of them are still on the disk, or
/// a part of them: in the list, or on its way out (`expire` tries again).
fn remove(bin: &Path, ids: &[String]) -> usize {
    for id in ids {
        if entry_dir(bin, id).is_ok() {
            take_away(bin, id);
        }
    }
    let is_there = |name: String| fs::symlink_metadata(bin.join(name)).is_ok();
    ids.iter().filter(|id| is_id(id) && (is_there(id.to_string()) || is_there(format!("{GONE_PREFIX}{id}")))).count()
}

/// Delete a folder in the vault for good: all of it, or none if something in
/// it is in use. Removing it file by file would stop at that one, with half
/// of the others gone. So it is renamed first, which Windows refuses then.
/// Returns whether everything is off the disk; what is not, `tidy` removes.
pub(crate) fn remove_whole(folder: &Path) -> std::io::Result<bool> {
    let gone = folder.with_file_name(format!("{GONE_MARK}{:013}-000001", millis(SystemTime::now())));
    fs::rename(folder, &gone)?;
    Ok(remove_folder(&gone).is_ok())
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
                    // Part of a copy. The original stays in the vault, in its
                    // place, until the copy is whole and called `item`
                    if is_real_dir(&entry.join(COMING_DIR)) {
                        let _ = remove_folder(&entry.join(COMING_DIR));
                    }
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
                let _ = remove_folder(&left.path());
            }
        }
    }
    expired
}

/// The entry id in the name of one of our folders in the vault.
fn id_in<'a>(name: &'a str, mark: &str) -> Option<&'a str> {
    name.strip_prefix(mark).filter(|id| is_id(id))
}

/// True for a folder that `deleted.rs` puts into a vault for a moment. The
/// scan for sync must not name it, or sync takes what is missing beside it for
/// renamed, and brings it back.
pub(crate) fn is_ours_for_a_moment(name: &str) -> bool {
    [AWAY_MARK, BACK_MARK, GONE_MARK].iter().any(|mark| id_in(name, mark).is_some())
}

/// Finish, in the vault `root`, what was cut short when the app ended: an
/// original that was moved aside, a copy on its way back, what a removal left,
/// and the temporary files of saves (`files::remove_if_stale_temp`; without sync nothing else
/// clears those, #93). Looks where doc-md looks: not into hidden folders, and
/// not through links.
fn tidy(root: &Path, bin: &Path) {
    let mut folders = vec![root.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
            let path = entry.path();
            let (Ok(name), Ok(meta)) = (entry.file_name().into_string(), fs::symlink_metadata(&path)) else { continue };
            if !meta.is_dir() {
                files::remove_if_stale_temp(&path, &name, &meta);
            } else if let Some(id) = id_in(&name, AWAY_MARK) {
                // Alone, and looked at again: a delete may be at this very step
                files::alone(|| is_real_dir(&path) && finish_away(&path, bin, id));
            } else if id_in(&name, GONE_MARK).is_some() {
                let _ = remove_folder(&path);
            } else if id_in(&name, BACK_MARK).is_some() {
                // Only ever a copy of what is still in the list
                if files::is_stale(&meta) {
                    let _ = remove_folder(&path);
                }
            } else if !is_skipped_name(&name) {
                folders.push(path);
            }
        }
    }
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

/// Move notes, other files and folders to Recently deleted. Answers in the
/// order asked; one that could not be moved is still in the vault, and the
/// others are moved.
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
    blocking(move || Ok(restore_all(&vault.root, &bin, &ids))).await
}

/// Delete notes in Recently deleted for good. Returns how many of them are not,
/// or not all, off the disk.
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

/// For when a vault has been opened: finish what was cut short in it, and
/// delete what has been kept for 30 days. Returns how many entries that were.
#[tauri::command]
pub async fn deleted_expire(
    window: tauri::Window,
    app: tauri::AppHandle,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<usize, String> {
    main_window_only(&window)?;
    let all = all_deleted(&app)?;
    let vault = current_vault(&vault_state).await.ok();
    blocking(move || {
        if let Some(vault) = vault {
            tidy(&vault.root, &all.join(&vault.id));
        }
        Ok(expire(&all, millis(SystemTime::now())))
    })
    .await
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

    /// With `DOCMD_TEST_OTHER_DRIVE` set to a folder on another drive, all of
    /// these tests run with the vault here and the deleted notes there.
    fn place(tag: &str) -> Place {
        let name = format!("docmd-deleted-{tag}-{}", std::process::id());
        let fresh = |parent: PathBuf| {
            let dir = parent.join(&name);
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            fs::canonicalize(&dir).unwrap()
        };
        let dir = fresh(std::env::temp_dir());
        fs::create_dir(dir.join("vault")).unwrap();
        let data = std::env::var_os("DOCMD_TEST_OTHER_DRIVE").map_or(dir.clone(), |other| fresh(other.into()));
        let all = data.join("data").join(DELETED_DIR);
        Place { root: dir.join("vault"), bin: all.join("mobile"), all }
    }

    /// The vault and the app's data on different drives, as the system says it.
    const APART: Disk = Disk {
        rename: |_, _| Err(ErrorKind::CrossesDevices.into()),
        link: |_, _| Err(ErrorKind::CrossesDevices.into()),
        copy,
    };

    impl Drop for Place {
        fn drop(&mut self) {
            for dir in [self.root.parent(), self.all.ancestors().nth(2)].into_iter().flatten() {
                let _ = remove_folder(dir);
            }
        }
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
            put(&self.root, &self.bin, path, NOW, &mut 1, DISK).map_err(|refused| refused.why)
        }
        fn restore(&self, id: &str) -> Result<String, String> {
            restore(&self.root, &self.bin, id, DISK).map(|(path, _)| path)
        }
        /// The folder `Work`: two notes, a hidden file, an empty folder.
        fn work(&self) -> String {
            self.note("Work/Plan.md", "plan");
            self.note("Work/notes/Old.md", "old");
            self.note("Work/.hidden", "h");
            fs::create_dir(self.root.join("Work/empty")).unwrap();
            self.at("Work")
        }
        fn at(&self, rel: &str) -> String {
            self.root.join(rel).to_string_lossy().into_owned()
        }
        /// Everything in the vault, hidden or not, as `path` or `path = text`.
        fn vault(&self) -> Vec<String> {
            fn walk(dir: &Path, prefix: &str, out: &mut Vec<String>) {
                for name in names_in(dir) {
                    let path = dir.join(&name);
                    if is_companion(&path) {
                        continue;
                    }
                    let rel = format!("{prefix}{name}");
                    if is_real_dir(&path) {
                        out.push(format!("{rel}/"));
                        walk(&path, &format!("{rel}/"), out);
                    } else {
                        out.push(format!("{rel} = {}", fs::read_to_string(&path).unwrap()));
                    }
                }
            }
            let mut out = Vec::new();
            walk(&self.root, "", &mut out);
            out.sort();
            out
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
                kind: Kind::Note,
                path: "lists/Old list.md".into(),
                deleted_at: NOW,
                modified: Some(EDITED),
                text: text.into(),
                files: 1,
                hidden: false,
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
        assert_eq!(p.vault(), ["Inbox/", "Inbox/Lists/", "Inbox/Lists/a.md = old", "Inbox/Lists/b.md = other"]);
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
        // The notes folder itself is there, and is nothing to delete
        let outcomes = put_all(&p.root, &p.bin, &[path, p.at("")], NOW);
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
        if fs::write(locked.join("Still open.md"), "").is_ok() {
            return; // no permissions on this drive (or root, in a container)
        }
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
        let error = put(&p.root, &bin, &path, NOW, &mut 1, DISK).unwrap_err();
        assert!(error.why.contains("os error") && error.for_good, "{error:?}");
        assert_eq!(p.read(&name), "x");
        assert_eq!(fs::read_dir(&bin).unwrap().count(), 0);
    }

    #[test]
    fn only_what_is_inside_the_vault_can_be_deleted() {
        let p = place("outside");
        let outside = p.root.parent().unwrap().join("outside.md");
        fs::write(&outside, "not yours").unwrap();
        let up = p.root.join("../outside.md").to_string_lossy().into_owned();
        for path in [outside.to_str().unwrap(), &up, p.root.to_str().unwrap(), "", "nothing.md"] {
            assert!(p.put(path).is_err(), "{path}");
        }
        assert_eq!(fs::read_to_string(&outside).unwrap(), "not yours");
        assert!(p.root.is_dir());
        // Nor the folder the vault is in, or one beside it
        assert!(p.put(p.root.parent().unwrap().to_str().unwrap()).is_err());
        fs::create_dir(p.root.parent().unwrap().join("beside")).unwrap();
        assert!(p.put(&p.at("../beside")).is_err());
        assert!(p.root.parent().unwrap().join("beside").is_dir());
    }

    #[test]
    fn a_folder_goes_whole_and_comes_back_whole() {
        for disk in [DISK, APART] {
            let p = place("folder");
            let path = p.work();
            p.note("Other.md", "other");
            let before = p.vault();

            let id = put(&p.root, &p.bin, &path, NOW, &mut 1, disk).unwrap();
            assert_eq!(p.vault(), ["Other.md = other"]);
            let listed = list(&p.bin);
            let shown = (listed[0].kind, listed[0].path.as_str(), listed[0].files, listed[0].text.as_str());
            assert_eq!((listed.len(), shown), (1, (Kind::Folder, "Work", 2, "")), "hidden files are not counted");

            let (back, mut files) = restore(&p.root, &p.bin, &id, disk).unwrap();
            files.sort();
            assert_eq!((back.as_str(), files), ("Work", vec!["Work/Plan.md".to_string(), "Work/notes/Old.md".into()]));
            assert_eq!(p.vault(), before);
            let modified = fs::metadata(p.root.join("Work/Plan.md")).unwrap().modified().unwrap();
            assert_eq!(millis(modified), EDITED, "what is in it keeps its date");
            assert_eq!(fs::read_dir(&p.bin).unwrap().count(), 0, "nothing is left behind");
        }
    }

    #[test]
    fn a_folder_that_comes_back_is_not_mixed_with_another_one() {
        for disk in [DISK, APART] {
            let p = place("folder-taken");
            let id = put(&p.root, &p.bin, &p.work(), NOW, &mut 1, disk).unwrap();
            p.note("work/New.md", "new");
            let (back, files) = restore(&p.root, &p.bin, &id, disk).unwrap();
            assert_eq!(back, "Work 2");
            assert!(files.iter().all(|file| file.starts_with("Work 2/")), "{files:?}");
            assert!(names_in(&p.root.join("work")).iter().all(|name| name.ends_with("New.md")));
            // A dot in a folder's name starts no extension, and an empty folder is one too
            let id = put(&p.root, &p.bin, &{ p.note("v1.2/A.md", "a"); p.at("v1.2") }, NOW, &mut 1, disk).unwrap();
            fs::create_dir(p.root.join("v1.2")).unwrap();
            assert_eq!(restore(&p.root, &p.bin, &id, disk).unwrap().0, "v1.2 2");
            assert!(p.root.join("v1.2").is_dir());
        }
    }

    #[test]
    fn any_other_file_is_kept_too_and_its_bytes_are_not_shown() {
        for disk in [DISK, APART] {
            let p = place("other-file");
            let bytes: Vec<u8> = (0..=255).cycle().take(100_000).collect();
            fs::write(p.root.join("Scan.pdf"), &bytes).unwrap();
            let id = put(&p.root, &p.bin, &p.at("Scan.pdf"), NOW, &mut 1, disk).unwrap();
            let listed = &list(&p.bin)[0];
            assert_eq!((listed.kind, listed.text.as_str(), listed.files), (Kind::File, "", 1));
            assert_eq!(restore(&p.root, &p.bin, &id, disk).unwrap(), ("Scan.pdf".into(), vec!["Scan.pdf".into()]));
            assert_eq!(fs::read(p.root.join("Scan.pdf")).unwrap(), bytes);
        }
    }

    #[test]
    fn on_another_drive_a_note_keeps_its_text_and_date_and_replaces_nothing() {
        let p = place("apart");
        let path = p.note("lists/Old.md", "old");
        let id = put(&p.root, &p.bin, &path, NOW, &mut 1, APART).unwrap();
        assert_eq!(p.vault(), ["lists/"], "nothing of ours stays in the vault");
        assert_eq!((list(&p.bin)[0].text.as_str(), list(&p.bin)[0].modified), ("old", Some(EDITED)));
        p.note("lists/Old.md", "new");
        assert_eq!(restore(&p.root, &p.bin, &id, APART).unwrap().0, "lists/Old 2.md");
        assert_eq!(p.vault(), ["lists/", "lists/Old 2.md = old", "lists/Old.md = new"]);
        let modified = fs::metadata(p.root.join("lists/Old 2.md")).unwrap().modified().unwrap();
        assert_eq!(millis(modified), EDITED);
        assert_eq!(fs::read_dir(&p.bin).unwrap().count(), 0);
    }

    #[test]
    fn what_is_too_big_for_a_copy_stays_and_is_said_to_be() {
        let p = place("too-big");
        p.work();
        // Takes no room on the disk, but counts
        let big = fs::File::create(p.root.join("Work/Film.mov")).unwrap();
        big.set_len(MOST_COPIED).unwrap();
        // Windows moves no folder in which a file is open
        drop(big);
        let error = put(&p.root, &p.bin, &p.at("Work"), NOW, &mut 1, APART).unwrap_err();
        assert!(error.why.contains("200 MB") && error.for_good, "{error:?}");
        assert!(p.root.join("Work/Film.mov").exists() && p.root.join("Work/Plan.md").exists());
        assert_eq!(fs::read_dir(&p.bin).unwrap().count(), 0);
        // On the same drive nothing is copied, and any size goes
        assert!(std::env::var_os("DOCMD_TEST_OTHER_DRIVE").is_some() || p.put(&p.at("Work")).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn a_copy_that_cannot_be_finished_leaves_the_original_and_no_entry() {
        use std::os::unix::fs::PermissionsExt;
        let p = place("half-copy");
        let path = p.work();
        let before = p.vault();
        // Nobody may read one of the files (root may, in some containers)
        let secret = p.root.join("Work/notes/Old.md");
        fs::set_permissions(&secret, fs::Permissions::from_mode(0)).unwrap();
        let readable = fs::read(&secret).is_ok();
        let result = put(&p.root, &p.bin, &path, NOW, &mut 1, APART);
        if !readable {
            let error = result.unwrap_err();
            assert!(!error.for_good, "it is there, and may be readable again: {error:?}");
            fs::set_permissions(&secret, fs::Permissions::from_mode(0o644)).unwrap();
            assert_eq!(p.vault(), before);
            assert_eq!(fs::read_dir(&p.bin).unwrap().count(), 0);
            // Nor may the original be moved aside: the same
            fs::set_permissions(&p.root, fs::Permissions::from_mode(0o555)).unwrap();
            let result = put(&p.root, &p.bin, &path, NOW, &mut 1, APART);
            fs::set_permissions(&p.root, fs::Permissions::from_mode(0o755)).unwrap();
            assert!(result.is_err());
            assert_eq!(p.vault(), before);
            assert_eq!(fs::read_dir(&p.bin).unwrap().count(), 0);
        }
    }

    /// The app ends in the middle of a delete to another drive. What each of
    /// its steps leaves behind, then the vault is opened again.
    #[test]
    fn a_delete_that_was_cut_short_loses_nothing() {
        // The original moved aside, all of it or what a removal left; the copy in the entry
        for removed in [vec![], vec!["Work/Plan.md"], vec!["Work/notes", "Work/empty", "Work/Plan.md"]] {
            let p = place("cut-away");
            let id = put(&p.root, &p.bin, &p.work(), NOW, &mut 1, APART).unwrap();
            let away = p.root.join(format!("{AWAY_MARK}{id}"));
            fs::create_dir(&away).unwrap();
            copy(&p.bin.join(&id).join(ITEM_DIR).join("Work"), &away.join("Work")).unwrap();
            for path in removed {
                let path = away.join(path);
                if path.is_dir() { fs::remove_dir_all(path).unwrap() } else { fs::remove_file(path).unwrap() }
            }
            tidy(&p.root, &p.bin);
            assert!(p.vault().is_empty(), "{:?}", p.vault());
            assert_eq!(p.ids(), vec![id]);
        }

        // Moved aside, half removed, and what is left is not the same: only the
        // entry has the rest, so both stay
        let p = place("cut-changed");
        let id = put(&p.root, &p.bin, &p.work(), NOW, &mut 1, APART).unwrap();
        p.note(&format!("{AWAY_MARK}{id}/Work/Plan.md"), "plan, and a word more");
        p.note("Work/Meanwhile.md", "x");
        tidy(&p.root, &p.bin);
        assert_eq!(p.vault(), ["Work 2/", "Work 2/Plan.md = plan, and a word more", "Work/", "Work/Meanwhile.md = x"]);
        assert_eq!((p.ids().len(), list(&p.bin)[0].files), (1, 2));

        // Copied, not moved aside yet: it is in both places
        let p = place("cut-before");
        let id = put(&p.root, &p.bin, &p.note("A.md", "a"), NOW, &mut 1, APART).unwrap();
        p.note("A.md", "a");
        fs::create_dir(p.root.join(format!("{AWAY_MARK}{id}"))).unwrap();
        tidy(&p.root, &p.bin);
        assert_eq!((p.vault(), p.ids().len()), (vec!["A.md = a".to_string()], 1));

        // Half a copy, and the original in its place
        let p = place("cut-coming");
        p.note("A.md", "a");
        let entry = p.bin.join(format!("{:013}-000001", NOW - 2 * DAY_MS));
        fs::create_dir_all(entry.join(COMING_DIR)).unwrap();
        fs::write(entry.join(COMING_DIR).join("A.md"), "").unwrap();
        fs::create_dir(entry.join(ITEM_DIR)).unwrap();
        assert!(p.ids().is_empty(), "half a copy is not offered");
        expire(&p.all, NOW);
        assert_eq!((p.vault(), entry.exists()), (vec!["A.md = a".to_string()], false));
    }

    #[test]
    fn an_original_that_changes_while_it_is_copied_stays_and_a_bad_copy_is_not_used() {
        // Right after the copy, before the two are compared
        let changed = Disk {
            copy: |from, to| copy(from, to).and_then(|()| fs::write(from.join("Plan.md"), "plan, and a word more")),
            ..APART
        };
        let p = place("changed");
        let error = put(&p.root, &p.bin, &p.work(), NOW, &mut 1, changed).unwrap_err();
        assert!(error.why.contains("changed") && !error.for_good, "{error:?}");
        assert_eq!((p.read("Work/Plan.md").as_str(), p.vault().len()), ("plan, and a word more", 6));
        assert!(p.ids().is_empty(), "it is not in the list as well");
        assert_eq!(fs::read_dir(&p.bin).unwrap().count(), 0);

        // The other way: a copy that is not the same never gets the note's name
        let bad = Disk { copy: |from, to| copy(from, to).and_then(|()| fs::write(to, "ol")), ..APART };
        let id = put(&p.root, &p.bin, &p.note("Old.md", "old"), NOW, &mut 1, APART).unwrap();
        assert!(restore(&p.root, &p.bin, &id, bad).is_err());
        assert_eq!((p.ids().len(), p.vault().len()), (1, 6), "it is still in the list, and nowhere else");
        assert_eq!(restore(&p.root, &p.bin, &id, APART).unwrap().0, "Old.md");
        assert_eq!(p.read("Old.md"), "old");
    }

    #[test]
    fn an_original_without_its_entry_gets_its_place_again() {
        // Another computer uses the same drive, or its list was emptied
        let p = place("no-entry");
        p.note(".docmd-away-1798100000000-000001/A.md", "a");
        p.note("lists/.docmd-away-1798100000000-000002/B.md", "b");
        p.note(".docmd-away-not-ours/C.md", "c");
        tidy(&p.root, &p.bin);
        assert_eq!(p.vault(), [".docmd-away-not-ours/", ".docmd-away-not-ours/C.md = c", "A.md = a", "lists/", "lists/B.md = b"]);
    }

    #[test]
    fn a_way_back_that_was_cut_short_is_finished_the_next_time() {
        let p = place("cut-back");
        let id = put(&p.root, &p.bin, &p.note("A.md", "all of it"), NOW, &mut 1, APART).unwrap();
        let beside = p.root.join(format!("{BACK_MARK}{id}"));
        p.note(&format!("{BACK_MARK}{id}/A.md"), "all o");
        // Just now: it may still be under way. A day later it is not
        tidy(&p.root, &p.bin);
        assert!(beside.exists());
        let yesterday = SystemTime::now() - Duration::from_secs(24 * 3600);
        #[cfg(unix)]
        {
            fs::File::open(&beside).unwrap().set_modified(yesterday).unwrap();
            tidy(&p.root, &p.bin);
            assert!(!beside.exists());
            p.note(&format!("{BACK_MARK}{id}/A.md"), "all o");
        }
        let _ = yesterday;
        // Half a copy from before is in nobody's way
        assert_eq!(restore(&p.root, &p.bin, &id, APART).unwrap().0, "A.md");
        assert_eq!(p.vault(), ["A.md = all of it"]);
    }

    #[test]
    fn leftover_temporary_files_of_saves_are_cleared_and_nothing_else_is() {
        let p = place("tidy");
        let old = [".docmd-sync-1-3.tmp", "lists/.A.md.docmd-sync-1-1.tmp"].map(|rel| p.note(rel, "half"));
        let fresh = p.at("lists/.docmd-sync-1-4.tmp");
        fs::write(&fresh, "x").unwrap();
        p.note(".hidden/.docmd-sync-1-5.tmp", "not looked at");
        p.note("lists/.other.tmp", "not ours");
        p.note("lists/A.md", "a");
        let before = p.vault().len();
        tidy(&p.root, &p.bin);
        assert!(old.iter().all(|path| !Path::new(path).exists()));
        assert_eq!(p.vault().len(), before - 2);
        assert!(!p.all.exists(), "looking makes no folder");
    }

    #[test]
    fn sync_does_not_hear_of_our_folders_in_the_vault() {
        // A hidden folder that is new, beside a folder that is missing, means
        // to sync that somebody renamed it: it would bring the notes back
        let p = place("scan");
        p.note(".docmd-away-1798100000000-000001/Work/A.md", "a");
        p.note(".docmd-back-1798100000000-000002/B.md", "b");
        p.note(".docmd-gone-1798100000000-000003/D.md", "d");
        assert!(files::scan(&p.root).unwrap().left_out.is_empty());
        p.note(".docmd-away-somebody/C.md", "c");
        assert_eq!(files::scan(&p.root).unwrap().left_out.len(), 1);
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

        // A link is kept as a link. What it leads to stays, also when the
        // entry is deleted for good, and nothing of it is shown
        for disk in [DISK, APART] {
            for (link, to) in [("Link.md", Path::new(&real)), ("Folder", &outside), ("Dead.md", Path::new("nowhere"))] {
                symlink(to, p.root.join(link)).unwrap();
                let id = put(&p.root, &p.bin, &p.at(link), NOW, &mut 1, disk).unwrap();
                assert!(fs::symlink_metadata(p.root.join(link)).is_err());
                let listed = &list(&p.bin)[0];
                assert_eq!((listed.kind, listed.path.as_str(), listed.text.as_str()), (Kind::File, link, ""));
                assert_eq!(restore(&p.root, &p.bin, &id, disk).unwrap(), (link.into(), vec![link.into()]));
                assert_eq!(fs::read_link(p.root.join(link)).unwrap(), to);
                let id = put(&p.root, &p.bin, &p.at(link), NOW, &mut 1, disk).unwrap();
                assert_eq!((remove(&p.bin, &[id]), p.ids().len()), (0, 0));
            }
        }
        assert_eq!(p.read("Real.md"), "real");
        assert!(outside.join("secret.md").exists());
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
        remove(&p.bin, &["1798100000000-000009".into()]);
        assert!(outside.join("secret.md").exists());
    }

    #[test]
    fn an_id_can_lead_nowhere_else() {
        let p = place("ids");
        let id = p.put(&p.note("A.md", "x")).unwrap();
        assert!(is_id(&id), "{id}");
        // A real entry of another vault: the one thing a forged id could reach
        let theirs = put(&p.root, &p.all.join("other"), &p.note("Theirs.md", "x"), NOW, &mut 1, DISK).unwrap();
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
        assert_eq!(remove(&p.bin, &[a.clone(), a.clone()]), 0, "naming a note twice deletes it once");
        assert_eq!(p.ids(), vec![b.clone()]);
        assert!(p.restore(&a).is_err());
        assert_eq!(p.restore(&b).unwrap(), "B.md");
    }

    /// Protect what is in the folder `Work` the way a computer lets its owner:
    /// a folder that is read-only, and on a Mac a file that is locked.
    #[cfg(unix)]
    fn protect(p: &Place) {
        use std::os::unix::fs::PermissionsExt;
        #[cfg(target_os = "macos")]
        lock(&p.root.join("Work/Plan.md"), true);
        fs::set_permissions(p.root.join("Work/notes"), fs::Permissions::from_mode(0o555)).unwrap();
    }

    /// "Locked" in the Finder's info window.
    #[cfg(target_os = "macos")]
    fn lock(path: &Path, locked: bool) {
        let flag = if locked { "uchg" } else { "nouchg" };
        assert!(std::process::Command::new("/usr/bin/chflags").arg(flag).arg(path).status().unwrap().success());
    }

    #[cfg(unix)]
    #[test]
    fn deleted_for_good_is_off_the_disk_whatever_protected_it() {
        let p = place("protected");
        let path = p.work();
        if std::env::var_os("DOCMD_TEST_OTHER_DRIVE").is_none() {
            protect(&p);
        }
        let id = p.put(&path).unwrap();
        assert_eq!(remove(&p.bin, &[id]), 0);
        assert_eq!(names_in(&p.bin), Vec::<String>::new(), "nobody could see or get at what is left here");
    }

    /// A folder that nothing may be deleted from, by its access list: moving it
    /// works, removing it does not. False where the drive has no such lists.
    #[cfg(target_os = "macos")]
    fn forbid_removing(folder: &Path, forbidden: bool) -> bool {
        let change = if forbidden { "+a" } else { "-a" };
        let args = [change, "everyone deny delete_child"];
        std::process::Command::new("/bin/chmod").args(args).arg(folder).output().unwrap().status.success()
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn what_cannot_be_removed_is_told_and_never_comes_back() {
        // Here: the list says that a part of it is still on the disk
        let p = place("stuck-here");
        p.work();
        if !forbid_removing(&p.root.join("Work/notes"), true) {
            return;
        }
        let id = p.put(&p.at("Work")).unwrap();
        let gone = p.bin.join(format!("{GONE_PREFIX}{id}"));
        // Across real drives the copy has no such list, and goes
        if std::env::var_os("DOCMD_TEST_OTHER_DRIVE").is_none() {
            assert_eq!((remove(&p.bin, &[id]), p.ids().len()), (1, 0));
            assert!(forbid_removing(&gone.join("item/Work/notes"), false));
            expire(&p.all, NOW);
        }
        assert!(!gone.exists());
        tidy(&p.root, &p.bin);

        // In a vault on another drive: the entry is deleted for good, and what
        // is left of the original is not taken for one that lost its entry
        let p = place("stuck-apart");
        p.work();
        assert!(forbid_removing(&p.root.join("Work/notes"), true));
        let id = put(&p.root, &p.bin, &p.at("Work"), NOW, &mut 1, APART).unwrap();
        assert_eq!(remove(&p.bin, &[id.clone()]), 0);
        tidy(&p.root, &p.bin);
        let left = format!("{GONE_MARK}{id}");
        assert_eq!(names_in(&p.root), [left.as_str()], "Work is back");
        assert!(files::scan(&p.root).unwrap().left_out.is_empty());
        assert!(forbid_removing(&p.root.join(left).join("Work/notes"), false));
        tidy(&p.root, &p.bin);
        assert!(p.vault().is_empty(), "{:?}", p.vault());
    }

    /// What could not be removed is out of the way, and goes the next time. A
    /// file that is open in another program does this on Windows; here it is
    /// left by hand, with nothing else that knows of it.
    #[test]
    fn what_a_removal_left_in_the_vault_goes_the_next_time() {
        let p = place("left-gone");
        p.note("lists/.docmd-gone-1798100000000-000001/Work/Plan.md", "left");
        p.note("lists/A.md", "a");
        p.note(".docmd-gone-not-ours/C.md", "c");
        tidy(&p.root, &p.bin);
        assert_eq!(p.vault(), [".docmd-gone-not-ours/", ".docmd-gone-not-ours/C.md = c", "lists/", "lists/A.md = a"]);
    }

    /// Only what cannot be kept in any way is offered to be deleted for good.
    #[test]
    fn what_is_only_in_the_way_for_now_is_not_offered_to_be_deleted_for_good() {
        let p = place("for-good");
        let refused = |path: &str, disk| put(&p.root, &p.bin, path, NOW, &mut 1, disk).unwrap_err().for_good;
        let path = p.note("A.md", "a");
        let in_use = Disk { rename: |_, _| Err(ErrorKind::PermissionDenied.into()), ..DISK };
        assert!(!refused(&path, in_use), "it is in use");
        assert!(!refused(&p.at("../outside.md"), DISK), "it is not in the vault");
        // The same while it is being copied to another drive. 32 is what Windows
        // says of a file that another program uses
        let copies: [fn(&Path, &Path) -> std::io::Result<()>; 4] = [
            |_, _| Err(std::io::Error::from_raw_os_error(32)),
            |_, _| Err(ErrorKind::PermissionDenied.into()),
            |_, _| Err(ErrorKind::NotFound.into()),
            |_, _| Err(ErrorKind::Other.into()),
        ];
        for (n, copy) in copies.into_iter().enumerate() {
            assert!(!refused(&path, Disk { copy, ..APART }), "copy {n}");
        }
        #[cfg(target_os = "macos")]
        {
            lock(Path::new(&path), true);
            let answers = [refused(&path, DISK), refused(&path, APART)];
            lock(Path::new(&path), false);
            assert_eq!(answers, [false, false], "it is locked");
        }
        // These stay as they are, however often it is tried
        let copies: [fn(&Path, &Path) -> std::io::Result<()>; 4] = [
            |_, _| Err(ErrorKind::StorageFull.into()),
            |_, _| Err(ErrorKind::InvalidFilename.into()),
            |_, _| Err(ErrorKind::AlreadyExists.into()),
            |_, _| Err(ErrorKind::Unsupported.into()),
        ];
        for (n, copy) in copies.into_iter().enumerate() {
            assert!(refused(&path, Disk { copy, ..APART }), "copy {n}");
        }
        assert_eq!(fs::read_dir(&p.bin).unwrap().count(), 0);
        // Recently deleted itself cannot be written
        fs::remove_dir_all(&p.all).unwrap();
        fs::write(&p.all, "a file where the folder should be").unwrap();
        assert!(refused(&path, DISK));
        assert_eq!(p.read("A.md"), "a");
        let answers = put_all(&p.root, &p.bin, &[path, p.at("gone.md")], NOW);
        assert_eq!(answers.iter().map(|a| (a.for_good, a.gone)).collect::<Vec<_>>(), [(true, false), (false, true)]);
    }

    /// A program that lets nobody else at its file, as some do on Windows.
    #[cfg(windows)]
    #[test]
    fn a_folder_with_a_file_in_use_stays_and_can_be_kept_afterwards() {
        use std::os::windows::fs::OpenOptionsExt;
        for (tag, disk) in [("in-use", DISK), ("in-use-apart", APART)] {
            let p = place(tag);
            let path = p.work();
            let before = p.vault();
            let in_use = fs::OpenOptions::new().read(true).share_mode(0).open(p.root.join("Work/Plan.md")).unwrap();
            let error = put(&p.root, &p.bin, &path, NOW, &mut 1, disk).unwrap_err();
            assert!(!error.for_good, "{tag}: {error:?}");
            assert!(p.ids().is_empty() && fs::read_dir(&p.bin).unwrap().count() == 0, "{tag}");
            drop(in_use);
            assert_eq!(p.vault(), before, "{tag}");
            put(&p.root, &p.bin, &path, NOW, &mut 1, disk).unwrap();
            assert!(p.vault().is_empty(), "{tag}: {:?}", p.vault());
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_name_that_could_not_be_put_back_is_not_taken() {
        let p = place("backslash");
        for path in [p.note("AC\\DC.md", "a"), { p.note("AC\\DC/B.md", "b"); p.at("AC\\DC") }] {
            let error = put(&p.root, &p.bin, &path, NOW, &mut 1, DISK).unwrap_err();
            assert!(error.why.contains('\\') && error.for_good, "{error:?}");
            assert!(Path::new(&path).exists() && p.ids().is_empty());
        }
        // One in such a folder has a place to go: the top
        let id = p.put(&p.at("AC\\DC/B.md")).unwrap();
        assert_eq!(p.restore(&id).unwrap(), "B.md");
    }

    #[test]
    fn a_folder_that_is_partly_in_icloud_stays() {
        let p = place("icloud");
        p.work();
        let stand_in = p.note("Work/notes/.Far.md.icloud", "a stand-in");
        let error = put(&p.root, &p.bin, &p.at("Work"), NOW, &mut 1, DISK).unwrap_err();
        assert!(error.why.contains("iCloud") && !error.for_good, "{error:?}");
        assert!(Path::new(&stand_in).exists() && p.ids().is_empty());
        fs::remove_file(stand_in).unwrap();
        assert!(p.put(&p.at("Work")).is_ok());
    }

    #[test]
    fn a_folder_with_nothing_but_hidden_files_is_not_called_empty() {
        let p = place("hidden-only");
        let look = |rel: &str, file: &str| {
            fs::create_dir_all(p.root.join(rel)).unwrap();
            if !file.is_empty() {
                p.note(&format!("{rel}/{file}"), "x");
            }
            let id = p.put(&p.at(rel)).unwrap();
            let listed = list(&p.bin).into_iter().find(|item| item.id == id).unwrap();
            (listed.files, listed.hidden)
        };
        assert_eq!(look("a", "target/Taxes.md"), (0, true));
        assert_eq!(look("b", ".git/HEAD"), (0, true));
        assert_eq!(look("c", ".secret"), (0, true));
        assert_eq!(look("d", "Plan.md"), (1, false));
        // Finder puts this one everywhere, and nobody wrote it
        assert_eq!(look("e", ".DS_Store"), (0, false));
        assert_eq!(look("f/target", ""), (0, false));
    }

    /// The vault on another drive, and in it a folder that is read-only.
    #[cfg(unix)]
    #[test]
    fn what_was_deleted_for_good_does_not_come_back_from_another_drive() {
        use std::os::unix::fs::PermissionsExt;
        let p = place("read-only-apart");
        let path = p.work();
        fs::set_permissions(p.root.join("Work/notes"), fs::Permissions::from_mode(0o555)).unwrap();
        let id = put(&p.root, &p.bin, &path, NOW, &mut 1, APART).unwrap();
        assert!(p.vault().is_empty(), "{:?}", p.vault());
        remove(&p.bin, &[id]);
        tidy(&p.root, &p.bin);
        assert!(p.vault().is_empty(), "{:?}", p.vault());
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
        put(&p.root, &other, &p.note("A.md", "a"), NOW - 31 * DAY_MS, &mut 1, DISK).unwrap();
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
        fs::create_dir_all(old.join(ITEM_DIR).join(".a folder")).unwrap();
        fs::write(old.join(ITEM_DIR).join(".a folder/Inside.md"), "x").unwrap();
        assert!(p.ids().is_empty());
        assert_eq!(expire(&p.all, NOW), 0);
        assert!(old.join(ITEM_DIR).join(".a folder/Inside.md").exists());
    }

    #[test]
    fn a_folder_is_kept_for_thirty_days_like_a_note() {
        let p = place("expire-folder");
        p.put(&p.work()).unwrap();
        let limit = NOW + 30 * DAY_MS;
        expire(&p.all, limit + 1);
        expire(&p.all, limit + DAY_MS);
        assert_eq!(list(&p.bin)[0].files, 2);
        assert_eq!(expire(&p.all, limit + 1 + DAY_MS), 1);
        assert_eq!(fs::read_dir(&p.bin).unwrap().count(), 0);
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
        assert_eq!(numbered("a/b.md", 1, false), "a/b.md");
        assert_eq!(numbered("a/b.md", 2, false), "a/b 2.md");
        assert_eq!(numbered("a.b/c", 2, false), "a.b/c 2");
        assert_eq!(numbered("v1.2 notes.md", 3, false), "v1.2 notes 3.md");
        assert_eq!(numbered("a/v1.2", 2, true), "a/v1.2 2");
    }
}
