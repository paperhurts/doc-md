//! File bytes for vault sync: scanning the vault, git blob SHAs, and writes
//! that can never leave half a file behind.
//!
//! Everything here works on plain paths and bytes, with no Tauri types, so it
//! is tested on its own.

use crate::commands::files::{is_same_entry, is_skipped_name};
use crate::commands::vault::canonicalize_or_parent;
use crate::deleted::is_ours_for_a_moment;
use serde::Serialize;
use sha1::{Digest, Sha1};
use std::collections::HashMap;
use std::fs;
use std::io::{ErrorKind, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Folders nested deeper than this are not scanned (the file tree has the
/// same limit). The sync core leaves deeper paths out on both sides:
/// `MAX_FOLDER_DEPTH` in src/lib/sync/plan.ts must stay equal to this.
const MAX_DEPTH: usize = 20;
/// Marks the temporary files `write_atomic` makes. Dot-files, so neither the
/// file tree nor sync ever sees one.
const TEMP_MARK: &str = ".docmd-sync-";
/// A temporary file older than this was left by a write that was cut short.
const STALE_TEMP: Duration = Duration::from_secs(3600);

static TEMP_SERIAL: AtomicU64 = AtomicU64::new(0);

/// Held from the last look at a file until it is written or deleted, so that
/// no two writers of ours (the main window, a sticky note, sync) come between
/// each other's look and write (#203).
static LAST_LOOK: Mutex<()> = Mutex::new(());

fn last_look() -> MutexGuard<'static, ()> {
    LAST_LOOK.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Do `work` while no other writer of ours is between its look and its write.
/// Not from within another one: it would wait for itself.
pub fn alone<T>(work: impl FnOnce() -> T) -> T {
    let _alone = last_look();
    work()
}

/// The SHA git gives a file with these bytes (what `git hash-object` prints):
/// SHA-1 over `"blob <length>\0"` and then the bytes. Sync compares files
/// with the repo by this value, without downloading anything.
pub fn git_blob_sha(bytes: &[u8]) -> String {
    let mut hasher = Sha1::new();
    hasher.update(format!("blob {}\0", bytes.len()).as_bytes());
    hasher.update(bytes);
    hasher.finalize().iter().map(|b| format!("{:02x}", b)).collect()
}

fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

/// One file in the vault, as the scan reports it.
#[derive(Debug, Serialize, PartialEq)]
pub struct ScanEntry {
    /// Vault-relative, `/`-separated.
    pub path: String,
    pub size: u64,
    /// Last-modified time in ms since the Unix epoch; 0 when unknown.
    pub modified: u64,
}

/// Why a path is in `Scan::left_out`.
#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Why {
    /// It could point outside the vault, or back into it.
    Link,
    Unreadable,
    /// iCloud Drive has moved it off this disk (`only_in_icloud`).
    Cloud,
    /// It was listed, and no longer there when the scan got to it.
    Gone,
    /// A folder with a name that the file tree hides (`is_skipped_name`).
    Hidden,
}

impl Why {
    fn not_looked_at(e: &std::io::Error) -> Why {
        if e.kind() == ErrorKind::NotFound { Why::Gone } else { Why::Unreadable }
    }
}

/// A path that is there, but not (or not all of it) in `Scan::files`.
#[derive(Debug, Serialize, PartialEq)]
pub struct LeftOut {
    /// Vault-relative, `/`-separated. If it is a folder, everything in it is left out.
    pub path: String,
    pub why: Why,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Scan {
    pub files: Vec<ScanEntry>,
    pub left_out: Vec<LeftOut>,
}

/// Every file in the vault that sync may handle. Follows the file tree's own
/// rule for what is hidden (dot-files, `node_modules`, `target`).
///
/// Whatever else is not in `files` counts as deleted, and sync then deletes
/// it everywhere. So all that was skipped although it is there is named in
/// `left_out`: links, and what could not be looked at (#200). That includes a
/// name that is gone by the time it is looked at. It may have been deleted,
/// but a drive that is pulled out in the middle of a scan answers the same;
/// the next scan will tell. Hidden folders are named as well: a folder that
/// has just been renamed to `target` is still there (#217).
pub fn scan(root: &Path) -> Result<Scan, String> {
    let mut out = Scan::default();
    let entries = fs::read_dir(root).map_err(|e| format!("Read dir error: {}", e))?;
    walk(entries, "", 0, &mut out).map_err(|e| format!("Entry error: {}", e))?;
    Ok(out)
}

/// The name of the file or folder that a hidden stand-in is there for. On macOS
/// 13 and older, iCloud Drive leaves `.Plan.md.icloud` where it moved
/// `Plan.md` off the disk to save space (#209).
pub fn only_in_icloud(name: &str) -> Option<&str> {
    let real = name.strip_prefix('.')?.strip_suffix(".icloud")?;
    (!real.is_empty() && !is_skipped_name(real)).then_some(real)
}

/// Adds what is in one folder. An error means that its list broke off.
fn walk(
    entries: impl Iterator<Item = std::io::Result<fs::DirEntry>>,
    prefix: &str,
    depth: usize,
    out: &mut Scan,
) -> std::io::Result<()> {
    for entry in entries {
        let entry = entry?;
        // A name that is not valid Unicode cannot be a path in the repo
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let path = entry.path();
        // `symlink_metadata` describes the link itself, not what it points to
        let meta = fs::symlink_metadata(&path);
        let below = |name: &str| if prefix.is_empty() { name.to_string() } else { format!("{}/{}", prefix, name) };
        if let Some(real) = only_in_icloud(&name) {
            out.left_out.push(LeftOut { path: below(real), why: Why::Cloud });
            continue;
        }
        if is_skipped_name(&name) {
            match meta {
                // Not a folder that somebody renamed: what is in there is being deleted, or not back yet
                Ok(meta) if meta.is_dir() && is_ours_for_a_moment(&name) => {}
                Ok(meta) if meta.is_dir() => out.left_out.push(LeftOut { path: below(&name), why: Why::Hidden }),
                Ok(meta) => remove_if_stale_temp(&path, &name, &meta),
                Err(_) => {}
            }
            continue;
        }
        let rel = below(&name);
        let why = match meta {
            Ok(meta) if meta.file_type().is_symlink() => Why::Link,
            Ok(meta) if meta.is_file() => {
                out.files.push(ScanEntry { path: rel, size: meta.len(), modified: modified_ms(&meta) });
                continue;
            }
            // Deeper paths are left out by the sync core, on both sides
            Ok(meta) if meta.is_dir() && depth == MAX_DEPTH => continue,
            Ok(meta) if meta.is_dir() => {
                match fs::read_dir(&path).and_then(|inside| walk(inside, &rel, depth + 1, out)) {
                    Ok(()) => continue,
                    Err(e) => Why::not_looked_at(&e),
                }
            }
            Ok(_) => Why::Unreadable,
            Err(e) => Why::not_looked_at(&e),
        };
        out.left_out.push(LeftOut { path: rel, why });
    }
    Ok(())
}

/// Git blob SHA of each vault-relative path. A path that does not exist is
/// left out; a file that is there but cannot be read (in use by another
/// program, no permission, moved to iCloud, or a path that leaves the vault)
/// is `None`.
/// The caller must not take "unreadable" for "gone": a gone file may be a
/// delete to pass on, an unreadable one never is.
pub fn hash_files(root: &Path, paths: Vec<String>) -> HashMap<String, Option<String>> {
    let mut out = HashMap::new();
    for rel in paths {
        let sha = match inside(root, &rel).map(|file| (fs::read(&file), file)) {
            Ok((Ok(bytes), _)) => Some(git_blob_sha(&bytes)),
            Ok((Err(e), file)) if e.kind() == ErrorKind::NotFound && !stand_in(&file).exists() => continue,
            _ => None,
        };
        out.insert(rel, sha);
    }
    out
}

/// Where iCloud Drive would keep the stand-in for this file (`only_in_icloud`).
fn stand_in(file: &Path) -> PathBuf {
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    file.with_file_name(format!(".{}.icloud", name))
}

/// Clear away a temporary file that a cut-short write left behind.
pub fn remove_if_stale_temp(path: &Path, name: &str, meta: &fs::Metadata) {
    if !(name.starts_with('.') && name.contains(TEMP_MARK) && name.ends_with(".tmp")) {
        return;
    }
    if meta.is_file() && is_stale(meta) {
        let _ = fs::remove_file(path);
    }
}

/// Old enough that no write of ours is still at it.
pub fn is_stale(meta: &fs::Metadata) -> bool {
    let age = meta.modified().ok().and_then(|t| SystemTime::now().duration_since(t).ok());
    age.is_some_and(|age| age > STALE_TEMP)
}

/// Absolute path for a vault-relative, `/`-separated path. Refuses anything
/// that is not a plain path downwards: no `..`, no absolute paths, no
/// backslashes, no drive letters.
pub fn resolve(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let bad = || format!("Not a path inside the vault: {}", rel);
    if rel.is_empty() || rel.contains('\\') || rel.contains('\0') {
        return Err(bad());
    }
    let mut out = root.to_path_buf();
    for part in rel.split('/') {
        let mut components = Path::new(part).components();
        match (components.next(), components.next()) {
            (Some(Component::Normal(_)), None) => out.push(part),
            _ => return Err(bad()),
        }
    }
    Ok(out)
}

/// `resolve`, then make sure nothing on the way is a symlink and that the
/// result really is inside the vault. `root` must already be canonical.
///
/// Links are refused even when they point back into the vault: the scan
/// leaves them out, so a file written through one would never be seen again
/// and the next pass would take it for deleted.
pub fn inside(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let absolute = resolve(root, rel)?;
    let mut step = root.to_path_buf();
    for part in rel.split('/') {
        step.push(part);
        match fs::symlink_metadata(&step) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(format!("Path goes through a link: {}", rel));
            }
            Ok(_) => {}
            // Nothing there yet: neither is anything below it
            Err(_) => break,
        }
    }
    let canonical = canonicalize_or_parent(&absolute.to_string_lossy())?;
    if !canonical.starts_with(root) {
        return Err(format!("Path is outside the vault: {}", rel));
    }
    // The path must be spelled the way the disk spells it. Where it is not,
    // the name stands for something else: `VSCODE~1` is `.vscode` on Windows,
    // and `Node_Modules` is `node_modules` where capitals do not tell names
    // apart. Either would let a file from the repository into a folder that
    // sync never touches, and neither would be seen by the next scan.
    if canonical != absolute {
        return Err(format!("Path is spelled differently on disk: {}", rel));
    }
    Ok(canonical)
}

