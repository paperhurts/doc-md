//! Vault sync, the Rust half (#21, docs/MOBILE.md → Sync engine).
//!
//! The decisions of a sync pass are made in TypeScript (`src/lib/sync/`).
//! This side does the three things that must not happen in the webview:
//!
//! - **the token**: kept in the OS keychain (`credentials`), attached to
//!   requests here, never returned to JavaScript;
//! - **the network**: every call goes to `api.github.com`, inside the
//!   connected repository, and only in the shapes sync uses (`github`);
//! - **file bytes**: scanning, hashing, uploading and downloading files, and
//!   replacing a file only when it is still what the pass expects (`files`).
//!
//! Every command refuses any window but the main one: sticky notes and the
//! capture overlay render note content and have no business syncing.

pub mod credentials;
pub mod files;
pub mod github;

use crate::commands::vault::VaultState;
use base64::Engine as _;
use credentials::{Keychain, TokenStore};
use github::ApiResponse;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::Manager;

const NOT_CONNECTED: &str = "This vault is not connected to a repository.";

/// Which repository and branch a vault syncs with. Written only by
/// `sync_connect`, together with the token: the webview can read it (through
/// `sync_status`) but cannot point a stored token at another repository.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct Connection {
    /// `owner/name`
    repo: String,
    branch: String,
}

/// Managed state for sync: where its files live, the HTTP client, and the
/// keychain.
pub struct SyncHost {
    /// `<app data>/sync`: connection and state files, one pair per vault.
    /// Outside every vault, so sync never syncs its own bookkeeping.
    data_dir: PathBuf,
    agent: ureq::Agent,
    /// Opened on first use: opening can fail (no Secret Service on a Linux
    /// session), and that should surface when connecting, not at start-up.
    keychain: OnceLock<Result<Box<dyn TokenStore>, String>>,
    /// vault id → token, so the keychain is asked once per run.
    tokens: Mutex<HashMap<String, String>>,
    /// vault id → what GitHub has said about its repository during this run
    /// (`github::Session`): writes from the webview must follow from it.
    sessions: Mutex<HashMap<String, github::Session>>,
}

impl SyncHost {
    pub fn new(app: &tauri::AppHandle) -> Self {
        let data_dir = app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join("sync");
        Self {
            data_dir,
            agent: github::agent(),
            keychain: OnceLock::new(),
            tokens: Mutex::new(HashMap::new()),
            sessions: Mutex::new(HashMap::new()),
        }
    }

    #[cfg(test)]
    fn for_tests(data_dir: PathBuf, store: Box<dyn TokenStore>) -> Self {
        let keychain = OnceLock::new();
        let _ = keychain.set(Ok(store));
        Self {
            data_dir,
            agent: github::agent(),
            keychain,
            tokens: Mutex::new(HashMap::new()),
            sessions: Mutex::new(HashMap::new()),
        }
    }

    fn store(&self) -> Result<&dyn TokenStore, String> {
        self.keychain
            .get_or_init(|| Keychain::open().map(|k| Box::new(k) as Box<dyn TokenStore>))
            .as_ref()
            .map(|store| store.as_ref())
            .map_err(|e| e.clone())
    }

    fn connection_path(&self, vault_id: &str) -> PathBuf {
        self.data_dir.join(format!("{}.connection.json", vault_id))
    }

    fn state_path(&self, vault_id: &str) -> PathBuf {
        self.data_dir.join(format!("{}.state.json", vault_id))
    }

    /// The vault's connection, if it has a readable one.
    fn connection(&self, vault_id: &str) -> Option<Connection> {
        let text = fs::read_to_string(self.connection_path(vault_id)).ok()?;
        let connection: Connection = serde_json::from_str(&text).ok()?;
        // The file is ours, but it is also just a file: check it again
        github::parse_repo(&connection.repo).ok()?;
        github::is_valid_branch(&connection.branch).then_some(connection)
    }

