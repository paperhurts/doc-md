use super::vault::{entry_within, resolve_within, VaultState};
use crate::deleted::remove_whole;
use crate::sync::files::{read_text, save_over, write_atomic, write_new, NewFileError, Saved};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;
use tauri::Manager;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct VaultEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    /// Last-modified time in milliseconds since the Unix epoch, or `None` when
    /// the platform could not report it. The phone's home grid sorts by it,
    /// and the frontend uses it to re-read only the notes that changed.
    pub modified: Option<u64>,
    /// A link: `children` are those of the folder it leads to, and stay where
    /// they are when it is deleted. Only named in the answer if it is one.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_link: bool,
    pub children: Option<Vec<VaultEntry>>,
}

fn modified_ms(meta: &fs::Metadata) -> Option<u64> {
    let since_epoch = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    u64::try_from(since_epoch.as_millis()).ok()
}

/// Names the file tree never shows: hidden files and folders, and the two
/// build folders that turn up when a vault is also a code project. Vault sync
/// skips the same names (`sync::files::scan`), so what you see in the tree is
/// what syncs.
pub fn is_skipped_name(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules" || name == "target"
}

/// `Ok(None)` for a folder inside the vault that doc-md may not read, like the
/// links Windows keeps in Documents ("My Music"): it is left out (#193). Any
/// other failure is one of the whole listing. A folder that is out of reach
/// for a moment must not look like one whose notes are gone.
///
/// `shown` is what `dir` is called in the answer. The page makes paths from
/// the vault's own, and a file has to have one path only. The real one can be
/// quite another: for a vault behind a link, on a network drive, and on
/// Windows always (`\\?\C:\…`, #144, #222).
fn build_tree(dir: &Path, shown: &Path, depth: usize) -> Result<Option<Vec<VaultEntry>>, String> {
    if depth > 20 {
        return Ok(Some(vec![]));
    }

    let mut entries: Vec<VaultEntry> = Vec::new();
    let read_dir = match fs::read_dir(dir) {
        Err(e) if depth > 0 && e.kind() == std::io::ErrorKind::PermissionDenied => return Ok(None),
        read => read.map_err(|e| format!("Read dir error: {}", e))?,
    };

    for entry in read_dir {
        let entry = entry.map_err(|e| format!("Entry error: {}", e))?;
        let path = entry.path();
        let shown = shown.join(entry.file_name());
        let name = entry.file_name().to_string_lossy().to_string();

        // Skip hidden files/dirs and common non-note directories
        if is_skipped_name(&name) {
            continue;
        }

        // One stat for both answers; like `Path::is_dir`, it follows symlinks
        let meta = fs::metadata(&path).ok();
        let is_dir = meta.as_ref().is_some_and(|m| m.is_dir());
        let modified = meta.as_ref().and_then(modified_ms);
        let children = if is_dir {
            match build_tree(&path, &shown, depth + 1)? {
                Some(children) => Some(children),
                None => continue,
            }
        } else {
            None
        };

        entries.push(VaultEntry {
            name,
            path: shown.to_string_lossy().to_string(),
            is_dir,
            modified,
            is_link: entry.file_type().is_ok_and(|kind| kind.is_symlink()),
            children,
        });
    }

    // Sort: directories first, then alphabetically
    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    Ok(Some(entries))
}