/// `inside`, for a file that is about to be written. An empty folder on the way
/// that is spelled in other capitals gets the wanted ones: where these do not
/// tell names apart, a folder that was renamed on another device after its
/// last note had gone from here would keep every new one out (#184). One that
/// holds anything stays as it is, and in the way.
pub fn way_in(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let file = resolve(root, rel)?;
    let mut step = root.to_path_buf();
    for part in file.parent().and_then(|dir| dir.strip_prefix(root).ok()).into_iter().flatten() {
        let wanted = step.join(part);
        // Nothing further on is touched unless the way there is a plain one,
        // down from the vault: not through a link, nor into a hidden folder
        if !is_plain_folder(&wanted) && !take_spelling(&wanted) {
            break;
        }
        step = wanted;
    }
    // Says what is in the way, if anything is
    inside(root, rel)
}

/// A folder of this very name is here, no link to one, and doc-md shows it.
fn is_plain_folder(path: &Path) -> bool {
    path.file_name().is_some_and(|name| !is_skipped_name(&name.to_string_lossy()))
        && fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
        && fs::canonicalize(path).is_ok_and(|real| real == path)
}

/// Give the empty folder that is found at `wanted`, although it is spelled in
/// other capitals, this name. A short name (`VSCODE~1`) differs in more.
fn take_spelling(wanted: &Path) -> bool {
    let Ok(on_disk) = fs::canonicalize(wanted) else { return false };
    let lower = |path: &Path| path.file_name().map(|name| name.to_string_lossy().to_lowercase());
    on_disk.parent() == wanted.parent()
        && lower(&on_disk) == lower(wanted)
        && is_plain_folder(&on_disk)
        && holds_nothing(&on_disk)
        && fs::rename(&on_disk, wanted).is_ok()
}

/// No file in here, in no folder below, but for hidden ones like `.DS_Store`.
/// False if any of it cannot be looked at.
fn holds_nothing(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else { return false };
    entries.into_iter().all(|entry| {
        entry.is_ok_and(|entry| match entry.file_type() {
            Ok(kind) if kind.is_dir() => !is_skipped_name(&entry.file_name().to_string_lossy()) && holds_nothing(&entry.path()),
            Ok(kind) => kind.is_file() && entry.file_name().to_string_lossy().starts_with('.'),
            Err(_) => false,
        })
    })
}

/// Rename a file or folder to the same name in other capitals, as another
/// device has done (`spellAlike` in src/lib/sync/engine.ts). False, and
/// nothing is changed, if it is not there, something else has the name, or the
/// system refuses: Windows does while a program has a file in the folder open.
/// The next pass tries again, and the rest of this one goes on.
pub fn respell(root: &Path, rel: &str, to: &str) -> Result<bool, String> {
    let old = inside(root, rel)?;
    let new = resolve(root, to)?;
    let hidden = new.file_name().is_none_or(|name| is_skipped_name(&name.to_string_lossy()));
    if old.parent() != new.parent() || hidden {
        return Err(format!("Not another spelling of {}: {}", rel, to));
    }
    let _alone = last_look();
    if fs::symlink_metadata(&old).is_err() || (fs::symlink_metadata(&new).is_ok() && !is_same_entry(&old, &new)) {
        return Ok(false);
    }
    if let Err(e) = fs::rename(&old, &new) {
        eprintln!("[sync] {} could not be renamed: {}", rel, e);
        return Ok(false);
    }
    // A file system may say yes and leave the name as it was
    Ok(inside(root, to).is_ok())
}

/// True when the file at `path` is what sync expects to find there:
/// `Some(sha)` = a file with that blob SHA, `None` = nothing at all.
/// A pull only replaces or deletes a file while this holds, so an edit made
/// since the scan is never written over.
pub fn matches_expected(path: &Path, expect: Option<&str>) -> bool {
    match (fs::read(path), expect) {
        (Ok(bytes), Some(sha)) => git_blob_sha(&bytes) == sha,
        (Err(e), None) => e.kind() == ErrorKind::NotFound,
        _ => false,
    }
}

/// Write `bytes` to a new temporary file beside `path` and return where it
/// is. `modified_ms` sets its last-modified time, which stays with the bytes
/// when the file is renamed or linked into place.
fn write_temp(path: &Path, bytes: &[u8], modified_ms: Option<u64>) -> Result<PathBuf, String> {
    let parent = path.parent().ok_or_else(|| format!("No folder for {}", path.display()))?;
    fs::create_dir_all(parent).map_err(|e| format!("Create dir error: {}", e))?;

    let (temp, mut file) = loop {
        // Not made from the file's own name, which may be as long as a name can be (#210)
        let serial = TEMP_SERIAL.fetch_add(1, Ordering::Relaxed);
        let temp = parent.join(format!("{}{}-{}.tmp", TEMP_MARK, std::process::id(), serial));
        // `create_new`: never write through something already sitting at the
        // temporary name (a link planted there would lead out of the vault)
        match fs::OpenOptions::new().write(true).create_new(true).open(&temp) {
            Ok(file) => break (temp, file),
            // Left by an earlier run that happened to have the same process id
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Write error: {}", e)),
        }
    };
    write_and_stamp(&mut file, bytes, modified_ms).map(|()| temp.clone()).map_err(|e| {
        drop(file);
        let _ = fs::remove_file(&temp);
        format!("Write error: {}", e)
    })
}