    /// The vault's token, from memory or the keychain.
    fn token(&self, vault_id: &str) -> Result<String, String> {
        if let Some(token) = self.tokens.lock().map_err(|_| "Sync state is unavailable")?.get(vault_id) {
            return Ok(token.clone());
        }
        let token = self.store()?.get(vault_id)?.ok_or_else(|| {
            "The token for this repository is no longer in the keychain. Connect again.".to_string()
        })?;
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.insert(vault_id.to_string(), token.clone());
        }
        Ok(token)
    }

    /// Remember a checked connection: token to the keychain, repo and branch
    /// to the connection file. Any earlier sync state for this vault is
    /// dropped, so a new connection always starts as a first connect (which
    /// never deletes anything).
    fn save_connection(&self, vault_id: &str, connection: &Connection, token: &str) -> Result<(), String> {
        self.store()?.set(vault_id, token)?;
        let text = serde_json::to_string_pretty(connection).map_err(|e| format!("Serialize error: {}", e))?;
        files::write_atomic(&self.connection_path(vault_id), text.as_bytes(), None)?;
        remove_if_present(&self.state_path(vault_id))?;
        self.forget_session(vault_id);
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.insert(vault_id.to_string(), token.to_string());
        }
        Ok(())
    }

    /// Drop what this run learned about a vault's repository (it may be a different one now).
    fn forget_session(&self, vault_id: &str) {
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.remove(vault_id);
        }
    }

    /// Forget a vault's connection: token, repo and sync state. The notes
    /// themselves are not touched, here or in the repository.
    fn forget_connection(&self, vault_id: &str) -> Result<(), String> {
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.remove(vault_id);
        }
        self.forget_session(vault_id);
        // Files first: if the keychain refuses, the vault still reads as disconnected
        remove_if_present(&self.connection_path(vault_id))?;
        remove_if_present(&self.state_path(vault_id))?;
        self.store()?.delete(vault_id)
    }

    fn load_state(&self, vault_id: &str) -> Result<Option<String>, String> {
        match fs::read_to_string(self.state_path(vault_id)) {
            Ok(text) => Ok(Some(text)),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("Could not read the sync state: {}", e)),
        }
    }

    fn save_state(&self, vault_id: &str, state: &str) -> Result<(), String> {
        files::write_atomic(&self.state_path(vault_id), state.as_bytes(), None)
    }

    /// Send a request for a connected vault. `path` is relative to its repository.
    fn request(
        &self,
        vault_id: &str,
        method: &str,
        path: &str,
        body: Option<&str>,
        etag: Option<&str>,
        accept: &str,
    ) -> Result<ureq::Response, String> {
        let connection = self.connection(vault_id).ok_or(NOT_CONNECTED)?;
        let (owner, name) = github::parse_repo(&connection.repo)?;
        let token = self.token(vault_id)?;
        let url = github::repo_url(&owner, &name, path);
        github::send(&self.agent, &token, method, &url, body, etag, accept)
    }
}

fn remove_if_present(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Could not remove {}: {}", path.display(), e)),
    }
}

/// The open vault: its canonical root and the id its sync files are kept under.
struct Vault {
    root: PathBuf,
    id: String,
}

/// A stable name for a vault's sync files and keychain entry.
///
/// On a phone there is one vault and its absolute path changes with every
/// app update, so the id is a constant. On desktop each vault folder gets
/// its own id (and so its own connection), derived from its path.
fn vault_id(root: &Path) -> String {
    if cfg!(mobile) {
        "mobile".to_string()
    } else {
        files::git_blob_sha(root.to_string_lossy().as_bytes())[..16].to_string()
    }
}

async fn current_vault(state: &VaultState) -> Result<Vault, String> {
    let current = state.current.lock().await;
    let config = current.as_ref().ok_or("No vault is open")?;
    let root = fs::canonicalize(&config.path).map_err(|e| format!("Vault root resolve error: {}", e))?;
    Ok(Vault { id: vault_id(&root), root })
}

fn main_window_only(window: &tauri::Window) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Sync is only available in the main window.".to_string())
    }
}

