use super::files::is_skipped_name;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;

/// Names that are none on Windows, and lead somewhere else: into a hidden
/// stream (`:`, #202), or out of the vault. In a path of the long form
/// (`\\?\C:\…`) a `/` does not separate names, neither for Rust nor in
/// Windows' own rules, but `canonicalize` treats it as if it did: what was
/// checked and what is then opened would be two different files (#231).
fn refuse_no_names(path: &str) -> Result<(), String> {
    let no_name = |part: std::path::Component| {
        matches!(part, std::path::Component::Normal(name) if name.to_string_lossy().contains([':', '/']))
    };
    if cfg!(windows) && Path::new(path).components().any(no_name) {
        return Err(format!("A name cannot contain \":\" or \"/\" on Windows: {}", path));
    }
    Ok(())
}

/// Validate that a filesystem path is within the vault boundary.
/// For paths that don't exist yet (a first screenshot into a not-yet-created
/// attachments/ folder), canonicalize the nearest EXISTING ancestor and
/// re-append the missing components. The missing tail bypasses
/// canonicalization, so any `.`/`..` in it is refused rather than resolved —
/// on Windows a lexical `..` after a nonexistent component would otherwise
/// escape the vault before the containment check.
///
/// A `:` in a name is refused on Windows. There, `Meeting: plan.md` is not a
/// file but a hidden stream of one called `Meeting`: it can be written and
/// read, and no list ever shows it (#202).
pub(crate) fn canonicalize_or_parent(path: &str) -> Result<PathBuf, String> {
    refuse_no_names(path)?;
    if let Ok(canon) = fs::canonicalize(path) {
        return Ok(canon);
    }
    let p = PathBuf::from(path);
    if p
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::CurDir))
    {
        return Err(format!("Relative components not allowed in new paths: {}", path));
    }
    let mut base = p.clone();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    loop {
        match (base.parent(), base.file_name()) {
            (Some(parent), Some(name)) => {
                tail.push(name.to_os_string());
                base = parent.to_path_buf();
            }
            _ => return Err(format!("Cannot resolve path: {}", path)),
        }
        if let Ok(canon) = fs::canonicalize(&base) {
            let mut out = canon;
            for c in tail.iter().rev() {
                out.push(c);
            }
            return Ok(out);
        }
    }
}

/// The vault boundary, in one place: `path`, resolved, must lie inside
/// `vault_root`, which has to be canonical already (`VaultState::vault_root`).
/// Every command that touches a file goes through this, one path at a time
/// (`VaultState::validate_path`) or many (`read_files`).
pub(crate) fn resolve_within(vault_root: &Path, path: &str) -> Result<PathBuf, String> {
    let requested = canonicalize_or_parent(path)?;
    if !requested.starts_with(vault_root) {
        return Err(format!("Path is outside the vault: {}", path));
    }
    if let Some(name) = hidden_by_spelling(vault_root, Path::new(path)) {
        return Err(format!("\"{name}\" is a folder here that doc-md hides, however it is spelled. Choose another name"));
    }
    Ok(requested)
}

/// A folder that was asked for as `Target` and is the `target` that doc-md
/// hides: a note in there would be in no list, no search and no sync (#244).
/// A link that leads to such a folder has a name of its own, and is shown.
fn hidden_by_spelling(vault_root: &Path, asked: &Path) -> Option<String> {
    asked.ancestors().find_map(|step| {
        let typed = step.file_name()?.to_string_lossy().into_owned();
        let hidden = typed.to_lowercase();
        if is_skipped_name(&typed) || !is_skipped_name(&hidden) {
            return None;
        }
        let real = fs::canonicalize(step).ok()?;
        let folder = fs::canonicalize(step.parent()?).ok()?;
        (folder.starts_with(vault_root) && real == folder.join(&hidden)).then_some(hidden)
    })
}