/// Fill an open, empty file and set its last-modified time.
fn write_and_stamp(file: &mut fs::File, bytes: &[u8], modified_ms: Option<u64>) -> std::io::Result<()> {
    file.write_all(bytes)?;
    // Best effort: a wrong time only affects the "last edited" order. A time
    // the platform cannot represent (it may come from a commit message or an
    // export file) is skipped rather than allowed to stop the write.
    if let Some(time) = modified_ms.and_then(|ms| UNIX_EPOCH.checked_add(Duration::from_millis(ms))) {
        let _ = file.set_modified(time);
    }
    file.sync_all()
}

/// Write a vault file, but only if it is what `expect` says
/// (`matches_expected`). False when it is not, and then nothing is written.
///
/// Asked twice: at first, so that nothing, not even a folder, is made in
/// vain; and once the bytes are on the disk and only the name is left to
/// change, because writing a large file takes long enough for the user or
/// another program to save the same one.
pub fn replace_expected(
    path: &Path,
    expect: Option<&str>,
    bytes: &[u8],
    modified_ms: Option<u64>,
) -> Result<bool, String> {
    if !matches_expected(path, expect) {
        return Ok(false);
    }
    write_atomic_if(path, bytes, modified_ms, || matches_expected(path, expect))
}

/// Write a file so that a reader sees either the old content or the new,
/// never part of each: the bytes go to a temporary file beside the target,
/// which is then renamed over it. `modified_ms` sets the file's
/// last-modified time (a pulled note keeps the time it was edited on the
/// other device).
pub fn write_atomic(path: &Path, bytes: &[u8], modified_ms: Option<u64>) -> Result<(), String> {
    write_atomic_if(path, bytes, modified_ms, || true).map(|_| ())
}

/// The same, unless `still_wanted` says no right before the rename. True if
/// the file was written.
fn write_atomic_if(
    path: &Path,
    bytes: &[u8],
    modified_ms: Option<u64>,
    still_wanted: impl FnOnce() -> bool,
) -> Result<bool, String> {
    let temp = write_temp(path, bytes, modified_ms)?;
    let _alone = last_look();
    if !still_wanted() {
        let _ = fs::remove_file(&temp);
        return Ok(false);
    }
    // The replacement keeps the old file's permissions
    if let Ok(meta) = fs::metadata(path) {
        let _ = fs::set_permissions(&temp, meta.permissions());
    }
    fs::rename(&temp, path).map(|()| true).map_err(|e| {
        let _ = fs::remove_file(&temp);
        format!("Write error: {}", e)
    })
}

/// Delete a vault file, but only if it still has the blob SHA `expect`.
/// False when it does not, and then it stays.
pub fn delete_expected(path: &Path, expect: &str) -> Result<bool, String> {
    take_expected(path, expect, || {
        fs::remove_file(path).map_err(|e| format!("Delete file error: {}", e))
    })
}

/// `delete_expected` for whoever takes the file away in another way: Recently
/// deleted moves it (#174).
pub fn take_expected(
    path: &Path,
    expect: &str,
    take: impl FnOnce() -> Result<(), String>,
) -> Result<bool, String> {
    let _alone = last_look();
    if !matches_expected(path, Some(expect)) {
        return Ok(false);
    }
    take().map(|()| true)
}

/// What came of `save_over`.
#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "kind", content = "text", rename_all = "lowercase")]
pub enum Saved {
    Saved,
    /// Nothing was written: the note holds this text, which the editor has not seen.
    Changed(String),
    /// Nothing was written: there is no such file (any more).
    Gone,
}

/// Save a note over the text that the editor last saw in it, and over nothing
/// else (#203). A sticky note, sync or another program may have written to it
/// since; what to do with both is for the page to decide. An error, and the
/// note stays as it was, if what is there cannot be read as text or the save
/// breaks off (#212).
///
/// On the computer the note is written in place, as any editor would: it stays
/// the same file to other programs that have it open. The phone saves in one
/// step (`write_atomic`), because iOS ends apps in the background.
pub fn save_over(path: &Path, seen: &str, content: &str) -> Result<Saved, String> {
    save_over_by(path, seen, content, cfg!(mobile))
}

fn save_over_by(path: &Path, seen: &str, content: &str, in_one_step: bool) -> Result<Saved, String> {
    // `None`: the text last seen is there, so the note is to be written
    let look = || match fs::read_to_string(path) {
        Ok(now) if now == content => Ok(Some(Saved::Saved)),
        Ok(now) if now != seen => Ok(Some(Saved::Changed(now))),
        Ok(_) => Ok(None),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Some(Saved::Gone)),
        Err(e) => Err(format!("Read error: {}", e)),
    };
    if in_one_step {
        // Looked at twice, for the reasons `replace_expected` has
        let mut found = look();
        if matches!(found, Ok(None)) {
            write_atomic_if(path, content.as_bytes(), None, || {
                found = look();
                matches!(found, Ok(None))
            })?;
        }
        return Ok(found?.unwrap_or(Saved::Saved));
    }
    let _alone = last_look();
    if let Some(answer) = look()? {
        return Ok(answer);
    }
    let written = fs::OpenOptions::new().write(true).open(path);
    written
        .and_then(|mut file| write_over(&mut file, seen.as_bytes(), content.as_bytes()))
        .map(|()| Saved::Saved)
        .map_err(|e| format!("Write error: {}", e))
}

/// The text of a note, and never one that a save of ours is halfway through.
pub fn read_text(path: &Path) -> Result<String, String> {
    let _alone = last_look();
    fs::read_to_string(path).map_err(|e| format!("Read error: {}", e))
}

/// What `write_over` writes to: an open file, or a full disk in its test.
trait Place {
    fn put(&mut self, at: usize, bytes: &[u8]) -> std::io::Result<()>;
    fn cut(&mut self, len: usize) -> std::io::Result<()>;
}

impl Place for fs::File {
    fn put(&mut self, at: usize, bytes: &[u8]) -> std::io::Result<()> {
        self.seek(SeekFrom::Start(at as u64))?;
        self.write_all(bytes)?;
        // A network drive may say only now that it is full
        self.sync_data()
    }

    fn cut(&mut self, len: usize) -> std::io::Result<()> {
        self.set_len(len as u64)
    }
}

/// Replace `old`, all that is in the file, by `new`. If that breaks off, `old`
/// is there again: on a full disk always, on a failing one if it lets us.
///
/// What needs more room goes first, behind the old text. Once that is on the
/// disk, the rest is written where the old text already has its room.
fn write_over(file: &mut impl Place, old: &[u8], new: &[u8]) -> std::io::Result<()> {
    let (start, more) = new.split_at(old.len().min(new.len()));
    if !more.is_empty() {
        file.put(old.len(), more).inspect_err(|_| {
            let _ = file.cut(old.len());
        })?;
    }
    let done = file.put(0, start).and_then(|()| file.cut(new.len()));
    if done.is_err() {
        let _ = file.put(0, old).and_then(|()| file.cut(old.len()));
    }
    done
}

/// How `write_new` can fail.
#[derive(Debug, PartialEq)]
pub enum NewFileError {
    /// Something already has that name. Nothing was written.
    Exists,
    Other(String),
}