/// Run file and network work off the async runtime's threads.
async fn blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| format!("Sync task failed: {}", e))?
}

// ------------------------------------------------------- connect / disconnect

/// What the webview may know about a vault's connection. Never the token.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    connected: bool,
    repo: Option<String>,
    branch: Option<String>,
    /// Set when a connection exists but cannot be used (token missing or unreadable).
    problem: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectInfo {
    repo: String,
    branch: String,
    /// Something the user should know, though the connection works.
    warning: Option<String>,
}

/// Read GitHub's answer about the repository as the token sees it.
fn judge_repo(repo: &str, status: u16, body: &str) -> Result<Connection, String> {
    match status {
        200 => {}
        401 => return Err("GitHub did not accept that token.".to_string()),
        403 | 404 => {
            return Err(format!(
                "GitHub cannot find {} with that token. Check the name, and that the token was given access to this repository.",
                repo
            ))
        }
        other => return Err(format!("GitHub answered {} when asked about {}.", other, repo)),
    }
    let info: Value = serde_json::from_str(body).map_err(|_| "GitHub sent an unreadable answer.".to_string())?;
    if info.get("private").and_then(Value::as_bool) != Some(true) {
        return Err(format!(
            "{} is a public repository: notes synced to it could be read by anyone. Make it private on GitHub, or use another repository.",
            repo
        ));
    }
    let branch = info.get("default_branch").and_then(Value::as_str).unwrap_or("main");
    if !github::is_valid_branch(branch) {
        return Err(format!("The repository's default branch ({}) has a name sync cannot use.", branch));
    }
    // GitHub's own spelling of the name (capitals, or a renamed repository)
    let full_name = info
        .get("full_name")
        .and_then(Value::as_str)
        .filter(|name| github::parse_repo(name).is_ok())
        .unwrap_or(repo);
    Ok(Connection { repo: full_name.to_string(), branch: branch.to_string() })
}

/// Read GitHub's answer to the write test (creating an empty blob, which
/// changes nothing anyone can see).
fn judge_write_test(repo: &str, status: u16) -> Result<(), String> {
    match status {
        // 409: an empty repository refuses blobs until it has a first commit;
        // the first sync then finds out whether the token can write
        201 | 409 => Ok(()),
        401 => Err("GitHub did not accept that token.".to_string()),
        403 | 404 => Err(format!(
            "That token can read {} but not write to it. It needs the repository permission Contents: Read and write.",
            repo
        )),
        other => Err(format!("GitHub answered {} when testing write access to {}.", other, repo)),
    }
}

fn connect(host: &SyncHost, vault_id: &str, repo: &str, token: &str) -> Result<ConnectInfo, String> {
    let (owner, name) = github::parse_repo(repo)?;
    let repo = format!("{}/{}", owner, name);
    let token = token.trim();
    if !github::is_plausible_token(token) {
        return Err("That does not look like a GitHub token. Paste the whole token, with nothing around it.".to_string());
    }

    let url = github::repo_url(&owner, &name, "");
    let response = github::send(&host.agent, token, "GET", &url, None, None, github::ACCEPT_JSON)?;
    let answer = github::into_api_response(response)?;
    let connection = judge_repo(&repo, answer.status, &answer.body)?;

    let (owner, name) = github::parse_repo(&connection.repo)?;
    let probe = json!({ "content": "", "encoding": "utf-8" }).to_string();
    let response = github::send(
        &host.agent,
        token,
        "POST",
        &github::repo_url(&owner, &name, "git/blobs"),
        Some(&probe),
        None,
        github::ACCEPT_JSON,
    )?;
    judge_write_test(&connection.repo, response.status())?;

    host.save_connection(vault_id, &connection, token)?;

    let warning = (!token.starts_with("github_pat_")).then(|| {
        format!(
            "This is not a fine-grained token, so it may reach more than this one repository. A fine-grained token limited to {} is safer.",
            connection.repo
        )
    });
    Ok(ConnectInfo { repo: connection.repo, branch: connection.branch, warning })
}

