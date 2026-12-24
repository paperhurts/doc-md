use super::vault::{resolve_within, VaultState};
use crate::sync::files::{save_over, write_new, NewFileError, Saved};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct VaultEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    /// Last-modified time in milliseconds since the Unix epoch, or `None` when
    /// the platform could not report it. The phone's home grid sorts by it,
    /// and the frontend uses it to re-read only the notes that changed.
    pub modified: Option<u64>,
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
fn build_tree(dir: &Path, depth: usize) -> Result<Option<Vec<VaultEntry>>, String> {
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
            match build_tree(&path, depth + 1)? {
                Some(children) => Some(children),
                None => continue,
            }
        } else {
            None
        };

        entries.push(VaultEntry {
            name,
            path: path.to_string_lossy().to_string(),
            is_dir,
            modified,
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
    Ok(build_tree(&validated, 0)?.unwrap_or_default())
}

#[tauri::command]
pub async fn read_file(
    file_path: String,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<String, String> {
    let validated = vault_state.validate_path(&file_path).await?;
    fs::read_to_string(&validated).map_err(|e| format!("Read error: {}", e))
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
    let bytes = decode_base64(&contents_base64)?;
    if let Some(parent) = validated.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Create dir error: {}", e))?;
    }
    fs::write(&validated, bytes).map_err(|e| format!("Write error: {}", e))
}

#[tauri::command]
pub async fn delete_file(
    file_path: String,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<(), String> {
    let validated = vault_state.validate_path(&file_path).await?;
    if validated.is_dir() {
        fs::remove_dir_all(&validated).map_err(|e| format!("Delete dir error: {}", e))
    } else {
        fs::remove_file(&validated).map_err(|e| format!("Delete file error: {}", e))
    }
}

#[tauri::command]
pub async fn rename_file(
    old_path: String,
    new_path: String,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<(), String> {
    let validated_old = vault_state.validate_path(&old_path).await?;
    let validated_new = vault_state.validate_path(&new_path).await?;
    rename_no_clobber(&validated_old, &validated_new)
}

/// True when both paths name the same file on disk. A case-only rename on a
/// case-insensitive volume ("ideas.md" -> "Ideas.md") finds its target
/// already "existing": it is the file being renamed.
fn is_same_file(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (fs::metadata(a), fs::metadata(b)) {
            (Ok(ma), Ok(mb)) => ma.dev() == mb.dev() && ma.ino() == mb.ino(),
            _ => false,
        }
    }
    #[cfg(not(unix))]
    {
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
    if new.exists() && !is_same_file(old, new) {
        return Err(format!("Rename error: {} already exists", new.display()));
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
    use super::{build_tree, decode_base64, read_many, rename_no_clobber, FileRead};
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
    fn a_folder_that_may_not_be_read_is_left_out_and_the_rest_is_listed() {
        let root = unique_temp_dir("forbidden");
        fs::write(root.join("Welcome.md"), "x").unwrap();
        let music = root.join("My Music");
        fs::create_dir_all(&music).unwrap();
        forbid(&music, true);
        // As root (some containers) nothing is forbidden, and nothing is shown
        let forbidden = fs::read_dir(&music).is_err();

        let listed = build_tree(&root, 0);
        forbid(&music, false);

        let names: Vec<String> = listed.unwrap().unwrap().into_iter().map(|e| e.name).collect();
        if forbidden {
            assert_eq!(names, ["Welcome.md"]);
        }
        // The vault itself is another matter
        assert!(build_tree(&root.join("gone"), 0).is_err());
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

    #[test]
    fn tree_entries_carry_modified_times() {
        let root = unique_temp_dir("mtime");
        fs::write(root.join("note.md"), "x").unwrap();
        fs::create_dir_all(root.join("inbox")).unwrap();
        fs::write(root.join("inbox").join("quick.md"), "y").unwrap();

        let tree = build_tree(&root, 0).unwrap().unwrap();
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
