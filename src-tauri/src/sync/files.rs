//! File bytes for vault sync: scanning the vault, git blob SHAs, and writes
//! that can never leave half a file behind.
//!
//! Everything here works on plain paths and bytes, with no Tauri types, so it
//! is tested on its own.

use crate::commands::files::is_skipped_name;
use crate::commands::vault::canonicalize_or_parent;
use serde::Serialize;
use sha1::{Digest, Sha1};
use std::collections::HashMap;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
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

/// Every file in the vault that sync may handle. Follows the file tree's own
/// rule for what is hidden (dot-files, `node_modules`, `target`). Symlinks
/// are left out: a link could point outside the vault, or back into it.
pub fn scan(root: &Path) -> Result<Vec<ScanEntry>, String> {
    let mut out = Vec::new();
    walk(root, "", 0, &mut out)?;
    Ok(out)
}

fn walk(dir: &Path, prefix: &str, depth: usize, out: &mut Vec<ScanEntry>) -> Result<(), String> {
    if depth > MAX_DEPTH {
        return Ok(());
    }
    let entries = fs::read_dir(dir).map_err(|e| format!("Read dir error: {}", e))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("Entry error: {}", e))?;
        // A name that is not valid Unicode cannot be a path in the repo
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let path = entry.path();
        // `symlink_metadata` describes the link itself, not what it points to
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if is_skipped_name(&name) {
            remove_if_stale_temp(&path, &name, &meta);
            continue;
        }
        if meta.file_type().is_symlink() {
            continue;
        }
        let rel = if prefix.is_empty() { name } else { format!("{}/{}", prefix, name) };
        if meta.is_dir() {
            walk(&path, &rel, depth + 1, out)?;
        } else if meta.is_file() {
            out.push(ScanEntry { path: rel, size: meta.len(), modified: modified_ms(&meta) });
        }
    }
    Ok(())
}

/// Git blob SHA of each vault-relative path. A path that does not exist is
/// left out; a file that is there but cannot be read (in use by another
/// program, no permission, or a path that leaves the vault) is `None`.
/// The caller must not take "unreadable" for "gone": a gone file may be a
/// delete to pass on, an unreadable one never is.
pub fn hash_files(root: &Path, paths: Vec<String>) -> HashMap<String, Option<String>> {
    let mut out = HashMap::new();
    for rel in paths {
        let sha = match inside(root, &rel).map(fs::read) {
            Ok(Ok(bytes)) => Some(git_blob_sha(&bytes)),
            Ok(Err(e)) if e.kind() == ErrorKind::NotFound => continue,
            _ => None,
        };
        out.insert(rel, sha);
    }
    out
}

/// Clear away a temporary file that a cut-short write left behind.
fn remove_if_stale_temp(path: &Path, name: &str, meta: &fs::Metadata) {
    if !(name.starts_with('.') && name.contains(TEMP_MARK) && name.ends_with(".tmp")) {
        return;
    }
    let age = meta.modified().ok().and_then(|t| SystemTime::now().duration_since(t).ok());
    if meta.is_file() && age.is_some_and(|a| a > STALE_TEMP) {
        let _ = fs::remove_file(path);
    }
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
    let name = path
        .file_name()
        .ok_or_else(|| format!("No file name in {}", path.display()))?
        .to_string_lossy();
    fs::create_dir_all(parent).map_err(|e| format!("Create dir error: {}", e))?;

    let serial = TEMP_SERIAL.fetch_add(1, Ordering::Relaxed);
    // Only as much of the name as leaves room for the rest: 255 bytes is the
    // limit, and a note with a very long name must still be writable
    let start: String = name.chars().scan(0, |used, c| {
        *used += c.len_utf8();
        (*used <= 200).then_some(c)
    }).collect();
    let temp = parent.join(format!(".{}{}{}-{}.tmp", start, TEMP_MARK, std::process::id(), serial));

    let written = (|| -> std::io::Result<()> {
        // `create_new`: never write through something already sitting at the
        // temporary name (a link planted there would lead out of the vault)
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&temp)?;
        write_and_stamp(&mut file, bytes, modified_ms)
    })();

    match written {
        Ok(()) => Ok(temp),
        Err(e) => {
            let _ = fs::remove_file(&temp);
            Err(format!("Write error: {}", e))
        }
    }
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

/// Write a file so that a reader sees either the old content or the new,
/// never part of each: the bytes go to a temporary file beside the target,
/// which is then renamed over it. `modified_ms` sets the file's
/// last-modified time (a pulled note keeps the time it was edited on the
/// other device).
pub fn write_atomic(path: &Path, bytes: &[u8], modified_ms: Option<u64>) -> Result<(), String> {
    let temp = write_temp(path, bytes, modified_ms)?;
    // The replacement keeps the old file's permissions
    if let Ok(meta) = fs::metadata(path) {
        let _ = fs::set_permissions(&temp, meta.permissions());
    }
    fs::rename(&temp, path).map_err(|e| {
        let _ = fs::remove_file(&temp);
        format!("Write error: {}", e)
    })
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

        let mut found = scan(&root).unwrap();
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
        let found = scan(&root).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].path, "note.md");
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn scan_leaves_symlinks_out() {
        let root = temp_vault("scan-links");
        let outside = temp_vault("scan-links-outside");
        fs::write(outside.join("secret.md"), "not in the vault").unwrap();
        fs::write(root.join("real.md"), "x").unwrap();
        std::os::unix::fs::symlink(outside.join("secret.md"), root.join("link.md")).unwrap();
        std::os::unix::fs::symlink(&outside, root.join("linked-folder")).unwrap();

        let found = scan(&root).unwrap();
        assert_eq!(found.iter().map(|e| e.path.as_str()).collect::<Vec<_>>(), ["real.md"]);
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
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

        let found = scan(&root).unwrap();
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
        let stale = root.join(".note.md.docmd-sync-1-1.tmp");
        let fresh = root.join(".other.md.docmd-sync-1-2.tmp");
        let unrelated = root.join(".hidden.tmp");
        for path in [&stale, &fresh, &unrelated] {
            fs::write(path, "x").unwrap();
        }
        let two_hours_ago = SystemTime::now() - Duration::from_secs(7200);
        for path in [&stale, &unrelated] {
            fs::File::options().write(true).open(path).unwrap().set_modified(two_hours_ago).unwrap();
        }

        assert!(scan(&root).unwrap().is_empty());

        assert!(!stale.exists());
        assert!(fresh.exists());
        assert!(unrelated.exists());
        let _ = fs::remove_dir_all(&root);
    }
}