#[tauri::command]
pub async fn list_files(
    vault_path: String,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<Vec<VaultEntry>, String> {
    let validated = vault_state.validate_path(&vault_path).await?;
    if !validated.is_dir() {
        return Err(format!("Not a directory: {}", vault_path));
    }
    Ok(build_tree(&validated, Path::new(&vault_path), 0)?.unwrap_or_default())
}

#[tauri::command]
pub async fn read_file(
    file_path: String,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<String, String> {
    let validated = vault_state.validate_path(&file_path).await?;
    read_text(&validated)
}

/// One file's answer in a `read_files` call: its text, or why there is none.
/// Exactly one of the two is set.
#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct FileRead {
    pub content: Option<String>,
    pub error: Option<String>,
}

/// Read many files of a vault, answers in the order asked. `vault_root` is
/// the vault's canonical folder; every path is held to it by the same rule
/// as `read_file`. A file that cannot be read (gone, not UTF-8, outside the
/// vault) gets an error entry and the others are still read, so one bad file
/// does not cost the index the rest of the vault.
pub(crate) fn read_many(vault_root: &Path, paths: &[String]) -> Vec<FileRead> {
    paths
        .iter()
        .map(|path| {
            let text = resolve_within(vault_root, path).and_then(|validated| {
                fs::read_to_string(&validated).map_err(|e| format!("Read error: {}", e))
            });
            match text {
                Ok(content) => FileRead { content: Some(content), error: None },
                Err(error) => FileRead { content: None, error: Some(error) },
            }
        })
        .collect()
}

/// The text of many notes in one call. Building the index used to take one
/// `read_file` call per note; on the phone each call is a round trip between
/// the page and this side, and the vault root was resolved again for each
/// one, which added up to about a second on a large vault (#168). The page
/// asks in batches, so one answer stays a bounded size.
#[tauri::command]
pub async fn read_files(
    file_paths: Vec<String>,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<Vec<FileRead>, String> {
    let vault_root = vault_state.vault_root().await?;
    Ok(read_many(&vault_root, &file_paths))
}

/// Save a note, but only over `seen`, the text it had when the page last looked
/// (`save_over`). For a note that is not there, there is `create_file`.
#[tauri::command]
pub async fn save_file(
    file_path: String,
    content: String,
    seen: String,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<Saved, String> {
    let validated = vault_state.validate_path(&file_path).await?;
    save_over(&validated, &seen, &content)
}

/// Create a file, never replacing anything: false, and nothing is written, if
/// the name is in use. Asking first and writing then would be two steps, and
/// "could not be read" is no answer to "is it there?" (#198).
#[tauri::command]
pub async fn create_file(
    file_path: String,
    content: String,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<bool, String> {
    let validated = vault_state.validate_path(&file_path).await?;
    match write_new(&validated, content.as_bytes(), None) {
        Ok(()) => Ok(true),
        Err(NewFileError::Exists) => Ok(false),
        Err(NewFileError::Other(e)) => Err(e),
    }
}

/// Decode standard base64 (with padding) without pulling in a crate.
/// Pasted images arrive base64-encoded from the webview.
pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    const ALPHABET: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut rev = [255u8; 256];
    for (i, &c) in ALPHABET.iter().enumerate() {
        rev[c as usize] = i as u8;
    }
    let bytes: Vec<u8> = input.bytes().filter(|b| !b" \t\r\n".contains(b)).collect();
    let trimmed: &[u8] = match bytes.iter().position(|&b| b == b'=') {
        Some(p) => &bytes[..p],
        None => &bytes,
    };
    let mut out = Vec::with_capacity(trimmed.len() * 3 / 4);
    let mut acc: u32 = 0;
    let mut acc_bits: u32 = 0;
    for &b in trimmed {
        let v = rev[b as usize];
        if v == 255 {
            return Err(format!("Invalid base64 character: {}", b as char));
        }
        acc = (acc << 6) | v as u32;
        acc_bits += 6;
        if acc_bits >= 8 {
            acc_bits -= 8;
            out.push((acc >> acc_bits) as u8);
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn write_binary_file(
    file_path: String,
    contents_base64: String,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<(), String> {
    let validated = vault_state.validate_path(&file_path).await?;
    // In one step: on a full disk no half picture is left behind (#212)
    write_atomic(&validated, &decode_base64(&contents_base64)?, None)
}

/// Delete a file or folder for good. False if part of a folder is still on the
/// disk, out of sight, and goes when the vault is opened again.
#[tauri::command]
pub async fn delete_file(
    app: tauri::AppHandle,
    file_path: String,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<bool, String> {
    let own_data = app.path().app_data_dir().map_err(|e| format!("No app data folder: {}", e))?;
    delete_unless_ours(&vault_state.vault_root().await?, &file_path, &own_data)
}

/// `delete_within`, but never a folder that doc-md's own data is in, Recently
/// deleted among it. The vault can be somebody's whole home folder.
fn delete_unless_ours(vault_root: &Path, path: &str, own_data: &Path) -> Result<bool, String> {
    let entry = entry_within(vault_root, path)?;
    let is_link = fs::symlink_metadata(&entry).is_ok_and(|meta| meta.file_type().is_symlink());
    if !is_link && fs::canonicalize(own_data).is_ok_and(|data| data.starts_with(&entry)) {
        return Err("doc-md keeps its own data in this folder".to_string());
    }
    delete_within(vault_root, path)
}

/// Delete a file, a folder with everything in it, or a link. What a link
/// leads to stays: it may be the only copy (#218). True: all of it is gone.
fn delete_within(vault_root: &Path, path: &str) -> Result<bool, String> {
    let entry = entry_within(vault_root, path)?;
    let kind = fs::symlink_metadata(&entry).map_err(|e| format!("Delete error: {}", e))?.file_type();
    // Windows removes a link to a folder the way it removes an empty folder
    #[cfg(windows)]
    let folder_link = std::os::windows::fs::FileTypeExt::is_symlink_dir(&kind);
    #[cfg(not(windows))]
    let folder_link = false;

    if folder_link {
        fs::remove_dir(&entry).map(|()| true).map_err(|e| format!("Delete link error: {}", e))
    } else if kind.is_dir() {
        remove_whole(&entry).map_err(|e| format!("Delete dir error: {}", e))
    } else {
        fs::remove_file(&entry).map(|()| true).map_err(|e| format!("Delete file error: {}", e))
    }
}

#[tauri::command]
pub async fn rename_file(
    old_path: String,
    new_path: String,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<(), String> {
    rename_within(&vault_state.vault_root().await?, &old_path, &new_path)
}

fn rename_within(vault_root: &Path, old: &str, new: &str) -> Result<(), String> {
    rename_no_clobber(&entry_within(vault_root, old)?, &entry_within(vault_root, new)?)
}

/// True when both paths name the same entry on disk. A case-only rename on a
/// case-insensitive volume ("ideas.md" -> "Ideas.md") finds its target
/// already "existing": it is the file being renamed. A link and the file it
/// leads to are two: moving one over the other would cost the file (#218).
pub(crate) fn is_same_entry(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (fs::symlink_metadata(a), fs::symlink_metadata(b)) {
            (Ok(ma), Ok(mb)) => ma.dev() == mb.dev() && ma.ino() == mb.ino(),
            _ => false,
        }
    }
    #[cfg(not(unix))]
    {
        let is_link = |path: &Path| fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink());
        if is_link(a) || is_link(b) {
            // `canonicalize` would follow them
            let spelled = |path: &Path| path.to_string_lossy().to_lowercase();
            return spelled(a) == spelled(b);
        }
        match (fs::canonicalize(a), fs::canonicalize(b)) {
            (Ok(ca), Ok(cb)) => ca == cb,
            _ => false,
        }
    }
}

/// Rename without ever replacing another file. `fs::rename` silently
/// overwrites an existing target, and on the phone a note is renamed every
/// time its title changes, so a clash would cost a whole note.
fn rename_no_clobber(old: &Path, new: &Path) -> Result<(), String> {
    // Not `exists`, which says no for a link that leads nowhere
    if fs::symlink_metadata(new).is_ok() && !is_same_entry(old, new) {
        let name = new.file_name().unwrap_or_default().to_string_lossy();
        return Err(format!("\"{}\" already exists", name));
    }
    if let Some(parent) = new.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Create dir error: {}", e))?;
    }
    fs::rename(old, new).map_err(|e| format!("Rename error: {}", e))
}

#[tauri::command]
pub async fn create_directory(
    dir_path: String,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<(), String> {
    let validated = vault_state.validate_path(&dir_path).await?;
    fs::create_dir_all(&validated).map_err(|e| format!("Create dir error: {}", e))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::{build_tree, decode_base64, delete_unless_ours, delete_within, read_many, rename_no_clobber, rename_within, FileRead};
    use std::fs;

    fn unique_temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("docmd-files-test-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Let nobody list this folder, or everybody again.
    pub(crate) fn forbid(dir: &std::path::Path, forbidden: bool) {
        deny(dir, "RD", 0o000, forbidden);
    }

    /// Let nobody create a file in this folder, or everybody again.
    pub(crate) fn forbid_new(dir: &std::path::Path, forbidden: bool) {
        deny(dir, "WD", 0o555, forbidden);
    }

    fn deny(dir: &std::path::Path, right: &str, mode: u32, forbidden: bool) {
        // One of the two is for the other system
        let _ = (right, mode);
        #[cfg(windows)]
        {
            let everybody = format!("*S-1-1-0:({right})");
            let rule = if forbidden { ["/deny", everybody.as_str()] } else { ["/remove:d", "*S-1-1-0"] };
            let done = std::process::Command::new("icacls").arg(dir).args(rule).output().unwrap();
            assert!(done.status.success(), "{}", String::from_utf8_lossy(&done.stderr));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(dir, fs::Permissions::from_mode(if forbidden { mode } else { 0o755 })).unwrap();
        }
    }

    #[test]
    fn a_folder_is_deleted_whole_or_not_at_all() {
        let root = fs::canonicalize(unique_temp_dir("whole")).unwrap();
        let work = root.join("home/Work");
        fs::create_dir_all(work.join("notes")).unwrap();
        fs::write(work.join("Plan.md"), "plan").unwrap();
        fs::write(work.join("notes/Old.md"), "old").unwrap();
        // Something in it cannot go: here the folder itself, on Windows also a
        // file that is open in another program
        #[cfg(windows)]
        let used = std::os::windows::fs::OpenOptionsExt::share_mode(fs::OpenOptions::new().read(true), 1)
            .open(work.join("notes/Old.md"))
            .unwrap();
        forbid_new(&root.join("home"), true);
        let result = delete_within(&root, &work.to_string_lossy());
        forbid_new(&root.join("home"), false);
        let whole = work.join("Plan.md").exists() && work.join("notes/Old.md").exists();
        // Root (some containers) is stopped by nothing
        assert!(if result.is_ok() { !work.exists() } else { whole }, "half of it is gone: {result:?}");
        #[cfg(windows)]
        drop(used);
        delete_within(&root, &work.to_string_lossy()).unwrap();
        assert_eq!(fs::read_dir(root.join("home")).unwrap().count(), 0, "nothing of ours stays beside it");
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_said_to_be_one() {
        let root = unique_temp_dir("link-listed");
        fs::create_dir_all(root.join("Real")).unwrap();
        fs::write(root.join("Real/A.md"), "a").unwrap();
        std::os::unix::fs::symlink(root.join("Real"), root.join("door")).unwrap();
        let listed = build_tree(&root, &root, 0).unwrap().unwrap();
        let seen: Vec<_> = listed.iter().map(|e| (e.name.as_str(), e.is_dir, e.is_link, e.children.as_ref().unwrap().len())).collect();
        assert_eq!(seen, [("door", true, true, 1), ("Real", true, false, 1)]);
        // Thousands of files are listed at a time: only a link says what it is
        let json = serde_json::to_string(&listed).unwrap();
        assert_eq!(json.matches("is_link").count(), 1, "{json}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_folder_that_may_not_be_read_is_left_out_and_the_rest_is_listed() {
        let root = unique_temp_dir("forbidden");
        fs::write(root.join("Welcome.md"), "x").unwrap();
        let music = root.join("My Music");
        fs::create_dir_all(&music).unwrap();
        forbid(&music, true);
        // As root (some containers) nothing is forbidden, and nothing is shown
        let forbidden = fs::read_dir(&music).is_err();

        let listed = build_tree(&root, &root, 0);
        forbid(&music, false);

        let names: Vec<String> = listed.unwrap().unwrap().into_iter().map(|e| e.name).collect();
        if forbidden {
            assert_eq!(names, ["Welcome.md"]);
        }
        // The vault itself is another matter
        assert!(build_tree(&root.join("gone"), &root, 0).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_folder_with_the_apps_own_data_in_it_is_not_deleted() {
        let root = fs::canonicalize(unique_temp_dir("own-data")).unwrap();
        let data = root.join("Library").join("com.docmd.app");
        fs::create_dir_all(data.join("deleted")).unwrap();
        fs::create_dir_all(root.join("Library 2")).unwrap();
        let path = |rel: &str| root.join(rel).to_string_lossy().into_owned();
        for ours in ["Library", "Library/com.docmd.app"] {
            assert!(delete_unless_ours(&root, &path(ours), &data).is_err(), "{ours}");
        }
        assert!(data.join("deleted").is_dir());
        // A name that only starts the same, and what is beside or in it
        delete_unless_ours(&root, &path("Library 2"), &data).unwrap();
        delete_unless_ours(&root, &path("Library/com.docmd.app/deleted"), &data).unwrap();
        assert!(!root.join("Library 2").exists() && data.is_dir());
        // No such folder yet: nothing to keep
        delete_unless_ours(&root, &path("Library"), &root.join("nowhere")).unwrap();
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rename_refuses_to_replace_another_file() {
        let root = unique_temp_dir("noclobber");
        let (a, b) = (root.join("a.md"), root.join("b.md"));
        fs::write(&a, "note a").unwrap();
        fs::write(&b, "note b").unwrap();

        let err = rename_no_clobber(&a, &b).unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        // Both notes are untouched
        assert_eq!(fs::read_to_string(&a).unwrap(), "note a");
        assert_eq!(fs::read_to_string(&b).unwrap(), "note b");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rename_moves_to_a_free_name_and_creates_folders() {
        let root = unique_temp_dir("move");
        let a = root.join("a.md");
        let target = root.join("sub").join("c.md");
        fs::write(&a, "note a").unwrap();

        rename_no_clobber(&a, &target).unwrap();
        assert!(!a.exists());
        assert_eq!(fs::read_to_string(&target).unwrap(), "note a");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rename_onto_itself_is_allowed() {
        // What a case-only rename looks like on a case-insensitive volume:
        // the target "exists", and it is the same file
        let root = unique_temp_dir("self");
        let a = root.join("a.md");
        fs::write(&a, "note a").unwrap();

        rename_no_clobber(&a, &a).unwrap();
        assert_eq!(fs::read_to_string(&a).unwrap(), "note a");
        let _ = fs::remove_dir_all(&root);
    }

    /// The names in a folder, sorted.
    fn names(dir: &std::path::Path) -> Vec<String> {
        let mut names: Vec<String> =
            fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    /// Make `link` lead to the folder `to`, the way a user can without being an administrator.
    fn link_folder(link: &std::path::Path, to: &std::path::Path) {
        #[cfg(windows)]
        {
            // `mklink` does not know the long form of a path
            let plain = |path: &std::path::Path| path.to_string_lossy().replace(r"\\?\", "");
            let made = std::process::Command::new("cmd").args(["/c", "mklink", "/J", &plain(link), &plain(to)]).output().unwrap();
            assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(to, link).unwrap();
    }

    #[test]
    fn a_rename_may_change_nothing_but_the_capitals() {
        let root = vault_dir("capitals");
        fs::write(root.join("plan.md"), "x").unwrap();
        fs::create_dir_all(root.join("inbox")).unwrap();
        rename_within(&root, &asked(&root.join("plan.md")), &asked(&root.join("Plan.md"))).unwrap();
        rename_within(&root, &asked(&root.join("inbox")), &asked(&root.join("Inbox"))).unwrap();
        assert_eq!(names(&root), ["Inbox", "Plan.md"]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn deleting_or_renaming_a_link_leaves_alone_what_it_leads_to() {
        let root = vault_dir("links");
        let projects = root.join("Projects 2026");
        fs::create_dir_all(&projects).unwrap();
        fs::write(projects.join("Plan.md"), "the only copy").unwrap();
        let link = root.join("Current");
        link_folder(&link, &projects);

        rename_within(&root, &asked(&link), &asked(&root.join("Now"))).unwrap();
        assert_eq!(names(&root), ["Now", "Projects 2026"]);
        assert_eq!(names(&root.join("Now")), ["Plan.md"]);
        // Only its capitals; and never over what it leads to
        rename_within(&root, &asked(&root.join("Now")), &asked(&root.join("now"))).unwrap();
        for (from, to) in [("now", "Projects 2026"), ("Projects 2026", "now")] {
            let err = rename_within(&root, &asked(&root.join(from)), &asked(&root.join(to))).unwrap_err();
            assert!(err.contains("already exists"), "{err}");
        }

        delete_within(&root, &asked(&root.join("now"))).unwrap();
        assert_eq!(names(&root), ["Projects 2026"]);
        assert_eq!(fs::read_to_string(projects.join("Plan.md")).unwrap(), "the only copy");

        // One that leads nowhere can be deleted too, and its name is taken
        link_folder(&link, &projects);
        delete_within(&root, &asked(&projects)).unwrap();
        fs::write(root.join("a.md"), "a").unwrap();
        assert!(rename_within(&root, &asked(&root.join("a.md")), &asked(&link)).is_err());
        delete_within(&root, &asked(&link)).unwrap();
        assert_eq!(names(&root), ["a.md"]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    #[cfg(unix)]
    fn deleting_or_renaming_a_linked_note_leaves_the_note_alone() {
        let root = vault_dir("linked-note");
        fs::write(root.join("2026-12-24.md"), "today").unwrap();
        let link = root.join("today.md");
        std::os::unix::fs::symlink(root.join("2026-12-24.md"), &link).unwrap();
        assert!(rename_within(&root, &asked(&link), &asked(&root.join("2026-12-24.md"))).is_err());
        delete_within(&root, &asked(&link)).unwrap();
        assert_eq!(names(&root), ["2026-12-24.md"]);
        assert_eq!(fs::read_to_string(root.join("2026-12-24.md")).unwrap(), "today");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_link_cannot_be_used_to_delete_or_move_something_outside_the_vault() {
        let base = vault_dir("link-outside");
        let (root, other) = (base.join("vault"), base.join("other"));
        for dir in [&root, &other] {
            fs::create_dir_all(dir).unwrap();
            fs::write(dir.join("a.md"), "x").unwrap();
        }
        link_folder(&root.join("out"), &other);
        let through = asked(&root.join("out").join("a.md"));
        assert!(delete_within(&root, &through).unwrap_err().contains("outside the vault"));
        assert!(rename_within(&root, &through, &asked(&root.join("b.md"))).is_err());
        assert!(rename_within(&root, &asked(&root.join("a.md")), &asked(&root.join("out").join("b.md"))).is_err());
        assert_eq!(names(&other), ["a.md"]);
        let _ = fs::remove_dir_all(&base);
    }

    /// Everything that happens to a note, with the paths the page has: the
    /// vault's own, and for the note the one from the list.
    fn use_vault_at(opened: &std::path::Path) {
        let root = fs::canonicalize(opened).unwrap();
        fs::create_dir_all(opened.join("inbox")).unwrap();
        fs::write(opened.join("inbox").join("a.md"), "note a").unwrap();
        let listed = build_tree(&root, opened, 0).unwrap().unwrap();
        let note = &listed[0].children.as_ref().unwrap()[0].path;
        assert_eq!(*note, asked(&opened.join("inbox").join("a.md")));
        assert_eq!(read_many(&root, &[note.clone()]), [text("note a")]);
        rename_within(&root, note, &asked(&opened.join("b.md"))).unwrap();
        assert_eq!(names(&root), ["b.md", "inbox"]);
        delete_within(&root, &asked(&opened.join("b.md"))).unwrap();
        assert_eq!(names(&root), ["inbox"]);
    }

    #[test]
    fn a_vault_behind_a_link_is_listed_under_the_path_it_was_opened_with() {
        let base = vault_dir("linked-vault");
        fs::create_dir_all(base.join("moved")).unwrap();
        link_folder(&base.join("notes"), &base.join("moved"));
        use_vault_at(&base.join("notes"));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    #[cfg(windows)]
    fn so_is_one_on_a_network_share() {
        let root = unique_temp_dir("share");
        // This computer's own drive as a share: \\localhost\C$\…
        let shared = root.to_string_lossy().replacen(':', "$", 1);
        let shared = std::path::PathBuf::from(format!(r"\\localhost\{shared}"));
        if fs::read_dir(&shared).is_ok() {
            use_vault_at(&shared);
        } else {
            eprintln!("not checked: {} is only there for an administrator", shared.display());
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn tree_entries_carry_modified_times() {
        let root = unique_temp_dir("mtime");
        fs::write(root.join("note.md"), "x").unwrap();
        fs::create_dir_all(root.join("inbox")).unwrap();
        fs::write(root.join("inbox").join("quick.md"), "y").unwrap();

        let tree = build_tree(&root, &root, 0).unwrap().unwrap();
        let note = tree.iter().find(|e| e.name == "note.md").unwrap();
        // Written a moment ago: after 2020, and not in the future
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        let modified = note.modified.expect("file has a modified time");
        assert!(modified > 1_577_836_800_000 && modified <= now + 1_000, "{modified}");

        let inbox = tree.iter().find(|e| e.name == "inbox").unwrap();
        let quick = &inbox.children.as_ref().unwrap()[0];
        assert!(quick.modified.is_some());
        let _ = fs::remove_dir_all(&root);
    }

    /// A fresh folder for a `read_many` test, as the canonical path a vault root is.
    fn vault_dir(tag: &str) -> std::path::PathBuf {
        fs::canonicalize(unique_temp_dir(tag)).unwrap()
    }

    fn asked(path: &std::path::Path) -> String {
        path.to_string_lossy().into_owned()
    }

    fn text(content: &str) -> FileRead {
        FileRead { content: Some(content.to_string()), error: None }
    }

    fn refusal(read: &FileRead) -> &str {
        assert!(read.content.is_none(), "expected no text, got {read:?}");
        read.error.as_deref().expect("an entry without text says why")
    }

    #[test]
    fn read_many_answers_in_the_order_asked() {
        let root = vault_dir("readmany-order");
        fs::create_dir_all(root.join("inbox")).unwrap();
        fs::write(root.join("a.md"), "note a").unwrap();
        fs::write(root.join("inbox").join("b.md"), "note b").unwrap();

        let paths = vec![asked(&root.join("inbox").join("b.md")), asked(&root.join("a.md"))];
        assert_eq!(read_many(&root, &paths), vec![text("note b"), text("note a")]);
        assert!(read_many(&root, &[]).is_empty());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn read_many_goes_on_past_a_file_it_cannot_read() {
        // One bad file must not cost the index every note after it
        let root = vault_dir("readmany-bad");
        fs::write(root.join("a.md"), "note a").unwrap();
        fs::write(root.join("bytes.md"), [0xff, 0xfe, 0x00]).unwrap(); // not UTF-8
        fs::write(root.join("c.md"), "note c").unwrap();

        let paths = vec![
            asked(&root.join("a.md")),
            asked(&root.join("gone.md")),
            asked(&root.join("bytes.md")),
            asked(&root.join("c.md")),
        ];
        let got = read_many(&root, &paths);
        assert_eq!(got.len(), 4);
        assert_eq!(got[0], text("note a"));
        assert!(refusal(&got[1]).starts_with("Read error"), "{:?}", got[1]);
        assert!(refusal(&got[2]).starts_with("Read error"), "{:?}", got[2]);
        assert_eq!(got[3], text("note c"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn read_many_refuses_what_lies_outside_the_vault() {
        // The same boundary as `read_file`, for every path in the list
        let base = vault_dir("readmany-outside");
        let vault = base.join("vault");
        fs::create_dir_all(&vault).unwrap();
        fs::write(vault.join("in.md"), "inside").unwrap();
        fs::write(base.join("secret.md"), "outside").unwrap();

        let paths = vec![
            asked(&base.join("secret.md")),             // plainly outside
            asked(&vault.join("..").join("secret.md")), // climbing out
            asked(&vault.join("in.md")),
        ];
        let got = read_many(&vault, &paths);
        assert!(refusal(&got[0]).contains("outside the vault"), "{:?}", got[0]);
        assert!(refusal(&got[1]).contains("outside the vault"), "{:?}", got[1]);
        assert_eq!(got[2], text("inside"));
        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn read_many_refuses_a_link_that_leads_out_of_the_vault() {
        let base = vault_dir("readmany-link");
        let vault = base.join("vault");
        fs::create_dir_all(&vault).unwrap();
        fs::write(base.join("secret.md"), "outside").unwrap();
        std::os::unix::fs::symlink(base.join("secret.md"), vault.join("link.md")).unwrap();

        let got = read_many(&vault, &[asked(&vault.join("link.md"))]);
        assert!(refusal(&got[0]).contains("outside the vault"), "{:?}", got[0]);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn decodes_simple_ascii() {
        assert_eq!(decode_base64("aGVsbG8=").unwrap(), b"hello");
    }

    #[test]
    fn decodes_no_padding_needed() {
        assert_eq!(decode_base64("Zm9vYmFy").unwrap(), b"foobar");
    }

    #[test]
    fn decodes_double_padding() {
        assert_eq!(decode_base64("Zg==").unwrap(), b"f");
    }

    #[test]
    fn decodes_binary_png_header() {
        // \x89PNG\r\n\x1a\n
        assert_eq!(
            decode_base64("iVBORw0KGgo=").unwrap(),
            [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
        );
    }

    #[test]
    fn ignores_whitespace() {
        assert_eq!(decode_base64("aGVs\nbG8=").unwrap(), b"hello");
    }

    #[test]
    fn rejects_invalid_characters() {
        assert!(decode_base64("aGV$bG8=").is_err());
    }

    #[test]
    fn empty_input_gives_empty_output() {
        assert_eq!(decode_base64("").unwrap(), Vec::<u8>::new());
    }
}