fn status(host: &SyncHost, vault_id: &str) -> SyncStatus {
    let Some(connection) = host.connection(vault_id) else {
        return SyncStatus { connected: false, repo: None, branch: None, problem: None };
    };
    let problem = host.token(vault_id).err();
    SyncStatus {
        connected: problem.is_none(),
        repo: Some(connection.repo),
        branch: Some(connection.branch),
        problem,
    }
}

/// Check a token against a repository and, if it can read and write it and
/// the repository is private, remember both for this vault. The token goes
/// to the OS keychain and is not readable from the webview afterwards.
#[tauri::command]
pub async fn sync_connect(
    window: tauri::Window,
    host: tauri::State<'_, Arc<SyncHost>>,
    vault_state: tauri::State<'_, VaultState>,
    repo: String,
    token: String,
) -> Result<ConnectInfo, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    let host = host.inner().clone();
    blocking(move || connect(&host, &vault.id, &repo, &token)).await
}

/// Forget this vault's connection and token. Notes stay where they are.
#[tauri::command]
pub async fn sync_disconnect(
    window: tauri::Window,
    host: tauri::State<'_, Arc<SyncHost>>,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<(), String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    let host = host.inner().clone();
    blocking(move || host.forget_connection(&vault.id)).await
}

#[tauri::command]
pub async fn sync_status(
    window: tauri::Window,
    host: tauri::State<'_, Arc<SyncHost>>,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<SyncStatus, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    let host = host.inner().clone();
    blocking(move || Ok(status(&host, &vault.id))).await
}

// ------------------------------------------------------------------- network

/// One GitHub REST call for the sync core. `path` is relative to the
/// connected repository and must be one of the calls sync makes
/// (`github::check_api_call`); the token is added here.
#[tauri::command]
pub async fn github_api(
    window: tauri::Window,
    host: tauri::State<'_, Arc<SyncHost>>,
    vault_state: tauri::State<'_, VaultState>,
    method: String,
    path: String,
    body: Option<Value>,
    etag: Option<String>,
) -> Result<ApiResponse, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    let host = host.inner().clone();
    blocking(move || {
        let connection = host.connection(&vault.id).ok_or(NOT_CONNECTED)?;
        let sessions_gone = |_| "Sync state is unavailable".to_string();
        // Is this a step of a sync pass, given what GitHub has answered so far?
        let etag = host
            .sessions
            .lock()
            .map_err(sessions_gone)?
            .entry(vault.id.clone())
            .or_default()
            .check(&method, &path, &connection.branch, body.as_ref(), etag.as_deref())?;

        let text = body.as_ref().map(|b| b.to_string());
        let response = host.request(
            &vault.id,
            &method,
            &path,
            text.as_deref(),
            etag.as_deref(),
            github::ACCEPT_JSON,
        )?;
        let answer = github::into_api_response(response)?;

        host.sessions
            .lock()
            .map_err(sessions_gone)?
            .entry(vault.id.clone())
            .or_default()
            .learn(&method, &path, body.as_ref(), &answer);
        Ok(answer)
    })
    .await
}

/// Outcome of sending one file to the repository as a blob.
#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum UploadResult {
    /// `sha` is the blob SHA of the bytes that were sent.
    Uploaded { sha: String },
    /// The file is no longer there.
    Missing,
    /// GitHub said no (a rate limit, a token without write access).
    Refused { response: ApiResponse },
}