/// Create a file that must not exist yet, and never replace one that does:
/// the opposite promise to `write_atomic`, for bringing in files from
/// outside (the Google Keep import). Whatever is at `path`, a file, a folder
/// or a link, stays as it is and the answer is `Exists`.
///
/// The bytes go to a temporary file first and are then *linked* into place.
/// Unlike a rename, creating a link fails when the name is taken, so there is
/// no moment in which another program's new file could be written over, and
/// a reader never sees half a file. On a volume without hard links (FAT,
/// exFAT, some network shares) the file is created directly instead, which
/// keeps the promise that matters here: nothing is replaced.
pub fn write_new(path: &Path, bytes: &[u8], modified_ms: Option<u64>) -> Result<(), NewFileError> {
    // Asked before anything is written: where nothing can be made, a file that
    // is there must not come out as an error (#198)
    if fs::symlink_metadata(path).is_ok() {
        return Err(NewFileError::Exists);
    }
    let temp = write_temp(path, bytes, modified_ms).map_err(NewFileError::Other)?;
    let linked = fs::hard_link(&temp, path);
    let _ = fs::remove_file(&temp);
    match linked {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => Err(NewFileError::Exists),
        Err(_) => create_exclusive(path, bytes, modified_ms),
    }
}

/// Create `path` and fill it, failing with `Exists` if anything has the name.
/// If filling it fails, the part that was written is removed again.
fn create_exclusive(path: &Path, bytes: &[u8], modified_ms: Option<u64>) -> Result<(), NewFileError> {
    let mut file = match fs::OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::AlreadyExists => return Err(NewFileError::Exists),
        Err(e) => return Err(NewFileError::Other(format!("Write error: {}", e))),
    };
    write_and_stamp(&mut file, bytes, modified_ms).map_err(|e| {
        drop(file);
        // Ours: `create_new` made it a moment ago
        let _ = fs::remove_file(path);
        NewFileError::Other(format!("Write error: {}", e))
    })
}

/// How a create-only write into the vault ended.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Placed {
    Written,
    /// The name is in use by a file with exactly these bytes: it is there already.
    Same,
    /// The name is in use by something else.
    Taken,
}

