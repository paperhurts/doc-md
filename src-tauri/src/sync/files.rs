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

/// Write a file so that a reader sees either the old content or the new,
/// never part of each: the bytes go to a temporary file beside the target,
/// which is then renamed over it. `modified_ms` sets the file's
/// last-modified time (a pulled note keeps the time it was edited on the
/// other device).
pub fn write_atomic(path: &Path, bytes: &[u8], modified_ms: Option<u64>) -> Result<(), String> {
    let parent = path.parent().ok_or_else(|| format!("No folder for {}", path.display()))?;
    let name = path
        .file_name()
        .ok_or_else(|| format!("No file name in {}", path.display()))?
        .to_string_lossy();
    fs::create_dir_all(parent).map_err(|e| format!("Create dir error: {}", e))?;

    let serial = TEMP_SERIAL.fetch_add(1, Ordering::Relaxed);
    let temp = parent.join(format!(".{}{}{}-{}.tmp", name, TEMP_MARK, std::process::id(), serial));

    let written = (|| -> std::io::Result<()> {
        // `create_new`: never write through something already sitting at the
        // temporary name (a link planted there would lead out of the vault)
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&temp)?;
        file.write_all(bytes)?;
        // Best effort: a wrong time only affects the "last edited" order. A
        // time the platform cannot represent (it comes from a commit message)
        // is skipped rather than allowed to stop the write.
        if let Some(time) = modified_ms.and_then(|ms| UNIX_EPOCH.checked_add(Duration::from_millis(ms))) {
            let _ = file.set_modified(time);
        }
        file.sync_all()?;
        // The replacement keeps the old file's permissions
        if let Ok(meta) = fs::metadata(path) {
            let _ = fs::set_permissions(&temp, meta.permissions());
        }
        fs::rename(&temp, path)
    })();

    written.map_err(|e| {
        let _ = fs::remove_file(&temp);
        format!("Write error: {}", e)
    })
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