/// Upload a vault file as a blob, without its bytes passing through the webview.
#[tauri::command]
pub async fn sync_upload_blob(
    window: tauri::Window,
    host: tauri::State<'_, Arc<SyncHost>>,
    vault_state: tauri::State<'_, VaultState>,
    path: String,
) -> Result<UploadResult, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    let host = host.inner().clone();
    blocking(move || {
        let file = files::inside(&vault.root, &path)?;
        let bytes = match fs::read(&file) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(UploadResult::Missing),
            Err(e) => return Err(format!("Read error: {}", e)),
        };
        let sha = files::git_blob_sha(&bytes);
        let body = json!({
            "content": base64::engine::general_purpose::STANDARD.encode(&bytes),
            "encoding": "base64",
        })
        .to_string();
        drop(bytes);

        let response = host.request(&vault.id, "POST", "git/blobs", Some(&body), None, github::ACCEPT_JSON)?;
        let answer = github::into_api_response(response)?;
        if answer.status != 201 {
            return Ok(UploadResult::Refused { response: answer });
        }
        let stored = serde_json::from_str::<Value>(&answer.body)
            .ok()
            .and_then(|v| v.get("sha").and_then(Value::as_str).map(str::to_string));
        if stored.as_deref() != Some(sha.as_str()) {
            return Err("GitHub stored different bytes than were sent.".to_string());
        }
        Ok(UploadResult::Uploaded { sha })
    })
    .await
}

/// Outcome of a guarded change to a vault file.
#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DownloadResult {
    Applied,
    /// The file is not what the pass expected (it was edited since the scan).
    Skipped,
    Refused { response: ApiResponse },
}

/// Fetch a blob from the repository and write it to a vault file, but only
/// if that file is still what the pass saw (`expect`: its blob SHA, or
/// nothing for "no file there").
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn sync_download_blob(
    window: tauri::Window,
    host: tauri::State<'_, Arc<SyncHost>>,
    vault_state: tauri::State<'_, VaultState>,
    sha: String,
    path: String,
    modified: Option<u64>,
    expect: Option<String>,
) -> Result<DownloadResult, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    let host = host.inner().clone();
    blocking(move || {
        if !github::is_sha(&sha) {
            return Err("Not a blob SHA.".to_string());
        }
        let file = files::inside(&vault.root, &path)?;
        // Before spending a download on it
        if !files::matches_expected(&file, expect.as_deref()) {
            return Ok(DownloadResult::Skipped);
        }
        let response = host.request(
            &vault.id,
            "GET",
            &format!("git/blobs/{}", sha),
            None,
            None,
            github::ACCEPT_RAW,
        )?;
        if response.status() != 200 {
            return Ok(DownloadResult::Refused { response: github::into_api_response(response)? });
        }
        let bytes = github::read_body(response, github::MAX_RESPONSE_BYTES)?;
        if files::git_blob_sha(&bytes) != sha {
            return Err("GitHub sent a different file than was asked for.".to_string());
        }
        // Again, now that the download has taken its time
        if !files::matches_expected(&file, expect.as_deref()) {
            return Ok(DownloadResult::Skipped);
        }
        files::write_atomic(&file, &bytes, modified)?;
        Ok(DownloadResult::Applied)
    })
    .await
}

// --------------------------------------------------------------- vault files

/// Every file in the vault that sync may handle (path, size, modified time).
#[tauri::command]
pub async fn sync_scan(
    window: tauri::Window,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<Vec<files::ScanEntry>, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    blocking(move || files::scan(&vault.root)).await
}

/// Git blob SHA of each file. A path that is gone (or unreadable) is left
/// out of the answer.
#[tauri::command]
pub async fn sync_hash(
    window: tauri::Window,
    vault_state: tauri::State<'_, VaultState>,
    paths: Vec<String>,
) -> Result<HashMap<String, String>, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    blocking(move || {
        let mut out = HashMap::new();
        for rel in paths {
            let Ok(file) = files::inside(&vault.root, &rel) else {
                continue;
            };
            if let Ok(bytes) = fs::read(&file) {
                out.insert(rel, files::git_blob_sha(&bytes));
            }
        }
        Ok(out)
    })
    .await
}