/// The same for what is deleted or renamed: the entry at `path` itself. Only
/// the folder it is in is resolved. Its own name stays as it was typed, so
/// that a link is a link and not what it leads to (#218), and so that a new
/// name may differ from the old one in nothing but its capitals (#220).
pub(crate) fn entry_within(vault_root: &Path, path: &str) -> Result<PathBuf, String> {
    refuse_no_names(path)?;
    let entry = Path::new(path);
    let (Some(folder), Some(name)) = (entry.parent(), entry.file_name()) else {
        return Err(format!("Cannot resolve path: {}", path));
    };
    let folder = resolve_within(vault_root, &folder.to_string_lossy())?;
    let entry = folder.join(name);
    // Whatever the name was: what comes out is one more step down
    if entry.parent() != Some(folder.as_path()) {
        return Err(format!("Path is outside the vault: {}", path));
    }
    Ok(entry)
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct VaultConfig {
    pub path: String,
    pub name: String,
}

/// Display name of the phone vault. The vault is the app's Documents folder
/// itself, which the Files app already shows under the app's name
/// (On My iPhone → doc-md, via UIFileSharingEnabled), so the folder's own
/// name ("Documents") is never what the user sees.
#[cfg_attr(desktop, allow(dead_code))]
const MOBILE_VAULT_NAME: &str = "doc-md";

/// Display name for a vault folder: its last path component.
fn vault_name(dir: &Path) -> String {
    dir.file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "Vault".to_string())
}

/// Create `dir` if it doesn't exist and describe it as a vault called `name`.
/// The path is canonicalized so it matches what list_files returns: iOS
/// hands out `/var/mobile/...` paths while the real location is
/// `/private/var/mobile/...`, and the frontend strips the vault path as a
/// prefix from every tree entry.
#[cfg_attr(desktop, allow(dead_code))]
fn ensure_vault_dir(dir: &Path, name: &str) -> Result<VaultConfig, String> {
    fs::create_dir_all(dir).map_err(|e| format!("Vault dir error: {}", e))?;
    let canon = fs::canonicalize(dir).map_err(|e| format!("Vault dir resolve error: {}", e))?;
    Ok(VaultConfig {
        path: canon.to_string_lossy().to_string(),
        name: name.to_string(),
    })
}

/// The phone vault: always the app's Documents folder, recomputed on every
/// launch rather than read from vault-config.json. iOS moves the app's
/// container (a new UUID in the absolute path) when the app is updated, so a
/// stored absolute path would point at nothing after the first TestFlight
/// update. There is no folder picker on mobile.
#[cfg(mobile)]
fn mobile_vault(app: &AppHandle) -> Option<VaultConfig> {
    let result = app
        .path()
        .document_dir()
        .map_err(|e| format!("Documents dir error: {}", e))
        .and_then(|docs| ensure_vault_dir(&docs, MOBILE_VAULT_NAME));
    match result {
        Ok(config) => Some(config),
        Err(e) => {
            eprintln!("[vault] mobile vault unavailable: {}", e);
            None
        }
    }
}

pub struct VaultState {
    pub current: Mutex<Option<VaultConfig>>,
    config_path: PathBuf,
}

impl VaultState {
    pub fn new(app: &AppHandle) -> Self {
        let config_path = app
            .path()
            .app_config_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join("vault-config.json");

        #[cfg(mobile)]
        let current = mobile_vault(app);

        #[cfg(desktop)]
        let current = if config_path.exists() {
            fs::read_to_string(&config_path)
                .ok()
                .and_then(|s| serde_json::from_str::<VaultConfig>(&s).ok())
        } else {
            None
        };

        Self {
            current: Mutex::new(current),
            config_path,
        }
    }

    /// The open vault's folder as the disk spells it (canonical), or an error
    /// when no vault is open. Resolving it costs a few system calls, so a
    /// caller that checks many paths asks once and uses `resolve_within`.
    pub async fn vault_root(&self) -> Result<PathBuf, String> {
        let current = self.current.lock().await;
        let vault = current.as_ref().ok_or("No vault is open")?;
        fs::canonicalize(&vault.path).map_err(|e| format!("Vault root resolve error: {}", e))
    }