/// Create the vault file `rel` with `bytes`, unless the name is in use.
/// `root` must be the vault's canonical path.
///
/// For what comes in from outside the editor: the Google Keep import (#74)
/// and shares from other apps (#76). `Same` is what lets a run that was cut
/// short be repeated without writing anything twice. Its tests are in
/// `keep_import.rs`, where it was first written.
pub fn place(root: &Path, rel: &str, bytes: &[u8], modified: Option<u64>) -> Result<Placed, String> {
    let target = resolve(root, rel)?;
    match fs::symlink_metadata(&target) {
        Ok(meta) => {
            // Something has this name. It only counts as "the same file" when
            // it is a plain file, reached by exactly this spelling and by no
            // link, holding exactly these bytes.
            let same = meta.is_file()
                // Sizes first: no need to read a large file to learn it is another one
                && meta.len() == bytes.len() as u64
                && inside(root, rel).is_ok()
                && fs::read(&target).is_ok_and(|existing| existing == bytes);
            Ok(if same { Placed::Same } else { Placed::Taken })
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {
            let checked = inside(root, rel)?;
            match write_new(&checked, bytes, modified) {
                Ok(()) => Ok(Placed::Written),
                // Something took the name between the look and the write
                Err(NewFileError::Exists) => Ok(Placed::Taken),
                Err(NewFileError::Other(message)) => Err(message),
            }
        }
        Err(e) => Err(format!("Cannot look at {}: {}", rel, e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("docmd-sync-files-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(&dir).unwrap()
    }

    #[test]
    fn blob_sha_matches_git() {
        // The values `git hash-object` prints; src/lib/sync/gitBlob.test.ts
        // checks the TypeScript implementation against the same ones
        assert_eq!(git_blob_sha(b""), "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
        assert_eq!(git_blob_sha(b"hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a");
        assert_eq!(git_blob_sha(b"what is up, doc?"), "bd9dbf5aae1a3862dd1526723246b20206e5fc37");
        assert_eq!(git_blob_sha("é".as_bytes()), "4b04fff51468d8ab5201ab02b725dc477bc7cb45");
    }

    #[test]
    fn scan_lists_files_with_relative_slash_paths() {
        let root = temp_vault("scan");
        fs::write(root.join("Welcome.md"), "hello").unwrap();
        fs::create_dir_all(root.join("inbox").join("deep")).unwrap();
        fs::write(root.join("inbox").join("Groceries.md"), "- [ ] Eggs\n").unwrap();
        fs::write(root.join("inbox").join("deep").join("tram.png"), [1u8, 2, 3]).unwrap();

        let mut found = scan(&root).unwrap().files;
        found.sort_by(|a, b| a.path.cmp(&b.path));
        let paths: Vec<&str> = found.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(paths, ["Welcome.md", "inbox/Groceries.md", "inbox/deep/tram.png"]);
        assert_eq!(found[0].size, 5);
        assert_eq!(found[2].size, 3);
        assert!(found.iter().all(|e| e.modified > 1_577_836_800_000));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn scan_skips_what_the_file_tree_hides() {
        let root = temp_vault("scan-skip");
        fs::write(root.join("note.md"), "x").unwrap();
        fs::write(root.join(".DS_Store"), "x").unwrap();
        for dir in [".git", ".obsidian", "node_modules", "target"] {
            fs::create_dir_all(root.join(dir)).unwrap();
            fs::write(root.join(dir).join("inside.md"), "x").unwrap();
        }
        let Scan { files: found, left_out } = scan(&root).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].path, "note.md");
        // Named all the same: one of them may have been an ordinary folder until now (#217)
        let mut hidden: Vec<_> = left_out.iter().map(|out| (out.path.as_str(), out.why)).collect();
        hidden.sort_by_key(|(path, _)| *path);
        assert_eq!(hidden, [".git", ".obsidian", "node_modules", "target"].map(|name| (name, Why::Hidden)));
        let _ = fs::remove_dir_all(&root);
    }

    /// Leave a link to the folder `to` at `at`.
    fn link_folder(to: &Path, at: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(to, at).unwrap();
        // A junction: unlike a symlink it needs no special right, and it is what people use
        #[cfg(windows)]
        {
            let done = std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(at).arg(to).output().unwrap();
            assert!(done.status.success(), "{}", String::from_utf8_lossy(&done.stderr));
        }
    }

    fn left_out(root: &Path) -> (Vec<String>, Vec<(String, Why)>) {
        let found = scan(root).unwrap();
        let mut files: Vec<_> = found.files.into_iter().map(|e| e.path).collect();
        let mut left: Vec<_> = found.left_out.into_iter().map(|e| (e.path, e.why)).collect();
        files.sort();
        left.sort_by(|a, b| a.0.cmp(&b.0));
        (files, left)
    }

    #[test]
    fn scan_leaves_links_out_and_says_so() {
        let root = temp_vault("scan-links");
        let outside = temp_vault("scan-links-outside");
        fs::write(outside.join("secret.md"), "not in the vault").unwrap();
        fs::write(root.join("real.md"), "x").unwrap();
        fs::create_dir_all(root.join("a")).unwrap();
        link_folder(&outside, &root.join("a").join("linked-folder"));
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.join("secret.md"), root.join("link.md")).unwrap();

        let (files, left) = left_out(&root);
        assert_eq!(files, ["real.md"]);
        let mut expected = vec![("a/linked-folder".to_string(), Why::Link)];
        if cfg!(unix) {
            expected.push(("link.md".to_string(), Why::Link));
        }
        assert_eq!(left, expected);
        // The link first: removing the folder must not reach through it
        let _ = fs::remove_dir(root.join("a").join("linked-folder"));
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn scan_tells_gone_from_unreadable() {
        let root = temp_vault("scan-gone");
        for path in ["Work/One.md", "Home/Two.md", "a.md", "b.md"] {
            fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
            fs::write(root.join(path), "x").unwrap();
        }
        // Listed, and deleted before the scan gets to them
        let listed: Vec<_> = fs::read_dir(&root).unwrap().collect();
        fs::remove_dir_all(root.join("Work")).unwrap();
        fs::remove_file(root.join("a.md")).unwrap();
        let mut found = Scan::default();
        walk(listed.into_iter(), "", 0, &mut found).unwrap();

        let mut files: Vec<_> = found.files.iter().map(|f| f.path.as_str()).collect();
        files.sort();
        assert_eq!(files, ["Home/Two.md", "b.md"]);
        let mut left: Vec<_> = found.left_out.iter().map(|out| (out.path.as_str(), out.why)).collect();
        left.sort_by_key(|(path, _)| *path);
        assert_eq!(left, [("Work", Why::Gone), ("a.md", Why::Gone)]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn scan_names_a_folder_it_may_not_read_and_goes_on() {
        let root = temp_vault("scan-forbidden");
        fs::write(root.join("Welcome.md"), "x").unwrap();
        let closed = root.join("Closed");
        fs::create_dir_all(&closed).unwrap();
        fs::write(closed.join("Plan.md"), "x").unwrap();
        crate::commands::files::tests::forbid(&closed, true);
        // As root (some containers) nothing is forbidden
        let forbidden = fs::read_dir(&closed).is_err();
        let (files, left) = left_out(&root);
        crate::commands::files::tests::forbid(&closed, false);

        if forbidden {
            assert_eq!(files, ["Welcome.md"]);
            assert_eq!(left, [("Closed".to_string(), Why::Unreadable)]);
        }
        // Not so the vault itself: then nothing is known at all
        assert!(scan(&root.join("gone")).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    /// `chmod -R 644`: the names can be listed, and nothing behind them can be looked at.
    #[cfg(unix)]
    #[test]
    fn scan_names_files_it_cannot_look_at() {
        use std::os::unix::fs::PermissionsExt;
        let root = temp_vault("scan-644");
        let folder = root.join("Projects");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("Plan.md"), "x").unwrap();
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o644)).unwrap();
        let blind = fs::symlink_metadata(folder.join("Plan.md")).is_err();
        let (files, left) = left_out(&root);
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o755)).unwrap();

        if blind {
            assert!(files.is_empty());
            assert_eq!(left, [("Projects/Plan.md".to_string(), Why::Unreadable)]);
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn hash_files_tells_gone_from_unreadable() {
        let root = temp_vault("hash");
        fs::write(root.join("note.md"), "hello\n").unwrap();
        fs::create_dir_all(root.join("folder.md")).unwrap();

        let hashed = hash_files(
            &root,
            vec!["note.md".into(), "missing.md".into(), "folder.md".into(), "../outside.md".into()],
        );

        assert_eq!(
            hashed.get("note.md"),
            Some(&Some("ce013625030ba8dba906f756967f9e9ca394464a".to_string()))
        );
        // Gone: not in the answer at all
        assert!(!hashed.contains_key("missing.md"));
        // There but not readable as a file, or not a path in the vault: present, without a SHA
        assert_eq!(hashed.get("folder.md"), Some(&None));
        assert_eq!(hashed.get("../outside.md"), Some(&None));
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn hash_files_reports_a_file_without_read_permission_as_unreadable() {
        use std::os::unix::fs::PermissionsExt;
        let root = temp_vault("hash-perm");
        let locked = root.join("locked.md");
        fs::write(&locked, "private").unwrap();
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();

        let hashed = hash_files(&root, vec!["locked.md".into()]);

        // Root can read anything, so only assert when the permission bites
        if fs::read(&locked).is_err() {
            assert_eq!(hashed.get("locked.md"), Some(&None));
        }
        let _ = fs::set_permissions(&locked, fs::Permissions::from_mode(0o644));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_accepts_plain_relative_paths() {
        let root = Path::new("/vault");
        assert_eq!(resolve(root, "a.md").unwrap(), Path::new("/vault/a.md"));
        assert_eq!(
            resolve(root, "inbox/Trip to Lisbon.md").unwrap(),
            Path::new("/vault/inbox/Trip to Lisbon.md")
        );
    }

    #[test]
    fn resolve_refuses_every_way_out_of_the_vault() {
        let root = Path::new("/vault");
        for rel in [
            "",
            "/etc/passwd",
            "../outside.md",
            "a/../../b.md",
            "a//b.md",
            "./a.md",
            "a/./b.md",
            "a\\b.md",
            "..",
            "a/..",
            "nul\0byte.md",
        ] {
            assert!(resolve(root, rel).is_err(), "{:?} should be refused", rel);
        }
    }

    #[cfg(unix)]
    #[test]
    fn inside_refuses_a_path_that_leaves_through_a_symlink() {
        let root = temp_vault("inside");
        let outside = temp_vault("inside-outside");
        std::os::unix::fs::symlink(&outside, root.join("escape")).unwrap();

        assert!(inside(&root, "escape/new.md").is_err());
        assert!(inside(&root, "notes/new.md").is_ok());
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[cfg(unix)]
    #[test]
    fn inside_refuses_a_path_through_a_symlink_even_one_that_stays_in_the_vault() {
        // The scan leaves links out, so a file written through one would never
        // be seen again and would read as deleted on the next pass
        let root = temp_vault("inside-link");
        fs::create_dir_all(root.join("real")).unwrap();
        fs::write(root.join("real").join("note.md"), "x").unwrap();
        std::os::unix::fs::symlink(root.join("real"), root.join("alias")).unwrap();
        std::os::unix::fs::symlink(root.join("real").join("note.md"), root.join("link.md")).unwrap();

        assert!(inside(&root, "alias/note.md").is_err());
        assert!(inside(&root, "alias/new.md").is_err());
        assert!(inside(&root, "link.md").is_err());
        assert!(inside(&root, "real/note.md").is_ok());
        assert!(inside(&root, "real/new/deeper.md").is_ok());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn scan_and_the_path_rule_agree_on_how_deep_a_vault_goes() {
        let root = temp_vault("depth");
        let mut dir = root.clone();
        for i in 0..=MAX_DEPTH {
            dir.push(format!("f{i}"));
            if i + 1 == MAX_DEPTH {
                fs::create_dir_all(&dir).unwrap();
                fs::write(dir.join("seen.md"), "x").unwrap();
            }
        }
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("too-deep.md"), "x").unwrap();

        let Scan { files: found, left_out } = scan(&root).unwrap();
        assert_eq!(left_out, []);
        // 20 folders down is read; 21 is not (src/lib/sync/plan.ts leaves such paths out)
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].path.split('/').count(), MAX_DEPTH + 1);
        assert!(found[0].path.ends_with("seen.md"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn write_atomic_writes_bytes_creates_folders_and_sets_the_time() {
        let root = temp_vault("write");
        let target = root.join("inbox").join("new").join("note.md");
        let when = 1_765_000_000_123u64;

        write_atomic(&target, "pulled text".as_bytes(), Some(when)).unwrap();

        assert_eq!(fs::read_to_string(&target).unwrap(), "pulled text");
        let modified = modified_ms(&fs::metadata(&target).unwrap());
        // File systems keep times to different precision; within two seconds is the same edit
        assert!(modified.abs_diff(when) < 2_000, "{modified} vs {when}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn write_atomic_survives_a_time_no_clock_can_hold() {
        let root = temp_vault("write-time");
        let target = root.join("note.md");
        write_atomic(&target, b"text", Some(u64::MAX)).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "text");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn inside_refuses_a_name_the_disk_spells_differently() {
        let root = temp_vault("spelling");
        fs::create_dir_all(root.join("Inbox")).unwrap();
        fs::write(root.join("Inbox").join("Note.md"), "x").unwrap();

        // Spelled as on disk: fine, for the file and for a new one beside it
        assert!(inside(&root, "Inbox/Note.md").is_ok());
        assert!(inside(&root, "Inbox/new.md").is_ok());
        // Where capitals do not tell names apart, another spelling reaches the
        // same file or folder: refused. Where they do, it is simply a new path.
        if root.join("inbox").exists() {
            assert!(inside(&root, "inbox/Note.md").is_err());
            assert!(inside(&root, "Inbox/note.md").is_err());
            assert!(inside(&root, "inbox/new.md").is_err());
        } else {
            assert!(inside(&root, "inbox/new.md").is_ok());
        }
        let _ = fs::remove_dir_all(&root);
    }

    /// Capitals do not count on the disk of `root`.
    fn one_spelling(root: &Path) -> bool {
        fs::write(root.join("probe"), "").unwrap();
        let same = root.join("PROBE").exists();
        fs::remove_file(root.join("probe")).unwrap();
        same
    }

    #[test]
    fn a_name_can_change_in_its_capitals_only() {
        let root = fs::canonicalize(temp_vault("respell")).unwrap();
        fs::create_dir_all(root.join("Trips/deep")).unwrap();
        fs::write(root.join("Trips/deep/a.md"), "a").unwrap();
        fs::write(root.join("Trips/photo.heic"), "large").unwrap();
        fs::write(root.join("plan.md"), "the plan").unwrap();

        assert_eq!(respell(&root, "Trips", "trips"), Ok(true));
        assert_eq!(respell(&root, "trips/deep/a.md", "trips/deep/A.md"), Ok(true));
        assert_eq!(respell(&root, "plan.md", "Plan.md"), Ok(true));

        assert_eq!(names_in(&root), ["Plan.md", "trips"]);
        assert_eq!(names_in(&root.join("trips")), ["deep", "photo.heic"]);
        assert_eq!(names_in(&root.join("trips/deep")), ["A.md"]);
        assert_eq!(fs::read_to_string(root.join("Plan.md")).unwrap(), "the plan");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_new_spelling_never_costs_another_file_and_leads_nowhere_else() {
        let root = fs::canonicalize(temp_vault("respell-not")).unwrap();
        for folder in ["a", "b", "Target"] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        fs::write(root.join("a/one.md"), "one").unwrap();
        fs::write(root.join("b/two.md"), "two").unwrap();
        fs::write(root.join("a/other.md"), "other").unwrap();
        let elsewhere = fs::canonicalize(temp_vault("respell-elsewhere")).unwrap();
        fs::create_dir_all(elsewhere.join("Trips")).unwrap();
        link_folder(&elsewhere, &root.join("link"));

        // Something else has the name
        assert_eq!(respell(&root, "a", "b"), Ok(false));
        assert_eq!(respell(&root, "a/one.md", "a/other.md"), Ok(false));
        assert_eq!(fs::read_to_string(root.join("a/other.md")).unwrap(), "other");
        // Not through a link: that is somebody else's folder
        assert!(respell(&root, "link/Trips", "link/trips").is_err());
        assert_eq!(names_in(&elsewhere), ["Trips"]);
        fs::remove_dir(root.join("link")).or_else(|_| fs::remove_file(root.join("link"))).unwrap();
        assert_eq!(respell(&root, "gone.md", "Gone.md"), Ok(false));
        // Another folder, out of the vault, a name that doc-md hides
        assert!(respell(&root, "a/one.md", "b/one.md").is_err());
        assert!(respell(&root, "a/one.md", "a/../../one.md").is_err());
        assert!(respell(&root, "../a", "../A").is_err());
        assert!(respell(&root, "Target", "target").is_err());

        assert_eq!(names_in(&root), ["Target", "a", "b"]);
        assert_eq!(fs::read_to_string(root.join("a/one.md")).unwrap(), "one");
        assert_eq!(fs::read_to_string(root.join("b/two.md")).unwrap(), "two");
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&elsewhere);
    }

    #[test]
    #[cfg(windows)]
    fn a_folder_in_use_is_not_renamed_and_that_is_no_error() {
        // An error would end the whole pass, for as long as a program is open
        let root = fs::canonicalize(temp_vault("respell-busy")).unwrap();
        fs::create_dir_all(root.join("Trips")).unwrap();
        fs::write(root.join("Trips/a.md"), "a").unwrap();
        let in_use = fs::File::open(root.join("Trips/a.md")).unwrap();
        assert_eq!(respell(&root, "Trips", "trips"), Ok(false));
        assert_eq!(names_in(&root), ["Trips"]);
        drop(in_use);
        assert_eq!(respell(&root, "Trips", "trips"), Ok(true));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn an_empty_folder_in_other_capitals_does_not_block_a_pull() {
        // #184: the notes of `Trips` were deleted here, and there are new ones in `trips`
        let root = fs::canonicalize(temp_vault("way-in")).unwrap();
        fs::create_dir_all(root.join("Trips/2026/Rome")).unwrap();
        // The Finder leaves one of these wherever it has been
        fs::write(root.join("Trips/.DS_Store"), "").unwrap();

        let file = way_in(&root, "trips/2026/rome/a.md").unwrap();
        assert_eq!(replace_expected(&file, None, b"a", None), Ok(true));

        assert!(inside(&root, "trips/2026/rome/a.md").is_ok());
        let expected: &[&str] = if one_spelling(&root) { &["trips"] } else { &["Trips", "trips"] };
        assert_eq!(names_in(&root), expected);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn nothing_is_renamed_behind_a_link_or_in_a_hidden_folder() {
        let above = fs::canonicalize(temp_vault("way-in-link")).unwrap();
        let root = above.join("vault");
        for folder in ["elsewhere/Trips", "vault/node_modules/Lib", "vault/.vscode-settings/Lib", "vault/Long folder name"] {
            fs::create_dir_all(above.join(folder)).unwrap();
        }
        link_folder(&above.join("elsewhere"), &root.join("link"));
        // One that has the name of the empty folder it leads to
        link_folder(&above.join("elsewhere/Trips"), &root.join("trips"));
        assert!(way_in(&root, "trips/a.md").is_err());
        // The short name of a folder is no other spelling of it
        let _ = way_in(&root, "LONGFO~1/a.md");
        assert!(root.join("Long folder name").is_dir());
        assert!(names_in(&root).contains(&"Long folder name".to_string()));
        for path in ["link/trips/a.md", "Link/trips/a.md", "node_modules/lib/a.md", "Node_Modules/lib/a.md", "VSCODE~1/lib/a.md"] {
            let _ = way_in(&root, path);
        }
        assert!(way_in(&root, "link/trips/a.md").is_err());
        assert_eq!(names_in(&above.join("elsewhere")), ["Trips"]);
        assert_eq!(names_in(&root.join("node_modules")), ["Lib"]);
        assert_eq!(names_in(&root.join(".vscode-settings")), ["Lib"]);
        // Not through them: what they lead to is to stay
        fs::remove_dir(root.join("trips")).or_else(|_| fs::remove_file(root.join("trips"))).unwrap();
        fs::remove_dir(root.join("link")).or_else(|_| fs::remove_file(root.join("link"))).unwrap();
        let _ = fs::remove_dir_all(&above);
    }

    #[test]
    fn a_folder_that_holds_something_or_is_hidden_keeps_its_spelling() {
        let root = fs::canonicalize(temp_vault("way-in-not")).unwrap();
        if one_spelling(&root) {
            fs::create_dir_all(root.join("Trips/2026")).unwrap();
            fs::write(root.join("Trips/2026/a.md"), "a").unwrap();
            fs::create_dir_all(root.join("Code/.git")).unwrap();
            for hidden in ["node_modules", ".git", ".vscode-settings"] {
                fs::create_dir_all(root.join(hidden)).unwrap();
            }
            let before = names_in(&root);
            for path in ["trips/b.md", "code/b.md", "Node_Modules/b.md", ".Git/b.md", "../Trips/b.md"] {
                assert!(way_in(&root, path).is_err(), "{}", path);
            }
            // Free, where Windows gives folders no short names
            let _ = way_in(&root, "VSCODE~1/b.md");
            assert_eq!(names_in(&root), before);
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn write_atomic_replaces_a_file_and_leaves_no_temp_file() {
        let root = temp_vault("replace");
        let target = root.join("note.md");
        fs::write(&target, "old").unwrap();

        write_atomic(&target, b"new", None).unwrap();

        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        let names: Vec<String> = fs::read_dir(&root)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, ["note.md"]);
        let _ = fs::remove_dir_all(&root);
    }

    fn names_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn write_new_creates_the_file_its_folders_and_sets_the_time() {
        let root = temp_vault("new");
        let target = root.join("keep").join("Groceries.md");
        let when = 1_707_673_510_000u64;

        write_new(&target, b"- [ ] Milk\n", Some(when)).unwrap();

        assert_eq!(fs::read_to_string(&target).unwrap(), "- [ ] Milk\n");
        let modified = modified_ms(&fs::metadata(&target).unwrap());
        assert!(modified.abs_diff(when) < 2_000, "{modified} vs {when}");
        // No temporary file is left beside it
        assert_eq!(names_in(&root.join("keep")), ["Groceries.md"]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn write_new_never_replaces_what_is_there() {
        let root = temp_vault("new-exists");
        let note = root.join("note.md");
        fs::write(&note, "mine").unwrap();
        let an_hour_ago = SystemTime::now() - Duration::from_secs(3600);
        fs::File::options().write(true).open(&note).unwrap().set_modified(an_hour_ago).unwrap();
        let before = modified_ms(&fs::metadata(&note).unwrap());
        fs::create_dir_all(root.join("folder.md")).unwrap();

        assert_eq!(write_new(&note, b"theirs", Some(1_000)), Err(NewFileError::Exists));
        assert_eq!(write_new(&root.join("folder.md"), b"theirs", None), Err(NewFileError::Exists));

        // Untouched, down to its time, and nothing temporary left behind
        assert_eq!(fs::read_to_string(&note).unwrap(), "mine");
        assert_eq!(modified_ms(&fs::metadata(&note).unwrap()), before);
        assert_eq!(names_in(&root), ["folder.md", "note.md"]);
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn write_new_does_not_write_through_a_link() {
        let root = temp_vault("new-link");
        let outside = temp_vault("new-link-outside");
        fs::write(outside.join("target.md"), "outside the vault").unwrap();
        std::os::unix::fs::symlink(outside.join("target.md"), root.join("link.md")).unwrap();
        // A link that points at nothing is still a name that is taken
        std::os::unix::fs::symlink(outside.join("missing.md"), root.join("dangling.md")).unwrap();

        assert_eq!(write_new(&root.join("link.md"), b"x", None), Err(NewFileError::Exists));
        assert_eq!(write_new(&root.join("dangling.md"), b"x", None), Err(NewFileError::Exists));

        assert_eq!(fs::read_to_string(outside.join("target.md")).unwrap(), "outside the vault");
        assert!(!outside.join("missing.md").exists());
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn creating_directly_keeps_the_same_promises() {
        // The path taken on a volume without hard links
        let root = temp_vault("exclusive");
        let target = root.join("note.md");
        let when = 1_707_673_510_000u64;

        create_exclusive(&target, b"first", Some(when)).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "first");
        assert!(modified_ms(&fs::metadata(&target).unwrap()).abs_diff(when) < 2_000);

        assert_eq!(create_exclusive(&target, b"second", None), Err(NewFileError::Exists));
        assert_eq!(fs::read_to_string(&target).unwrap(), "first");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn replace_expected_leaves_alone_what_somebody_else_saved() {
        let root = temp_vault("replace-expected");
        let note = root.join("note.md");
        fs::write(&note, "hello\n").unwrap();
        let sha = "ce013625030ba8dba906f756967f9e9ca394464a";
        assert_eq!(replace_expected(&note, Some(sha), b"pulled", None), Ok(true));
        assert_eq!(replace_expected(&note, Some(sha), b"again", None), Ok(false));
        assert_eq!(fs::read(&note).unwrap(), b"pulled");

        // Its folder was deleted meanwhile: it does not come back empty
        assert_eq!(replace_expected(&root.join("gone").join("a.png"), Some(sha), b"x", None), Ok(false));
        assert!(!root.join("gone").exists());

        // Saved while the new bytes were being written to the disk
        let saved = || {
            fs::write(&note, "typed").unwrap();
            false
        };
        assert_eq!(write_atomic_if(&note, b"too late", None, saved), Ok(false));
        assert_eq!(fs::read(&note).unwrap(), b"typed");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1, "the temporary file is gone");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_note_is_saved_only_over_the_text_last_seen_in_it() {
        let root = temp_vault("save-over");
        let note = root.join("Plan.md");
        fs::write(&note, "seen").unwrap();
        assert_eq!(save_over(&note, "seen", "typed"), Ok(Saved::Saved));
        assert_eq!(fs::read_to_string(&note).unwrap(), "typed");

        // Somebody else wrote since
        assert_eq!(save_over(&note, "seen", "more"), Ok(Saved::Changed("typed".into())));
        assert_eq!(fs::read_to_string(&note).unwrap(), "typed");
        // They wrote the same: nothing to do
        assert_eq!(save_over(&note, "seen", "typed"), Ok(Saved::Saved));

        fs::remove_file(&note).unwrap();
        assert_eq!(save_over(&note, "typed", "more"), Ok(Saved::Gone));
        assert!(!note.exists());

        // There, and not text: neither "gone" nor something to write over
        fs::write(&note, [0xff, 0xfe, 0x00]).unwrap();
        assert!(save_over(&note, "typed", "more").is_err());
        assert_eq!(fs::read(&note).unwrap(), [0xff, 0xfe, 0x00]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_file_is_taken_away_only_as_it_was_seen_and_with_nobody_writing_meanwhile() {
        let root = temp_vault("take-expected");
        let note = root.join("Note.md");
        fs::write(&note, "seen").unwrap();
        let mut asked = false;
        let taken = take_expected(&note, &git_blob_sha(b"other"), || {
            asked = true;
            Ok(())
        });
        assert!(!taken.unwrap() && !asked);
        // Our other writers wait until it is gone (#203)
        let taken = take_expected(&note, &git_blob_sha(b"seen"), || {
            assert!(LAST_LOOK.try_lock().is_err());
            Err("full".to_string())
        });
        assert_eq!(taken.unwrap_err(), "full");
        assert_eq!(fs::read_to_string(&note).unwrap(), "seen");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_note_is_saved_in_place_on_a_computer_and_in_one_step_on_the_phone() {
        let root = temp_vault("save-how");
        for (in_one_step, tag) in [(false, "place"), (true, "step")] {
            let (note, other) = (root.join(format!("{tag}.md")), root.join(format!("{tag}-other.md")));
            fs::write(&note, "seen").unwrap();
            // A second name for the file: it shows what happens to that file
            fs::hard_link(&note, &other).unwrap();
            let save = |seen: &str, content: &str| save_over_by(&note, seen, content, in_one_step);
            // Longer, shorter, empty, and from empty
            for (seen, content) in [("seen", "seen, and more é"), ("seen, and more é", "less"), ("less", ""), ("", "new")] {
                assert_eq!(save(seen, content), Ok(Saved::Saved));
                assert_eq!(fs::read_to_string(&note).unwrap(), content);
            }
            assert_eq!(fs::read_to_string(&other).unwrap(), if in_one_step { "seen" } else { "new" });
            assert_eq!(save("seen", "typed"), Ok(Saved::Changed("new".into())));
            fs::remove_file(&note).unwrap();
            assert_eq!(save("new", "typed"), Ok(Saved::Gone));
            fs::remove_file(&other).unwrap();
        }
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0, "something was left behind");
        let _ = fs::remove_dir_all(&root);
    }

    /// A file on a disk with room for so many bytes, that fails for good after so many writes.
    struct Disk {
        file: Vec<u8>,
        room: usize,
        writes: usize,
    }

    impl Place for Disk {
        fn put(&mut self, at: usize, bytes: &[u8]) -> std::io::Result<()> {
            self.writes = self.writes.checked_sub(1).ok_or(ErrorKind::BrokenPipe)?;
            let fits = bytes.len().min(self.room.saturating_sub(at));
            // Like a real one: as much as fits is written
            let end = self.file.len().max(at + fits);
            self.file.resize(end, 0);
            self.file[at..at + fits].copy_from_slice(&bytes[..fits]);
            if fits == bytes.len() { Ok(()) } else { Err(ErrorKind::StorageFull.into()) }
        }

        fn cut(&mut self, len: usize) -> std::io::Result<()> {
            self.file.resize(len, 0);
            Ok(())
        }
    }

    #[test]
    fn a_save_that_does_not_fit_leaves_the_note_as_it_was() {
        let old = b"one\ntwo\n";
        for new in ["ONE\ntwo\nthree\n", "ONE", "", "ONE\nTWO\n"] {
            for room in old.len()..old.len() + 10 {
                let mut disk = Disk { file: old.to_vec(), room, writes: 9 };
                let saved = write_over(&mut disk, old, new.as_bytes());
                assert_eq!(saved.is_ok(), new.len() <= room, "{new:?} in {room}");
                let there = if saved.is_ok() { new.as_bytes() } else { old };
                assert_eq!(disk.file, there, "{new:?} in {room}");
            }
        }
        // The drive goes away before the text that is there was touched
        let mut disk = Disk { file: old.to_vec(), room: 99, writes: 1 };
        assert!(write_over(&mut disk, old, b"ONE\ntwo\nthree\n").is_err());
        assert!(disk.file.starts_with(old));
    }

    #[test]
    fn what_the_page_is_told_about_a_save() {
        let json = |saved: Saved| serde_json::to_string(&saved).unwrap();
        assert_eq!(json(Saved::Saved), r#"{"kind":"saved"}"#);
        assert_eq!(json(Saved::Changed("x".into())), r#"{"kind":"changed","text":"x"}"#);
        assert_eq!(json(Saved::Gone), r#"{"kind":"gone"}"#);
    }

    #[test]
    fn nobody_saves_between_the_last_look_and_the_write() {
        // Two windows save the same note at the same moment, over and over: a
        // text that was seen by nobody must never be written over
        let root = temp_vault("both-at-once");
        let note = root.join("Plan.md");
        fs::write(&note, "").unwrap();
        let add = |mark: char| {
            let note = note.clone();
            std::thread::spawn(move || {
                let mut seen = String::new();
                for _ in 0..200 {
                    while let Saved::Changed(now) = save_over(&note, &seen, &format!("{seen}{mark}")).unwrap() {
                        seen = now;
                    }
                    seen.push(mark);
                }
            })
        };
        let sticky = add('s');
        add('m').join().unwrap();
        sticky.join().unwrap();
        assert_eq!(fs::read_to_string(&note).unwrap().len(), 400);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn delete_expected_leaves_alone_what_somebody_else_saved() {
        let root = temp_vault("delete-expected");
        let note = root.join("Plan.md");
        fs::write(&note, "edited").unwrap();
        assert_eq!(delete_expected(&note, &git_blob_sha(b"seen")), Ok(false));
        assert!(note.exists());
        assert_eq!(delete_expected(&note, &git_blob_sha(b"edited")), Ok(true));
        assert!(!note.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_name_may_be_as_long_as_the_system_allows() {
        let root = temp_vault("long-name");
        let note = root.join(format!("{}.md", "n".repeat(252)));
        assert_eq!(write_new(&note, b"new", None), Ok(()));
        write_atomic(&note, b"pulled", None).unwrap();
        assert_eq!(fs::read(&note).unwrap(), b"pulled");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_leftover_temporary_file_is_not_in_the_way() {
        let root = temp_vault("leftover");
        // The names the next writes would take, whatever the other tests do meanwhile
        let next = TEMP_SERIAL.load(Ordering::Relaxed);
        for serial in next..next + 200 {
            fs::write(root.join(format!("{}{}-{}.tmp", TEMP_MARK, std::process::id(), serial)), "old").unwrap();
        }
        write_atomic(&root.join("Plan.md"), b"new", None).unwrap();
        assert_eq!(fs::read(root.join("Plan.md")).unwrap(), b"new");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_file_that_is_there_is_found_even_where_none_can_be_made() {
        let root = temp_vault("no-new-files");
        let note = root.join("Today.md");
        fs::write(&note, "x").unwrap();
        crate::commands::files::tests::forbid_new(&root, true);
        // As root (some containers) nothing is forbidden, and nothing is shown
        let forbidden = fs::write(root.join("other.md"), "x").is_err();
        let (there, other) = (write_new(&note, b"y", None), write_new(&root.join("new.md"), b"y", None));
        crate::commands::files::tests::forbid_new(&root, false);

        assert_eq!(there, Err(NewFileError::Exists));
        if forbidden {
            assert!(matches!(other, Err(NewFileError::Other(_))), "{other:?}");
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_note_that_is_only_in_icloud_is_named_and_never_gone() {
        let root = temp_vault("icloud");
        fs::create_dir_all(root.join("Work")).unwrap();
        for name in ["Here.md", ".Plan.md.icloud", ".icloud", "..hidden.icloud", ".node_modules.icloud"] {
            fs::write(root.join(name), "x").unwrap();
        }
        fs::write(root.join("Work").join(".Old.icloud"), "x").unwrap();

        let Scan { files, mut left_out } = scan(&root).unwrap();
        left_out.sort_by(|a, b| a.path.cmp(&b.path));
        assert_eq!(files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), ["Here.md"]);
        let cloud = |path: &str| LeftOut { path: path.into(), why: Why::Cloud };
        assert_eq!(left_out, [cloud("Plan.md"), cloud("Work/Old")]);
        // Moved off between the scan and the hash: there, but not to be read
        let hashed = hash_files(&root, vec!["Plan.md".into(), "Work/Old".into(), "Gone.md".into()]);
        assert_eq!(hashed, HashMap::from([("Plan.md".into(), None), ("Work/Old".into(), None)]));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn matches_expected_guards_against_a_changed_file() {
        let root = temp_vault("expect");
        let note = root.join("note.md");
        fs::write(&note, "hello\n").unwrap();
        let sha = "ce013625030ba8dba906f756967f9e9ca394464a";

        assert!(matches_expected(&note, Some(sha)));
        // Edited since the scan
        fs::write(&note, "hello, edited\n").unwrap();
        assert!(!matches_expected(&note, Some(sha)));
        // Expected nothing, found a file
        assert!(!matches_expected(&note, None));
        // Expected nothing, found nothing
        assert!(matches_expected(&root.join("missing.md"), None));
        // Expected a file, found nothing
        assert!(!matches_expected(&root.join("missing.md"), Some(sha)));
        // A folder where a file was expected to be absent
        fs::create_dir_all(root.join("folder")).unwrap();
        assert!(!matches_expected(&root.join("folder"), None));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn scan_clears_only_old_temp_files_of_its_own() {
        let root = temp_vault("stale");
        // The first is how 0.3 named them
        let stale = root.join(".note.md.docmd-sync-1-1.tmp");
        let stale_too = root.join(".docmd-sync-1-3.tmp");
        let fresh = root.join(".other.md.docmd-sync-1-2.tmp");
        let unrelated = root.join(".hidden.tmp");
        for path in [&stale, &stale_too, &fresh, &unrelated] {
            fs::write(path, "x").unwrap();
        }
        let two_hours_ago = SystemTime::now() - Duration::from_secs(7200);
        for path in [&stale, &stale_too, &unrelated] {
            fs::File::options().write(true).open(path).unwrap().set_modified(two_hours_ago).unwrap();
        }

        let found = scan(&root).unwrap();
        assert!(found.files.is_empty() && found.left_out.is_empty());

        assert!(!stale.exists() && !stale_too.exists());
        assert!(fresh.exists());
        assert!(unrelated.exists());
        let _ = fs::remove_dir_all(&root);
    }
}