/// A file's text, or nothing when it is missing or not valid UTF-8.
#[tauri::command]
pub async fn sync_read_text(
    window: tauri::Window,
    vault_state: tauri::State<'_, VaultState>,
    path: String,
) -> Result<Option<String>, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    blocking(move || {
        let file = files::inside(&vault.root, &path)?;
        match fs::read(&file) {
            Ok(bytes) => Ok(String::from_utf8(bytes).ok()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("Read error: {}", e)),
        }
    })
    .await
}

/// Write text to a vault file, atomically, but only if the file is still
/// what the pass saw. Resolves to false when it was not (nothing written).
#[tauri::command]
pub async fn sync_write_text(
    window: tauri::Window,
    vault_state: tauri::State<'_, VaultState>,
    path: String,
    text: String,
    modified: Option<u64>,
    expect: Option<String>,
) -> Result<bool, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    blocking(move || {
        let file = files::inside(&vault.root, &path)?;
        if !files::matches_expected(&file, expect.as_deref()) {
            return Ok(false);
        }
        files::write_atomic(&file, text.as_bytes(), modified)?;
        Ok(true)
    })
    .await
}

/// Delete a vault file, but only if it is still the version the pass saw.
/// Resolves to false when it was not (nothing deleted).
#[tauri::command]
pub async fn sync_delete(
    window: tauri::Window,
    vault_state: tauri::State<'_, VaultState>,
    path: String,
    expect: String,
) -> Result<bool, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    blocking(move || {
        let file = files::inside(&vault.root, &path)?;
        if !files::matches_expected(&file, Some(&expect)) {
            return Ok(false);
        }
        fs::remove_file(&file).map_err(|e| format!("Delete file error: {}", e))?;
        Ok(true)
    })
    .await
}

// ---------------------------------------------------------------- sync state

/// What the sync core remembered after its last pass (JSON), if anything.
#[tauri::command]
pub async fn sync_load_state(
    window: tauri::Window,
    host: tauri::State<'_, Arc<SyncHost>>,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<Option<String>, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    let host = host.inner().clone();
    blocking(move || host.load_state(&vault.id)).await
}

#[tauri::command]
pub async fn sync_save_state(
    window: tauri::Window,
    host: tauri::State<'_, Arc<SyncHost>>,
    vault_state: tauri::State<'_, VaultState>,
    state: String,
) -> Result<(), String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    let host = host.inner().clone();
    blocking(move || host.save_state(&vault.id, &state)).await
}

#[cfg(test)]
mod tests {
    use super::credentials::MemoryStore;
    use super::*;