    /// Validate that a path is within the currently open vault.
    /// Returns the canonicalized path on success.
    pub async fn validate_path(&self, path: &str) -> Result<PathBuf, String> {
        let vault_root = self.vault_root().await?;
        resolve_within(&vault_root, path)
    }

    pub async fn set_vault(&self, config: VaultConfig) -> Result<(), String> {
        // Persist to disk
        if let Some(parent) = self.config_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Config dir error: {}", e))?;
        }
        let json =
            serde_json::to_string_pretty(&config).map_err(|e| format!("Serialize error: {}", e))?;
        fs::write(&self.config_path, json).map_err(|e| format!("Write config error: {}", e))?;

        let mut current = self.current.lock().await;
        *current = Some(config);
        Ok(())
    }
}

/// The vault that is open, once its pictures may be shown: whoever knows the
/// path can use it. This waits for the vault's drive, so it is not done at the
/// start of the app, where the window would wait with it (#280).
#[tauri::command]
pub async fn get_current_vault(
    app: AppHandle,
    state: tauri::State<'_, VaultState>,
) -> Result<Option<VaultConfig>, String> {
    // Not locked while the drive is asked: another vault can be chosen meanwhile
    let current = state.current.lock().await.clone();
    if let Some(config) = &current {
        allow_vault_assets(&app, &config.path);
    }
    Ok(current)
}

/// Allow the asset protocol to serve files from the vault directory only.
/// The static scope in tauri.conf.json is empty; access is granted at runtime
/// per-vault so images resolve while everything else on disk stays blocked.
/// Tauri looks the folder up on its drive for this, so never on the main thread.
fn allow_vault_assets(app: &AppHandle, vault_path: &str) {
    if let Err(e) = app.asset_protocol_scope().allow_directory(vault_path, true) {
        eprintln!("[vault] failed to extend asset scope: {}", e);
    }
}