    fn test_host(tag: &str) -> (SyncHost, PathBuf) {
        let dir = std::env::temp_dir().join(format!("docmd-sync-host-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        (SyncHost::for_tests(dir.clone(), Box::new(MemoryStore::default())), dir)
    }

    fn connection() -> Connection {
        Connection { repo: "paperhurts/dm-notes".to_string(), branch: "main".to_string() }
    }

    const TOKEN: &str = "github_pat_TESTONLYnotarealtoken0000000000";

    #[test]
    fn a_vault_starts_disconnected() {
        let (host, dir) = test_host("fresh");
        assert_eq!(
            status(&host, "v1"),
            SyncStatus { connected: false, repo: None, branch: None, problem: None }
        );
        assert!(host.token("v1").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_saved_connection_reports_repo_and_branch_but_never_the_token() {
        let (host, dir) = test_host("connected");
        host.save_connection("v1", &connection(), TOKEN).unwrap();

        let status = status(&host, "v1");
        assert!(status.connected);
        assert_eq!(status.repo.as_deref(), Some("paperhurts/dm-notes"));
        assert_eq!(status.branch.as_deref(), Some("main"));
        // Nothing the webview can ask for carries the token
        assert!(!serde_json::to_string(&status).unwrap().contains(TOKEN));
        // ...and it is not written to the connection file either
        let on_disk = fs::read_to_string(host.connection_path("v1")).unwrap();
        assert!(!on_disk.contains(TOKEN));
        assert_eq!(host.token("v1").unwrap(), TOKEN);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn each_vault_has_its_own_connection() {
        let (host, dir) = test_host("two-vaults");
        host.save_connection("v1", &connection(), TOKEN).unwrap();
        assert!(!status(&host, "v2").connected);
        assert!(host.token("v2").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn connecting_drops_any_earlier_sync_state() {
        let (host, dir) = test_host("reconnect");
        host.save_connection("v1", &connection(), TOKEN).unwrap();
        host.save_state("v1", r#"{"base":{"a.md":"abc"}}"#).unwrap();

        host.save_connection("v1", &connection(), TOKEN).unwrap();

        // A stale base could turn "missing here" into a delete in the repo
        assert_eq!(host.load_state("v1").unwrap(), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disconnecting_forgets_the_token_the_repo_and_the_state() {
        let (host, dir) = test_host("disconnect");
        host.save_connection("v1", &connection(), TOKEN).unwrap();
        host.save_state("v1", "{}").unwrap();

        host.forget_connection("v1").unwrap();

        assert!(!status(&host, "v1").connected);
        assert!(host.token("v1").is_err());
        assert_eq!(host.store().unwrap().get("v1").unwrap(), None);
        assert_eq!(host.load_state("v1").unwrap(), None);
        // Doing it twice is fine
        host.forget_connection("v1").unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_connection_whose_token_is_gone_says_so() {
        let (host, dir) = test_host("token-gone");
        host.save_connection("v1", &connection(), TOKEN).unwrap();
        // Removed from the keychain behind the app's back, and a new run
        host.store().unwrap().delete("v1").unwrap();
        host.tokens.lock().unwrap().clear();

        let status = status(&host, "v1");
        assert!(!status.connected);
        assert_eq!(status.repo.as_deref(), Some("paperhurts/dm-notes"));
        assert!(status.problem.unwrap().contains("Connect again"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_tampered_connection_file_is_not_trusted() {
        let (host, dir) = test_host("tampered");
        host.save_connection("v1", &connection(), TOKEN).unwrap();
        for bad in [
            r#"{"repo":"paperhurts/../someone-else","branch":"main"}"#,
            r#"{"repo":"paperhurts/dm-notes","branch":"../../user"}"#,
            r#"{"repo":"https://evil.example/x","branch":"main"}"#,
            "not json",
        ] {
            fs::write(host.connection_path("v1"), bad).unwrap();
            assert!(host.connection("v1").is_none(), "{bad}");
            assert!(!status(&host, "v1").connected);
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn state_round_trips_and_is_kept_per_vault() {
        let (host, dir) = test_host("state");
        assert_eq!(host.load_state("v1").unwrap(), None);
        host.save_state("v1", r#"{"version":1}"#).unwrap();
        host.save_state("v2", r#"{"version":1,"other":true}"#).unwrap();
        assert_eq!(host.load_state("v1").unwrap().as_deref(), Some(r#"{"version":1}"#));
        assert_eq!(host.load_state("v2").unwrap().as_deref(), Some(r#"{"version":1,"other":true}"#));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn connect_refuses_bad_input_before_any_request() {
        let (host, dir) = test_host("bad-input");
        assert!(connect(&host, "v1", "not a repo", TOKEN).unwrap_err().contains("owner/name"));
        assert!(connect(&host, "v1", "paperhurts/dm-notes", "   ").unwrap_err().contains("token"));
        assert!(connect(&host, "v1", "paperhurts/dm-notes", "two words here").is_err());
        assert!(!status(&host, "v1").connected);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Talks to the real api.github.com (TLS, headers, error mapping), with
    /// a token that does not exist. Run by hand:
    /// `cargo test --no-default-features live_ -- --ignored`
    #[test]
    #[ignore = "needs the network"]
    fn live_github_refuses_a_made_up_token() {
        let (host, dir) = test_host("live");
        let made_up = "github_pat_THIS_IS_NOT_A_REAL_TOKEN_000000000000";
        let err = connect(&host, "v1", "octocat/Hello-World", made_up).unwrap_err();
        assert_eq!(err, "GitHub did not accept that token.");
        // Nothing was stored for a refused token
        assert!(!status(&host, "v1").connected);
        assert_eq!(host.store().unwrap().get("v1").unwrap(), None);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Uses the real OS keychain with a throwaway value, and removes it
    /// again. Run by hand: `cargo test --no-default-features live_ -- --ignored`
    #[test]
    #[ignore = "touches the real keychain"]
    fn live_the_os_keychain_keeps_and_forgets_a_value() {
        let keychain = Keychain::open().expect("the platform has a keychain");
        let account = format!("selftest-{}", std::process::id());
        let value = "not-a-token-just-a-self-test";

        assert_eq!(keychain.get(&account).unwrap(), None);
        keychain.set(&account, value).unwrap();
        assert_eq!(keychain.get(&account).unwrap().as_deref(), Some(value));
        // Saving again replaces, it does not duplicate
        keychain.set(&account, "second value").unwrap();
        assert_eq!(keychain.get(&account).unwrap().as_deref(), Some("second value"));
        keychain.delete(&account).unwrap();
        assert_eq!(keychain.get(&account).unwrap(), None);
        // Deleting what is not there is fine
        keychain.delete(&account).unwrap();
    }

    #[test]
    fn the_repository_must_be_reachable_and_private() {
        let private = r#"{"full_name":"paperhurts/dm-notes","private":true,"default_branch":"main"}"#;
        assert_eq!(judge_repo("paperhurts/dm-notes", 200, private).unwrap(), connection());

        let public = r#"{"full_name":"paperhurts/dm-notes","private":false,"default_branch":"main"}"#;
        assert!(judge_repo("paperhurts/dm-notes", 200, public).unwrap_err().contains("public"));
        // No "private" field at all is not proof of privacy
        assert!(judge_repo("paperhurts/dm-notes", 200, "{}").is_err());

        assert!(judge_repo("paperhurts/dm-notes", 401, "").unwrap_err().contains("token"));
        assert!(judge_repo("paperhurts/dm-notes", 404, "").unwrap_err().contains("cannot find"));
        assert!(judge_repo("paperhurts/dm-notes", 500, "").unwrap_err().contains("500"));
    }

    #[test]
    fn the_repository_answer_sets_the_name_and_branch() {
        let renamed = r#"{"full_name":"PaperHurts/DM-Notes","private":true,"default_branch":"notes"}"#;
        assert_eq!(
            judge_repo("paperhurts/dm-notes", 200, renamed).unwrap(),
            Connection { repo: "PaperHurts/DM-Notes".to_string(), branch: "notes".to_string() }
        );
        let odd_branch = r#"{"full_name":"a/b","private":true,"default_branch":"../x"}"#;
        assert!(judge_repo("a/b", 200, odd_branch).is_err());
        // A full_name that is not a plain owner/name is ignored, not trusted
        let odd_name = r#"{"full_name":"a/b/../../c","private":true,"default_branch":"main"}"#;
        assert_eq!(judge_repo("a/b", 200, odd_name).unwrap().repo, "a/b");
    }

    #[test]
    fn a_read_only_token_is_refused_at_connect() {
        assert!(judge_write_test("a/b", 201).is_ok());
        // An empty repository cannot answer the test either way
        assert!(judge_write_test("a/b", 409).is_ok());
        assert!(judge_write_test("a/b", 403).unwrap_err().contains("Contents: Read and write"));
        assert!(judge_write_test("a/b", 404).is_err());
        assert!(judge_write_test("a/b", 401).is_err());
    }

    #[test]
    fn desktop_vaults_get_ids_from_their_paths() {
        let a = vault_id(Path::new("/Users/sid/notes"));
        let b = vault_id(Path::new("/Users/sid/work-notes"));
        if cfg!(mobile) {
            assert_eq!(a, "mobile");
        } else {
            assert_ne!(a, b);
            assert_eq!(a.len(), 16);
            assert_eq!(a, vault_id(Path::new("/Users/sid/notes")));
            assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        }
    }
}