#[tauri::command]
pub async fn set_current_vault(
    app: AppHandle,
    state: tauri::State<'_, VaultState>,
    path: String,
) -> Result<VaultConfig, String> {
    let p = PathBuf::from(&path);
    if !p.is_dir() {
        return Err(format!("Not a directory: {}", path));
    }

    let config = VaultConfig {
        path: path.clone(),
        name: vault_name(&p),
    };

    state.set_vault(config.clone()).await?;
    allow_vault_assets(&app, &path);
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::{
        canonicalize_or_parent, ensure_vault_dir, entry_within, resolve_within, VaultConfig, VaultState,
        MOBILE_VAULT_NAME,
    };
    use std::fs;
    use tokio::sync::Mutex;

    fn unique_temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("docmd-vault-test-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn resolves_new_file_under_missing_subdirs() {
        // <existing>/attachments/screenshot.png where attachments/ does not
        // exist yet — the exact shape of a first screenshot in a fresh vault.
        let root = unique_temp_dir("newdirs");
        let target = root.join("attachments").join("screenshot.png");
        let resolved = canonicalize_or_parent(&target.to_string_lossy()).unwrap();
        assert!(resolved.ends_with(std::path::Path::new("attachments").join("screenshot.png")));
        assert!(resolved.starts_with(fs::canonicalize(&root).unwrap()));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolves_existing_file() {
        let root = unique_temp_dir("existing");
        let file = root.join("note.md");
        fs::write(&file, "x").unwrap();
        let resolved = canonicalize_or_parent(&file.to_string_lossy()).unwrap();
        assert_eq!(resolved, fs::canonicalize(&file).unwrap());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn ensure_vault_dir_creates_missing_vault() {
        // iOS creates Documents with the container, but never assume it
        let container = unique_temp_dir("mobilevault");
        let dir = container.join("Documents");
        let config = ensure_vault_dir(&dir, MOBILE_VAULT_NAME).unwrap();
        assert!(dir.is_dir());
        // The given name, not the folder's own ("Documents")
        assert_eq!(config.name, "doc-md");
        // Canonical, so it matches the paths list_files hands back
        // (temp dirs on macOS live under the /var -> /private/var symlink)
        assert_eq!(config.path, fs::canonicalize(&dir).unwrap().to_string_lossy());
        let _ = fs::remove_dir_all(&container);
    }

    #[test]
    fn ensure_vault_dir_keeps_existing_notes() {
        // Every later launch: same folder, contents untouched
        let container = unique_temp_dir("mobilevault-again");
        let dir = container.join("Documents");
        ensure_vault_dir(&dir, MOBILE_VAULT_NAME).unwrap();
        fs::write(dir.join("note.md"), "keep me").unwrap();
        let again = ensure_vault_dir(&dir, MOBILE_VAULT_NAME).unwrap();
        assert_eq!(again.name, "doc-md");
        assert_eq!(fs::read_to_string(dir.join("note.md")).unwrap(), "keep me");
        let _ = fs::remove_dir_all(&container);
    }

    /// A vault state as the app holds it, without an app to build it from.
    fn state_with(vault: Option<&std::path::Path>) -> VaultState {
        VaultState {
            current: Mutex::new(vault.map(|dir| VaultConfig {
                path: dir.to_string_lossy().into_owned(),
                name: "test".into(),
            })),
            config_path: std::path::PathBuf::from("unused-in-tests.json"),
        }
    }

    fn wait<T>(future: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(future)
    }

    #[cfg(windows)]
    #[test]
    fn a_slash_in_a_long_form_path_leads_nowhere() {
        // In `\\?\C:\…` it is part of a name to Rust, and to Windows, but
        // `canonicalize` takes it for a separator (#231)
        let above = fs::canonicalize(unique_temp_dir("slash")).unwrap();
        let root = above.join("vault");
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(above.join("victim.md"), "not in the vault").unwrap();
        fs::write(root.join("sub").join("note.md"), "in the vault").unwrap();

        let long = root.to_string_lossy().to_string();
        assert!(long.starts_with(r"\\?\"));
        for tail in [r"\x/../../victim.md", r"\x/../../", r"\x/..", r"\sub/note.md", r"\sub/../../victim.md", "/../victim.md"] {
            let path = format!("{long}{tail}");
            assert!(entry_within(&root, &path).is_err(), "delete, rename: {path}");
            assert!(resolve_within(&root, &path).is_err(), "read, write: {path}");
        }
        // As it is written everywhere else, a slash is a separator
        let short = long.trim_start_matches(r"\\?\").to_string();
        let note = root.join("sub").join("note.md");
        assert_eq!(resolve_within(&root, &format!("{short}/sub/note.md")), Ok(note.clone()));
        assert_eq!(entry_within(&root, &format!("{short}/sub/note.md")), Ok(note));
        let _ = fs::remove_dir_all(&above);
    }

    #[test]
    #[cfg(windows)]
    fn a_colon_never_leads_into_a_hidden_stream() {
        let root = unique_temp_dir("colon");
        fs::write(root.join("Meeting"), "").unwrap();
        // It works, and that is the trap
        fs::write(root.join("Meeting: plan.md"), "hidden").unwrap();
        let canonical = fs::canonicalize(&root).unwrap();
        for dir in [&root, &canonical] {
            let refused = |name: &str| resolve_within(&canonical, &dir.join(name).to_string_lossy()).unwrap_err();
            assert!(refused("Meeting: plan.md").contains("cannot contain"), "{}", refused("Meeting: plan.md"));
            assert!(refused("New: folder\\Plan.md").contains("cannot contain"));
            let entry = dir.join("Meeting: plan.md");
            assert!(entry_within(&canonical, &entry.to_string_lossy()).unwrap_err().contains("cannot contain"));
            // The one after the drive letter is none in a name
            assert!(resolve_within(&canonical, &dir.join("Plan.md").to_string_lossy()).is_ok());
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn an_entry_is_something_in_the_vault() {
        let base = unique_temp_dir("entry");
        let root = fs::canonicalize(&base).unwrap().join("vault");
        fs::create_dir_all(&root).unwrap();
        let entry = |path: std::path::PathBuf| entry_within(&root, &path.to_string_lossy());
        assert_eq!(entry(root.join("New").join("Plan.md")), Ok(root.join("New").join("Plan.md")));
        // Neither the vault itself, nor anything beside or above it
        for outside in [root.clone(), root.join(".."), root.join("..").join("x.md"), root.join("sub").join(".."), base.join("x.md")] {
            assert!(entry(outside.clone()).is_err(), "{}", outside.display());
        }
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn another_spelling_does_not_lead_into_a_hidden_folder() {
        // #244: a note in there would be in no list, no search and no sync
        let root = fs::canonicalize(unique_temp_dir("hidden-spelling")).unwrap();
        for folder in ["target", "node_modules", "Work", "Work/target"] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        let one_spelling = root.join("TARGET").exists();
        let to = |path: &str| resolve_within(&root, &root.join(path).to_string_lossy());
        for path in ["Target/Plan.md", "Node_Modules/new/a.png", "Work/TARGET/Plan.md"] {
            let path = path.replace('/', std::path::MAIN_SEPARATOR_STR);
            if one_spelling {
                assert!(to(&path).unwrap_err().contains("hides"), "{path}");
                assert!(entry_within(&root, &root.join(&path).to_string_lossy()).is_err(), "{path}");
            } else {
                assert_eq!(to(&path), Ok(root.join(&path)));
            }
        }
        // What the vault itself is in does not matter
        let below = root.join("target").join("vault");
        fs::create_dir_all(below.join("target")).unwrap();
        let respelled = root.join("Target").join("vault");
        if one_spelling {
            assert!(resolve_within(&below, &respelled.join("target").join("a.md").to_string_lossy()).is_ok());
            assert!(resolve_within(&below, &respelled.join("Target").join("a.md").to_string_lossy()).is_err());
        }
        fs::remove_dir_all(&below).unwrap();
        // By its own name it is what somebody asked for, and a visible one is a folder like any other
        assert_eq!(to("target"), Ok(root.join("target")));
        fs::remove_dir(root.join("target")).unwrap();
        fs::create_dir(root.join("Target")).unwrap();
        assert_eq!(to("Target"), Ok(root.join("Target")));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn vault_root_needs_an_open_vault() {
        let err = wait(state_with(None).vault_root()).unwrap_err();
        assert!(err.contains("No vault is open"), "{err}");
    }

    #[test]
    fn vault_root_is_the_folder_as_the_disk_spells_it() {
        // Temp dirs on macOS live under the /var -> /private/var symlink
        let root = unique_temp_dir("vaultroot");
        let got = wait(state_with(Some(&root)).vault_root()).unwrap();
        assert_eq!(got, fs::canonicalize(&root).unwrap());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn validate_path_and_resolve_within_agree() {
        // One rule, two ways in: a single path through the state, many paths
        // through the root (`read_files`)
        let base = unique_temp_dir("oneboundary");
        let vault = base.join("vault");
        fs::create_dir_all(&vault).unwrap();
        fs::write(vault.join("in.md"), "x").unwrap();
        fs::write(base.join("out.md"), "x").unwrap();
        let state = state_with(Some(&vault));
        let root = wait(state.vault_root()).unwrap();

        let inside = vault.join("in.md").to_string_lossy().into_owned();
        let outside = base.join("out.md").to_string_lossy().into_owned();
        assert_eq!(wait(state.validate_path(&inside)), resolve_within(&root, &inside));
        assert!(resolve_within(&root, &inside).is_ok());
        assert_eq!(wait(state.validate_path(&outside)), resolve_within(&root, &outside));
        assert!(resolve_within(&root, &outside).unwrap_err().contains("outside the vault"));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn rejects_traversal_in_missing_tail() {
        // ".." inside a not-yet-existing tail bypasses canonicalization and
        // must be refused, not resolved.
        let root = unique_temp_dir("traversal");
        let sneaky = root.join("nope").join("..").join("..").join("escape.png");
        assert!(canonicalize_or_parent(&sneaky.to_string_lossy()).is_err());
        let _ = fs::remove_dir_all(&root);
    }
}
