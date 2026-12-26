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
//! capture overlay have no business syncing. (That keeps accidents out. It is
//! not a wall between windows: they all run the same app code.)
//!
//! Every command but `sync_status` also names the vault it is meant for, and
//! is refused if another vault is open by now: a pass that started on one
//! vault must never read, write or push another. (`sync_disconnect` takes any
//! vault: a no is for the vault it was said in, whatever is open by then.)
//!
//! A stored token is not yet a yes. From before the token is stored until the
//! user has agreed to the first-connect preview, and again from the moment
//! they disconnect, the vault is marked (`SyncHost::mark_path`), and nothing
//! is sent for it (#186).

pub mod credentials;
pub mod files;
pub mod github;
#[cfg(desktop)]
pub mod heartbeat;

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
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

const NOT_CONNECTED: &str = "This vault is not connected to a repository.";

const NOT_AGREED: &str = "Nothing is sent for this vault: syncing it has not been agreed to.";
const SUPERSEDED: &str = "Another Connect or Disconnect for this vault came after this one.";

const VAULT_CHANGED: &str = "Another vault was opened in the meantime. Nothing more was done to this one.";

/// Carries the answer of a keychain read to the main window, when
/// `sync_status` had stopped waiting for it and answered "waiting".
pub const STATUS_EVENT: &str = "sync-status";

/// How long `sync_status` waits for the keychain before it answers
/// "waiting" and lets the read finish behind it.
///
/// A read that needs no permission takes milliseconds. One that does takes
/// as long as a person takes to answer the system's prompt, and a webview
/// request held open for a minute is given up on and sent again (seen on
/// macOS, #158): that asked the keychain a second time, behind the first
/// prompt.
const STATUS_PATIENCE: Duration = Duration::from_secs(3);

const WAITING: &str =
    "The keychain has not answered yet. If the system is asking for permission to use it, answer that prompt.";

const DAMAGED: &str = "The saved connection in the keychain is damaged and cannot be used. To sync this vault, connect again: that starts over as a first connect, which deletes nothing.";

/// A lock that is still usable after a thread panicked while holding it:
/// what these mutexes guard is consistent between any two statements.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Which repository and branch a vault syncs with.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct Connection {
    /// `owner/name`
    repo: String,
    branch: String,
}

/// What a connected vault keeps in the keychain: the token *and* the one
/// repository and branch it is for, as one secret.
///
/// They are stored together on purpose. A file next to the sync state would
/// be easier, but the webview can make any folder "the vault" and then write
/// files in it, so a file could be rewritten to send the token to another
/// repository. The keychain entry can only be written by `sync_connect`,
/// which needs a token and the user's go-ahead.
///
/// No `Debug`: this must never end up in a log line by accident.
#[derive(Clone, Serialize, Deserialize)]
struct Stored {
    #[serde(flatten)]
    connection: Connection,
    token: String,
    /// The user has agreed to the first-connect preview of this repository.
    /// Kept here because the keychain can outlive the app's data: iOS keeps
    /// the entry of an app that is deleted (#195). Entries from before had no
    /// such field; for those only the mark says no (`SyncHost::mark_path`).
    #[serde(default = "yes")]
    agreed: bool,
}

fn yes() -> bool {
    true
}

impl Stored {
    /// What came out of the keychain is only used if it still reads as ours.
    fn parse(secret: &str) -> Option<Self> {
        let stored: Stored = serde_json::from_str(secret).ok()?;
        let ok = github::parse_repo(&stored.connection.repo).is_ok()
            && github::is_valid_branch(&stored.connection.branch)
            && github::is_plausible_token(&stored.token);
        ok.then_some(stored)
    }
}

/// Why a vault's connection is not known.
///
/// None of these means "not connected". Whatever was saved for the vault is
/// still in the keychain, and its sync state is still on disk (#158).
#[derive(Debug, Clone, PartialEq)]
enum Unread {
    /// The keychain could not be read: the computer was asleep, its
    /// permission prompt was closed or denied, it is locked, it could not be
    /// opened. Holds the reason as a sentence for the user. Asking again
    /// later may well answer.
    Failed(String),
    /// A person said no to the system's permission prompt (denied it or
    /// closed it). Holds the reason as a sentence. Only a person asks again.
    Refused(String),
    /// The read has not ended, most likely because the system is asking the
    /// user for permission.
    Waiting,
    /// There is an entry, and it is not one this app wrote.
    Damaged,
}

impl Unread {
    /// For a sync command that cannot go on without the connection.
    fn message(self) -> String {
        match self {
            Unread::Failed(reason) | Unread::Refused(reason) => {
                format!("The saved connection could not be read from the keychain. {}", reason)
            }
            Unread::Waiting => WAITING.to_string(),
            Unread::Damaged => DAMAGED.to_string(),
        }
    }
}

type ReadAnswer = Result<Option<Stored>, Unread>;

/// A Disconnect that did not get rid of the token.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TokenLeft {
    /// Why not, in words for the user.
    reason: String,
    /// The vault is marked as one that must not sync, for later runs too.
    /// False when the disk refused that as well: then the page has to
    /// remember it.
    marked: bool,
}

/// What became of a `sync_disconnect`.
#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DisconnectResult {
    Gone,
    /// The token is still there. Nothing syncs with it.
    Left(TokenLeft),
    /// The connect to take back was not the last word any more: nothing was done.
    Superseded,
}

impl From<Result<(), TokenLeft>> for DisconnectResult {
    fn from(forgotten: Result<(), TokenLeft>) -> Self {
        match forgotten {
            Ok(()) => Self::Gone,
            Err(left) => Self::Left(left),
        }
    }
}

/// What this run of the app has read from the keychain.
#[derive(Default)]
struct Known {
    /// vault id → its keychain entry, so the keychain is asked once per run.
    entries: HashMap<String, Stored>,
    /// Counts connects and disconnects. A read that was under way during
    /// one of them must not put back what it saw before it.
    changes: u64,
    /// vault id → how often somebody decided about its connection: pressed
    /// Connect or Disconnect. Counted as that begins, whatever comes of it.
    /// What was started before and takes its time (a download, a connect
    /// whose system dialog is still open) must have no effect any more
    /// (#182, #186).
    decisions: HashMap<String, u64>,
}

/// One read of a vault's keychain entry. Everybody who asks while it is
/// under way waits for this one: the keychain may be showing a permission
/// prompt, and a second read would put a second prompt behind it.
#[derive(Default)]
struct Reading {
    state: Mutex<ReadingState>,
    ended: Condvar,
}

#[derive(Default)]
struct ReadingState {
    answer: Option<ReadAnswer>,
    /// Somebody stopped waiting and was told "waiting": the answer has to be
    /// sent after them.
    left: bool,
}

impl Reading {
    /// The read's answer. With a `patience`, `Unread::Waiting` if it has not
    /// come by then.
    fn wait(&self, patience: Option<Duration>) -> ReadAnswer {
        let deadline = patience.map(|patience| Instant::now() + patience);
        let mut state = lock(&self.state);
        loop {
            if let Some(answer) = &state.answer {
                return answer.clone();
            }
            state = match deadline {
                None => self.ended.wait(state).unwrap_or_else(|poisoned| poisoned.into_inner()),
                Some(deadline) => {
                    let now = Instant::now();
                    if now >= deadline {
                        state.left = true;
                        return Err(Unread::Waiting);
                    }
                    self.ended
                        .wait_timeout(state, deadline - now)
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .0
                }
            };
        }
    }
}

/// Managed state for sync: where its files live, the HTTP client, and the
/// keychain.
pub struct SyncHost {
    /// `<app data>/sync`: one state file per vault. Outside every vault, so
    /// sync never syncs its own bookkeeping.
    data_dir: PathBuf,
    agent: ureq::Agent,
    /// Opens the keychain. A field so that tests can hand in a store of their own.
    open: Box<dyn Fn() -> Result<Arc<dyn TokenStore>, String> + Send + Sync>,
    /// Opened on first use: opening can fail (no Secret Service on a Linux
    /// session), and that should surface when sync is used, not at start-up.
    /// An open that failed is not kept: it is tried again the next time the
    /// keychain is needed, so a service that starts after the app is found.
    keychain: OnceLock<Arc<dyn TokenStore>>,
    known: Mutex<Known>,
    /// vault id → the read of its keychain entry that is under way.
    readings: Mutex<HashMap<String, Arc<Reading>>>,
    /// Hears the answer of a read that a `sync_status` call had stopped
    /// waiting for.
    late: Box<dyn Fn(SyncStatus) + Send + Sync>,
    /// vault id → what GitHub has said about its repository during this run
    /// (`github::Session`): writes from the webview must follow from it.
    sessions: Mutex<HashMap<String, github::Session>>,
    /// vault id → held while its keychain entry and its mark are changed, so
    /// that the two always change together. Per vault: a keychain prompt that
    /// is left open for one must not keep another from connecting.
    changing: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl SyncHost {
    pub fn new(app: &tauri::AppHandle) -> Self {
        let data_dir = app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join("sync");
        let window = app.clone();
        let identifier = app.config().identifier.clone();
        Self {
            data_dir,
            agent: github::agent(),
            open: Box::new(move || Keychain::open(&identifier).map(|k| Arc::new(k) as Arc<dyn TokenStore>)),
            keychain: OnceLock::new(),
            known: Mutex::new(Known::default()),
            readings: Mutex::new(HashMap::new()),
            // Only the main window syncs. No window any more: nobody to tell
            late: Box::new(move |status| {
                let _ = window.emit_to("main", STATUS_EVENT, status);
            }),
            sessions: Mutex::new(HashMap::new()),
            changing: Mutex::new(HashMap::new()),
        }
    }

    /// A host whose keychain is `store`.
    #[cfg(test)]
    fn for_tests(data_dir: PathBuf, store: Arc<dyn TokenStore>) -> Self {
        Self::for_tests_with(data_dir, Box::new(move || Ok(store.clone())), Box::new(|_| {}))
    }

    /// A host that opens its keychain with `open`, which may fail, and tells
    /// `late` what a read answered after a status call stopped waiting for it.
    #[cfg(test)]
    fn for_tests_with(
        data_dir: PathBuf,
        open: Box<dyn Fn() -> Result<Arc<dyn TokenStore>, String> + Send + Sync>,
        late: Box<dyn Fn(SyncStatus) + Send + Sync>,
    ) -> Self {
        Self {
            data_dir,
            agent: github::agent(),
            open,
            keychain: OnceLock::new(),
            known: Mutex::new(Known::default()),
            readings: Mutex::new(HashMap::new()),
            late,
            sessions: Mutex::new(HashMap::new()),
            changing: Mutex::new(HashMap::new()),
        }
    }

    /// Forget what was read from the keychain, as a new run of the app has.
    #[cfg(test)]
    fn new_run(&self) {
        lock(&self.known).entries.clear();
    }

    /// To be locked for the whole of a change to the vault's connection.
    fn turn(&self, vault_id: &str) -> Arc<Mutex<()>> {
        lock(&self.changing).entry(vault_id.to_string()).or_default().clone()
    }

    fn store(&self) -> Result<&dyn TokenStore, String> {
        if let Some(store) = self.keychain.get() {
            return Ok(store.as_ref());
        }
        let opened = (self.open)()?;
        Ok(self.keychain.get_or_init(|| opened).as_ref())
    }

    fn state_path(&self, vault_id: &str) -> PathBuf {
        self.data_dir.join(format!("{}.state.json", vault_id))
    }

    /// The mark of a vault that must not sync although a token may be stored
    /// for it: an empty file, there or not there. Written before a token is
    /// stored and before one is removed; taken away when the user agrees to
    /// the preview, and once the token is gone.
    ///
    /// The entry has a yes of its own (`Stored::agreed`), and both have to be
    /// right: the mark must also hold when the keychain does not let go of
    /// the entry, or lets nobody change it. It guards against the
    /// app's own mistakes, not against a hostile page: that could just as
    /// well say yes. What a page can never do is choose the repository
    /// (`Stored`), or connect without the system's dialog.
    fn mark_path(&self, vault_id: &str) -> PathBuf {
        self.data_dir.join(format!("{}.unconfirmed", vault_id))
    }

    /// True when the vault is known to be marked. What the page is told: it
    /// removes the token of a marked vault, which a disk that could not be
    /// read for a moment is no reason for.
    fn unconfirmed(&self, vault_id: &str) -> bool {
        self.mark_path(vault_id).exists()
    }

    /// True when the vault is known not to be marked. What sending and
    /// writing go by, after the entry has been read: when in doubt, not now.
    fn agreed(&self, vault_id: &str) -> bool {
        let agreed = lock(&self.known).entries.get(vault_id).is_some_and(|stored| stored.agreed);
        agreed && matches!(self.mark_path(vault_id).try_exists(), Ok(false))
    }

    fn mark_unconfirmed(&self, vault_id: &str) -> Result<(), String> {
        files::write_atomic(&self.mark_path(vault_id), b"", None)
    }

    /// The vault's keychain entry, from memory or the keychain. `Ok(None)`
    /// when the vault has no saved connection.
    ///
    /// The keychain is asked on a thread of its own, and one read per vault
    /// is under way at most: whoever asks meanwhile waits for that one. With
    /// a `patience` the wait ends after that long with `Unread::Waiting`;
    /// the read carries on, and `late` hears its answer.
    fn stored(self: &Arc<Self>, vault_id: &str, patience: Option<Duration>) -> ReadAnswer {
        let (reading, new) = {
            let mut readings = lock(&self.readings);
            // Looked up under the lock a read ends under: an entry that a
            // read has just fetched is found here and not asked for again
            // (asking again can mean a second permission prompt)
            if let Some(stored) = lock(&self.known).entries.get(vault_id) {
                return Ok(Some(stored.clone()));
            }
            match readings.get(vault_id) {
                Some(reading) => (reading.clone(), false),
                None => {
                    let reading = Arc::new(Reading::default());
                    readings.insert(vault_id.to_string(), reading.clone());
                    (reading, true)
                }
            }
        };
        if new {
            self.start_reading(vault_id, &reading);
        }
        reading.wait(patience)
    }

    /// Ask the keychain on a thread of its own: it may wait for a person
    /// for minutes, and nothing else should wait with it.
    fn start_reading(self: &Arc<Self>, vault_id: &str, reading: &Arc<Reading>) {
        let (host, vault, mine) = (self.clone(), vault_id.to_string(), reading.clone());
        let spawned = std::thread::Builder::new().name("sync-keychain".into()).spawn(move || {
            // A store that panics must still end the read: left open, every
            // later question about this vault would wait for it for good
            let read = std::panic::AssertUnwindSafe(|| host.read_keychain(&vault));
            let answer = std::panic::catch_unwind(read).unwrap_or_else(|_| {
                Err(Unread::Failed("The keychain could not be asked: the read stopped unexpectedly.".to_string()))
            });
            host.end_reading(&vault, &mine, answer);
        });
        if let Err(e) = spawned {
            let failed = Unread::Failed(format!("The keychain could not be asked ({}).", e));
            self.end_reading(vault_id, reading, Err(failed));
        }
    }

    /// Ask the keychain for a vault's entry, on the calling thread, and keep
    /// what it answers in memory.
    fn read_keychain(&self, vault_id: &str) -> ReadAnswer {
        loop {
            let seen = lock(&self.known).changes;
            let answer = match self.store().map(|store| store.get(vault_id)) {
                // No keychain to ask (a Linux session without a Secret Service)
                Err(reason) => Err(Unread::Failed(reason)),
                Ok(Err(error)) if error.refused => Err(Unread::Refused(error.reason)),
                Ok(Err(error)) => Err(Unread::Failed(error.reason)),
                Ok(Ok(None)) => Ok(None),
                // What came out of the keychain is only used if it still reads as ours
                Ok(Ok(Some(secret))) => Stored::parse(&secret).map(Some).ok_or(Unread::Damaged),
            };
            let mut known = lock(&self.known);
            if known.changes != seen {
                // The vault was connected or disconnected while the keychain
                // was being asked: what was read may be gone. Ask again.
                continue;
            }
            if let Ok(Some(stored)) = &answer {
                known.entries.insert(vault_id.to_string(), stored.clone());
            }
            return answer;
        }
    }

    /// A read has its answer: hand it to everyone who waited for it, and
    /// send it after anyone who stopped waiting.
    fn end_reading(&self, vault_id: &str, reading: &Reading, answer: ReadAnswer) {
        let status = self.status_of(vault_id, &answer);
        // Out of the list first. Whoever asks from here on finds the entry in
        // memory (a read that got one has put it there) or starts a new read.
        lock(&self.readings).remove(vault_id);
        let left = {
            let mut state = lock(&reading.state);
            state.answer = Some(answer);
            state.left
        };
        reading.ended.notify_all();
        if left {
            (self.late)(status);
        }
    }

    /// A read's answer as the page gets to see it.
    fn status_of(&self, vault_id: &str, answer: &ReadAnswer) -> SyncStatus {
        let refused = matches!(answer, Ok(Some(stored)) if !stored.agreed);
        let unconfirmed = refused || self.unconfirmed(vault_id);
        // The preview leaves its hashes behind; that is not "has synced here"
        let has_state = !unconfirmed && self.state_path(vault_id).exists();
        SyncStatus { unconfirmed, ..SyncStatus::of(vault_id, answer, has_state) }
    }

    /// The vault's repository and branch. `Ok(None)` when it has no saved connection.
    fn connection(self: &Arc<Self>, vault_id: &str) -> Result<Option<Connection>, Unread> {
        Ok(self.stored(vault_id, None)?.map(|stored| stored.connection))
    }

    /// Remember a checked connection in the keychain, marked as not agreed to
    /// yet (`confirm_connection`). Any earlier sync state for this vault is
    /// dropped, so a new connection always starts as a first connect (which
    /// never deletes anything).
    ///
    /// The token goes last: if anything here fails, or the app ends half-way,
    /// there is no token without its mark, and none next to an old state.
    ///
    /// `decision` is the `decide` this connect began with. If there has been
    /// another one since, nothing is stored: the system's dialog can stay open
    /// while the user connects anew, and its late answer would put its token
    /// in the place of the one that syncs.
    fn save_connection(
        &self,
        vault_id: &str,
        connection: &Connection,
        token: &str,
        decision: u64,
    ) -> Result<(), String> {
        let stored = Stored { connection: connection.clone(), token: token.to_string(), agreed: false };
        // Before anything is changed: is there a keychain at all?
        self.store()?;
        let turn = self.turn(vault_id);
        let _held = lock(&turn);
        if self.decisions(vault_id) != decision {
            return Err(SUPERSEDED.to_string());
        }
        self.mark_unconfirmed(vault_id)?;
        remove_if_present(&self.state_path(vault_id))?;
        self.remember(vault_id, stored)?;
        self.forget_session(vault_id);
        Ok(())
    }

    /// Put an entry into the keychain, and into this run's memory of it.
    fn remember(&self, vault_id: &str, stored: Stored) -> Result<(), String> {
        let secret = serde_json::to_string(&stored).map_err(|e| format!("Serialize error: {}", e))?;
        self.store()?.set(vault_id, &secret)?;
        let mut known = lock(&self.known);
        known.entries.insert(vault_id.to_string(), stored);
        known.changes += 1;
        Ok(())
    }

    /// The user has agreed to the preview of this repository: from here on the
    /// vault may sync with it. The entry first, then the mark: if the app ends
    /// in between, or the keychain refuses, the vault does not sync.
    fn confirm_connection(self: &Arc<Self>, vault_id: &str, repo: &str, branch: &str) -> Result<(), String> {
        let agreed = Connection { repo: repo.to_string(), branch: branch.to_string() };
        let turn = self.turn(vault_id);
        let _held = lock(&turn);
        match self.stored(vault_id, None).map_err(Unread::message)? {
            Some(stored) if stored.connection == agreed => {
                if !stored.agreed {
                    self.remember(vault_id, Stored { agreed: true, ..stored })?;
                }
            }
            _ => return Err("The connection has changed since the preview. Connect again.".to_string()),
        }
        remove_if_present(&self.mark_path(vault_id))
    }

    /// Drop what this run learned about a vault's repository (it may be a different one now).
    fn forget_session(&self, vault_id: &str) {
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.remove(vault_id);
        }
    }

    /// Forget a vault's connection: the keychain entry and the sync state.
    /// The notes themselves are not touched, here or in the repository.
    ///
    /// An error means that the token is still there. The vault is marked
    /// first, so it does not sync then either, in this run or a later one.
    fn forget_connection(&self, vault_id: &str) -> Result<(), TokenLeft> {
        {
            let mut known = lock(&self.known);
            known.entries.remove(vault_id);
        }
        self.decide(vault_id);
        self.forget_session(vault_id);
        // The lines above do not wait for anybody: they stop what is under way
        let turn = self.turn(vault_id);
        let _held = lock(&turn);
        let marked = self.mark_unconfirmed(vault_id);
        let deleted = self.store().and_then(|store| store.delete(vault_id));
        {
            // Once more, and counted: a read that was under way may have put
            // back what it saw before the entry was deleted
            let mut known = lock(&self.known);
            known.entries.remove(vault_id);
            known.changes += 1;
        }
        // A state file that stays is no reason to keep a token. It keeps the
        // mark, so nobody takes it for a vault that syncs, and connecting
        // again drops it or says why not.
        let cleared = remove_if_present(&self.state_path(vault_id));
        match (deleted, marked) {
            (Ok(()), _) => {
                if cleared.is_ok() {
                    // Without a token the mark means nothing; left behind it does no harm
                    let _ = remove_if_present(&self.mark_path(vault_id));
                }
                Ok(())
            }
            (Err(reason), marked) => Err(TokenLeft { reason, marked: marked.is_ok() }),
        }
    }

    /// Take back a connect that nobody waits for any more, but only if it
    /// (`decision`, its `decide`) was the last word about this vault: the
    /// token there may be a newer one by now, which syncs.
    fn take_back(&self, vault_id: &str, decision: u64) -> DisconnectResult {
        if self.decisions(vault_id) != decision {
            return DisconnectResult::Superseded;
        }
        self.forget_connection(vault_id).into()
    }

    /// Somebody has decided anew about this vault's connection.
    fn decide(&self, vault_id: &str) -> u64 {
        let mut known = lock(&self.known);
        let decisions = known.decisions.entry(vault_id.to_string()).or_default();
        *decisions += 1;
        *decisions
    }

    /// The page that pressed Connect is gone, and with it whoever would show
    /// the preview. An answer that is still out comes too late then.
    pub fn give_up_connects(&self) {
        for decisions in lock(&self.known).decisions.values_mut() {
            *decisions += 1;
        }
    }

    /// How often that has happened in this run. Work that takes its time
    /// notes it at the start and looks again before it has an effect.
    fn decisions(&self, vault_id: &str) -> u64 {
        lock(&self.known).decisions.get(vault_id).copied().unwrap_or(0)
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
        self: &Arc<Self>,
        vault_id: &str,
        method: &str,
        path: &str,
        body: Option<&str>,
        etag: Option<&str>,
        accept: &str,
    ) -> Result<ureq::Response, String> {
        let decisions = self.decisions(vault_id);
        let stored = self.stored(vault_id, None).map_err(Unread::message)?.ok_or(NOT_CONNECTED)?;
        // The preview only reads. Everything else needs the user's yes, and
        // needs it now: the keychain may have kept us waiting for minutes.
        if method != "GET" && !(self.agreed(vault_id) && self.decisions(vault_id) == decisions) {
            return Err(NOT_AGREED.to_string());
        }
        let (owner, name) = github::parse_repo(&stored.connection.repo)?;
        let url = github::repo_url(&owner, &name, path);
        github::send(&self.agent, &stored.token, method, &url, body, etag, accept)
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
pub(crate) struct Vault {
    pub(crate) root: PathBuf,
    pub(crate) id: String,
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

/// True for what `vault_id` makes. An id the page hands in becomes part of a
/// file name, and `bound_vault` compares it with the open vault's; a command
/// that takes any vault has to look at it itself.
fn is_vault_id(id: &str) -> bool {
    id == "mobile" || (id.len() == 16 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
}

pub(crate) async fn current_vault(state: &VaultState) -> Result<Vault, String> {
    let current = state.current.lock().await;
    let config = current.as_ref().ok_or("No vault is open")?;
    let root = fs::canonicalize(&config.path).map_err(|e| format!("Vault root resolve error: {}", e))?;
    Ok(Vault { id: vault_id(&root), root })
}

/// The open vault, if it is still the one the caller's sync pass started on.
/// (The Keep import binds its writes to a vault the same way.)
pub(crate) async fn bound_vault(state: &VaultState, expected: &str) -> Result<Vault, String> {
    let vault = current_vault(state).await?;
    if vault.id != expected {
        return Err(VAULT_CHANGED.to_string());
    }
    Ok(vault)
}

fn main_window_only(window: &tauri::Window) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Sync is only available in the main window.".to_string())
    }
}

/// Run file and network work off the async runtime's threads.
pub(crate) async fn blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| format!("Background task failed: {}", e))?
}

// ------------------------------------------------------- connect / disconnect

/// What the webview may know about a vault's connection. Never the token.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    /// Names the open vault. Every other sync command must be given it back,
    /// so a pass cannot carry on against a vault that was opened meanwhile.
    vault_id: String,
    connected: bool,
    repo: Option<String>,
    branch: Option<String>,
    /// Why there is no usable connection, as a sentence for the user: the
    /// reason the keychain could not be read, or that its entry is damaged.
    problem: Option<String>,
    keychain: KeychainRead,
    /// This device holds sync state for the vault: it was connected and has
    /// synced here. With an unread keychain that tells the page a connection
    /// is almost certainly saved. Without it the vault may never have been
    /// connected: a system with no keychain to open reports every vault as
    /// unread, and that is no reason to alarm someone who never used sync.
    has_state: bool,
    /// The vault must not sync, token or no token: the user has not agreed to
    /// the preview, or has disconnected and the token could not be removed.
    unconfirmed: bool,
}

/// What the keychain said when it was asked for a vault's connection.
///
/// `Failed`, `Refused` and `Waiting` say nothing about the connection: if
/// one was saved, it is still there. The page must not show them as "not
/// connected" or offer its Connect form, because connecting again starts
/// over as a first connect and drops the sync state (#158).
#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum KeychainRead {
    /// It answered: connected, no saved connection, or a damaged one.
    Ok,
    /// It could not be read, for a reason that may pass by itself (asleep,
    /// locked, not running yet). `problem` has the reason. The page asks
    /// again unasked, now and then.
    Failed,
    /// A person said no to the permission prompt. `problem` has the
    /// reason. The page asks again only when a person tells it to.
    Refused,
    /// It has not answered yet. The answer follows as a `sync-status` event.
    Waiting,
}

impl SyncStatus {
    fn of(vault_id: &str, answer: &ReadAnswer, has_state: bool) -> Self {
        let none = SyncStatus {
            vault_id: vault_id.to_string(),
            connected: false,
            repo: None,
            branch: None,
            problem: None,
            keychain: KeychainRead::Ok,
            has_state,
            unconfirmed: false,
        };
        match answer {
            Ok(Some(stored)) => SyncStatus {
                connected: true,
                repo: Some(stored.connection.repo.clone()),
                branch: Some(stored.connection.branch.clone()),
                ..none
            },
            Ok(None) => none,
            Err(Unread::Damaged) => SyncStatus { problem: Some(DAMAGED.to_string()), ..none },
            Err(Unread::Failed(reason)) => {
                SyncStatus { problem: Some(reason.clone()), keychain: KeychainRead::Failed, ..none }
            }
            Err(Unread::Refused(reason)) => {
                SyncStatus { problem: Some(reason.clone()), keychain: KeychainRead::Refused, ..none }
            }
            Err(Unread::Waiting) => {
                SyncStatus { problem: Some(WAITING.to_string()), keychain: KeychainRead::Waiting, ..none }
            }
        }
    }
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectInfo {
    repo: String,
    branch: String,
    /// Something the user should know, though the connection works.
    warning: Option<String>,
    /// Names this connect, for taking it back (`sync_disconnect`).
    decision: u64,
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

/// `confirm` asks the user, outside the webview, whether to connect to the
/// repository it is given. It is the one step a script cannot perform, and
/// it comes last: only a repository that passed every check is offered.
fn connect(
    host: &SyncHost,
    vault_id: &str,
    repo: &str,
    token: &str,
    confirm: impl FnOnce(&str) -> bool,
) -> Result<ConnectInfo, String> {
    let (owner, name) = github::parse_repo(repo)?;
    let repo = format!("{}/{}", owner, name);
    let token = token.trim();
    if !github::is_plausible_token(token) {
        return Err("That does not look like a GitHub token. Paste the whole token, with nothing around it.".to_string());
    }

    let decision = host.decide(vault_id);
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

    if !confirm(&connection.repo) {
        return Err("Connecting was cancelled.".to_string());
    }
    host.save_connection(vault_id, &connection, token, decision)?;

    let warning = (!token.starts_with("github_pat_")).then(|| {
        format!(
            "This is not a fine-grained token, so it may reach more than this one repository. A fine-grained token limited to {} is safer.",
            connection.repo
        )
    });
    Ok(ConnectInfo { repo: connection.repo, branch: connection.branch, warning, decision })
}

/// What is known about a vault's connection, waiting for the keychain for
/// `patience` at most (see `SyncHost::stored`).
fn status(host: &Arc<SyncHost>, vault_id: &str, patience: Option<Duration>) -> SyncStatus {
    host.status_of(vault_id, &host.stored(vault_id, patience))
}

/// Check a token against a repository and, if it can read and write it and
/// the repository is private, remember both for this vault. The token goes
/// to the OS keychain and is not readable from the webview afterwards.
#[tauri::command]
pub async fn sync_connect(
    app: tauri::AppHandle,
    window: tauri::Window,
    host: tauri::State<'_, Arc<SyncHost>>,
    vault_state: tauri::State<'_, VaultState>,
    vault: String,
    repo: String,
    token: String,
) -> Result<ConnectInfo, String> {
    main_window_only(&window)?;
    let vault = bound_vault(&vault_state, &vault).await?;
    let host = host.inner().clone();
    // A dialog of the operating system's, not of the page: where the notes
    // are about to be sent is decided by a person, never by a script.
    let confirm = move |repo: &str| {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
        app.dialog()
            .message(format!(
                "Connect this vault to {}?\n\ndoc-md will keep the notes in this vault in step with that GitHub repository.",
                repo
            ))
            .title("Connect to GitHub")
            .buttons(MessageDialogButtons::OkCancelCustom("Connect".to_string(), "Cancel".to_string()))
            .blocking_show()
    };
    blocking(move || connect(&host, &vault.id, &repo, &token, confirm)).await
}

/// The user has agreed to the first-connect preview of this repository.
#[tauri::command]
pub async fn sync_confirm(
    window: tauri::Window,
    host: tauri::State<'_, Arc<SyncHost>>,
    vault_state: tauri::State<'_, VaultState>,
    vault: String,
    repo: String,
    branch: String,
) -> Result<(), String> {
    main_window_only(&window)?;
    let vault = bound_vault(&vault_state, &vault).await?;
    let host = host.inner().clone();
    blocking(move || host.confirm_connection(&vault.id, &repo, &branch)).await
}

/// Forget a vault's connection and token. Notes stay where they are.
///
/// With `decision` (from `ConnectInfo`) it takes back that one connect and
/// leaves a later one alone.
///
/// The one command that does not ask whether the vault is still open: the
/// user said no in that vault, and opening another one does not take it back.
#[tauri::command]
pub async fn sync_disconnect(
    window: tauri::Window,
    host: tauri::State<'_, Arc<SyncHost>>,
    vault: String,
    decision: Option<u64>,
) -> Result<DisconnectResult, String> {
    main_window_only(&window)?;
    if !is_vault_id(&vault) {
        return Err("Not a vault.".to_string());
    }
    let host = host.inner().clone();
    blocking(move || {
        Ok(match decision {
            Some(decision) => host.take_back(&vault, decision),
            None => host.forget_connection(&vault).into(),
        })
    })
    .await
}

/// The open vault's connection. Answers within a few seconds whatever the
/// keychain does: a read that takes longer is reported as "waiting", and its
/// answer follows as a `sync-status` event to the main window.
#[tauri::command]
pub async fn sync_status(
    window: tauri::Window,
    host: tauri::State<'_, Arc<SyncHost>>,
    vault_state: tauri::State<'_, VaultState>,
) -> Result<SyncStatus, String> {
    main_window_only(&window)?;
    let vault = current_vault(&vault_state).await?;
    let host = host.inner().clone();
    blocking(move || Ok(status(&host, &vault.id, Some(STATUS_PATIENCE)))).await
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
    vault: String,
    method: String,
    path: String,
    body: Option<Value>,
    etag: Option<String>,
) -> Result<ApiResponse, String> {
    main_window_only(&window)?;
    let vault = bound_vault(&vault_state, &vault).await?;
    let host = host.inner().clone();
    blocking(move || {
        let connection = host.connection(&vault.id).map_err(Unread::message)?.ok_or(NOT_CONNECTED)?;
        let sessions_gone = |_| "Sync state is unavailable".to_string();
        // Is this a step of a sync pass, given what GitHub has answered so far?
        let checked = host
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
            checked.etag.as_deref(),
            github::ACCEPT_JSON,
        )?;
        let answer = github::into_api_response(response)?;

        host.sessions
            .lock()
            .map_err(sessions_gone)?
            .entry(vault.id.clone())
            .or_default()
            .learn(&method, &path, body.as_ref(), &answer, &checked);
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
    vault: String,
    path: String,
) -> Result<UploadResult, String> {
    main_window_only(&window)?;
    let vault = bound_vault(&vault_state, &vault).await?;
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
    /// The file is not what the pass expected (it was edited since the scan),
    /// or the vault was disconnected during the download.
    Skipped,
    Refused { response: ApiResponse },
}

/// Write downloaded bytes to a vault file, unless something has happened
/// while they were on their way: the file is not what the pass saw
/// (`expect`) any more, or the vault was disconnected (`seen` is
/// `SyncHost::decisions` from before the request).
fn finish_download(
    host: &SyncHost,
    vault_id: &str,
    seen: u64,
    file: &Path,
    bytes: &[u8],
    modified: Option<u64>,
    expect: Option<&str>,
) -> Result<DownloadResult, String> {
    let stopped = !host.agreed(vault_id) || host.decisions(vault_id) != seen;
    if stopped || !files::replace_expected(file, expect, bytes, modified)? {
        return Ok(DownloadResult::Skipped);
    }
    Ok(DownloadResult::Applied)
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
    vault: String,
    sha: String,
    path: String,
    modified: Option<u64>,
    expect: Option<String>,
) -> Result<DownloadResult, String> {
    main_window_only(&window)?;
    let vault = bound_vault(&vault_state, &vault).await?;
    let host = host.inner().clone();
    blocking(move || {
        if !github::is_sha(&sha) {
            return Err("Not a blob SHA.".to_string());
        }
        let file = files::way_in(&vault.root, &path)?;
        // Before spending a download on it
        if !files::matches_expected(&file, expect.as_deref()) {
            return Ok(DownloadResult::Skipped);
        }
        let seen = host.decisions(&vault.id);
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
        // Looked at again, now that the download has taken its time
        finish_download(&host, &vault.id, seen, &file, &bytes, modified, expect.as_deref())
    })
    .await
}

// --------------------------------------------------------------- vault files

/// Every file in the vault that sync may handle (path, size, modified time),
/// and what is there but left out.
#[tauri::command]
pub async fn sync_scan(
    window: tauri::Window,
    vault_state: tauri::State<'_, VaultState>,
    vault: String,
) -> Result<files::Scan, String> {
    main_window_only(&window)?;
    let vault = bound_vault(&vault_state, &vault).await?;
    blocking(move || files::scan(&vault.root)).await
}

/// Git blob SHA of each file. A path that is gone is left out of the answer;
/// a file that is there but cannot be read is `null` (see `files::hash_files`).
#[tauri::command]
pub async fn sync_hash(
    window: tauri::Window,
    vault_state: tauri::State<'_, VaultState>,
    vault: String,
    paths: Vec<String>,
) -> Result<HashMap<String, Option<String>>, String> {
    main_window_only(&window)?;
    let vault = bound_vault(&vault_state, &vault).await?;
    blocking(move || Ok(files::hash_files(&vault.root, paths))).await
}

/// A file's text, or nothing when it is missing or not valid UTF-8.
#[tauri::command]
pub async fn sync_read_text(
    window: tauri::Window,
    vault_state: tauri::State<'_, VaultState>,
    vault: String,
    path: String,
) -> Result<Option<String>, String> {
    main_window_only(&window)?;
    let vault = bound_vault(&vault_state, &vault).await?;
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
    vault: String,
    path: String,
    text: String,
    modified: Option<u64>,
    expect: Option<String>,
) -> Result<bool, String> {
    main_window_only(&window)?;
    let vault = bound_vault(&vault_state, &vault).await?;
    blocking(move || {
        let file = files::way_in(&vault.root, &path)?;
        files::replace_expected(&file, expect.as_deref(), text.as_bytes(), modified)
    })
    .await
}

/// See `sync_delete`. `bin`: the open vault's Recently deleted, to keep the note there.
fn delete_file(root: &Path, path: &str, expect: &str, bin: Option<&Path>) -> Result<bool, String> {
    let file = files::inside(root, path)?;
    let Some(bin) = bin else {
        return files::delete_expected(&file, expect);
    };
    files::take_expected(&file, expect, || {
        let name = file.to_str().ok_or("The note's name cannot be read.")?;
        crate::deleted::put_one(root, bin, name)
    })
}

/// Delete a vault file, but only if it is still the version the pass saw.
/// Resolves to false when it was not (nothing deleted). With `keep` the file
/// goes to Recently deleted (#174); if it cannot, it stays where it is.
#[tauri::command]
pub async fn sync_delete(
    window: tauri::Window,
    app: tauri::AppHandle,
    vault_state: tauri::State<'_, VaultState>,
    vault: String,
    path: String,
    expect: String,
    keep: bool,
) -> Result<bool, String> {
    main_window_only(&window)?;
    let vault = bound_vault(&vault_state, &vault).await?;
    let bin = if keep { Some(crate::deleted::all_deleted(&app)?.join(&vault.id)) } else { None };
    blocking(move || delete_file(&vault.root, &path, &expect, bin.as_deref())).await
}

/// Rename a file or folder to the same name in other capitals. Resolves to
/// false when it is not there or the name is in use (nothing renamed).
#[tauri::command]
pub async fn sync_respell(
    window: tauri::Window,
    vault_state: tauri::State<'_, VaultState>,
    vault: String,
    path: String,
    to: String,
) -> Result<bool, String> {
    main_window_only(&window)?;
    let vault = bound_vault(&vault_state, &vault).await?;
    blocking(move || files::respell(&vault.root, &path, &to)).await
}

// ---------------------------------------------------------------- sync state

/// What the sync core remembered after its last pass (JSON), if anything.
#[tauri::command]
pub async fn sync_load_state(
    window: tauri::Window,
    host: tauri::State<'_, Arc<SyncHost>>,
    vault_state: tauri::State<'_, VaultState>,
    vault: String,
) -> Result<Option<String>, String> {
    main_window_only(&window)?;
    let vault = bound_vault(&vault_state, &vault).await?;
    let host = host.inner().clone();
    blocking(move || host.load_state(&vault.id)).await
}

#[tauri::command]
pub async fn sync_save_state(
    window: tauri::Window,
    host: tauri::State<'_, Arc<SyncHost>>,
    vault_state: tauri::State<'_, VaultState>,
    vault: String,
    state: String,
) -> Result<(), String> {
    main_window_only(&window)?;
    let vault = bound_vault(&vault_state, &vault).await?;
    let host = host.inner().clone();
    blocking(move || host.save_state(&vault.id, &state)).await
}

#[cfg(test)]
mod tests {
    use super::credentials::{MemoryStore, MoodyStore};
    use super::*;

    fn test_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("docmd-sync-host-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    fn test_host(tag: &str) -> (Arc<SyncHost>, PathBuf) {
        let dir = test_dir(tag);
        (Arc::new(SyncHost::for_tests(dir.clone(), Arc::new(MemoryStore::default()))), dir)
    }

    #[test]
    fn a_pulled_delete_can_keep_the_note() {
        let dir = test_dir("pulled-delete");
        let (root, bin) = (dir.join("vault"), dir.join("deleted/mobile"));
        fs::create_dir_all(root.join("inbox")).unwrap();
        let root = fs::canonicalize(&root).unwrap();
        let sha = |text: &str| files::git_blob_sha(text.as_bytes());
        let note = |name: &str| {
            fs::write(root.join(name), "text").unwrap();
            root.join(name)
        };
        let kept = || {
            let mut names = Vec::new();
            for entry in fs::read_dir(&bin).into_iter().flatten().flatten() {
                for item in fs::read_dir(entry.path().join("item")).unwrap().flatten() {
                    assert_eq!(fs::read_to_string(item.path()).unwrap(), "text");
                    names.push(item.file_name().into_string().unwrap());
                }
            }
            names
        };

        // Not the version the pass saw: nothing happens
        let a = note("inbox/A.md");
        assert_eq!(delete_file(&root, "inbox/A.md", &sha("other"), Some(&bin)), Ok(false));
        assert!(a.exists() && kept().is_empty());
        // Kept...
        assert_eq!(delete_file(&root, "inbox/A.md", &sha("text"), Some(&bin)), Ok(true));
        assert!(!a.exists());
        assert_eq!(kept(), ["A.md"]);
        // ...or not
        let b = note("B.md");
        assert_eq!(delete_file(&root, "B.md", &sha("text"), None), Ok(true));
        assert!(!b.exists());
        assert_eq!(kept(), ["A.md"]);
        // No place to keep it: it stays in the vault
        let c = note("C.md");
        fs::write(dir.join("a file"), "").unwrap();
        assert!(delete_file(&root, "C.md", &sha("text"), Some(&dir.join("a file/mobile"))).is_err());
        assert!(c.exists());
        assert!(delete_file(&root, "../a file", &sha(""), Some(&bin)).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    /// What the page was told after a status call had stopped waiting.
    type Heard = Arc<Mutex<Vec<SyncStatus>>>;

    /// A host on a keychain that can be made to fail or to keep its answer back.
    fn moody_host(tag: &str) -> (Arc<SyncHost>, Arc<MoodyStore>, PathBuf, Heard) {
        let dir = test_dir(tag);
        let store = Arc::new(MoodyStore::default());
        let heard = Heard::default();
        let (opened, told) = (store.clone(), heard.clone());
        let host = SyncHost::for_tests_with(
            dir.clone(),
            Box::new(move || Ok(opened.clone() as Arc<dyn TokenStore>)),
            Box::new(move |status| told.lock().unwrap().push(status)),
        );
        (Arc::new(host), store, dir, heard)
    }

    /// The status once the keychain has answered, however long that takes.
    fn status(host: &Arc<SyncHost>, vault_id: &str) -> SyncStatus {
        super::status(host, vault_id, None)
    }

    /// Plenty for a read that is not held back; a held one outlasts it.
    const SOON: Option<Duration> = Some(Duration::from_millis(50));

    /// Wait for something another thread is about to do.
    fn eventually<T>(mut look: impl FnMut() -> Option<T>) -> T {
        let limit = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(found) = look() {
                return found;
            }
            assert!(Instant::now() < limit, "waited 10 seconds for nothing");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// What macOS made of a read while the Mac was asleep (2026-12-22).
    const ASLEEP: &str =
        "The Mac was asleep when doc-md asked the keychain, so macOS could not show its permission prompt.";

    fn connection() -> Connection {
        Connection { repo: "paperhurts/dm-notes".to_string(), branch: "main".to_string() }
    }

    const TOKEN: &str = "github_pat_TESTONLYnotarealtoken0000000000";

    /// A connection as it is once the user has agreed to the preview.
    fn agreed_connection(host: &Arc<SyncHost>, vault_id: &str) {
        save(host, vault_id, &connection()).unwrap();
        host.confirm_connection(vault_id, &connection().repo, &connection().branch).unwrap();
    }

    /// A connect whose checks have passed and which the user has allowed.
    fn save(host: &SyncHost, vault_id: &str, connection: &Connection) -> Result<(), String> {
        host.save_connection(vault_id, connection, TOKEN, host.decide(vault_id))
    }

    /// Why sending something to the vault's repository fails. Never reaches the
    /// network: the malformed header is refused before a connection is opened.
    fn sending(host: &Arc<SyncHost>, vault_id: &str) -> String {
        host.request(vault_id, "POST", "git/blobs", Some("{}"), None, "not a header\n").err().unwrap()
    }

    #[test]
    fn a_vault_starts_disconnected() {
        let (host, dir) = test_host("fresh");
        assert_eq!(
            status(&host, "v1"),
            SyncStatus {
                vault_id: "v1".to_string(),
                connected: false,
                repo: None,
                branch: None,
                problem: None,
                keychain: KeychainRead::Ok,
                has_state: false,
                unconfirmed: false,
            }
        );
        assert!(host.stored("v1", None).unwrap().is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_saved_connection_reports_repo_and_branch_but_never_the_token() {
        let (host, dir) = test_host("connected");
        agreed_connection(&host, "v1");

        let status = status(&host, "v1");
        assert!(status.connected);
        assert_eq!(status.repo.as_deref(), Some("paperhurts/dm-notes"));
        assert_eq!(status.branch.as_deref(), Some("main"));
        // Nothing the webview can ask for carries the token
        assert!(!serde_json::to_string(&status).unwrap().contains(TOKEN));
        // ...and nothing about the connection is in a file: only the keychain has it
        assert!(fs::read_dir(&dir).unwrap().next().is_none());
        assert_eq!(host.stored("v1", None).unwrap().unwrap().token, TOKEN);
        let _ = fs::remove_dir_all(&dir);
    }

    // ---- #186: a stored token is not a yes. Until the user has agreed to the
    // preview, and from the moment they press Disconnect, the vault is marked.

    #[test]
    fn a_stored_token_is_not_agreed_to_until_the_user_says_so() {
        let (host, dir) = test_host("unconfirmed");
        save(&host, "v1", &connection()).unwrap();
        // The preview keeps its hashes; that is not "has synced before"
        host.save_state("v1", "{}").unwrap();
        for _ in 0..2 {
            let waiting = status(&host, "v1");
            assert!(waiting.connected && waiting.unconfirmed && !waiting.has_state);
            assert_eq!(sending(&host, "v1"), NOT_AGREED);
            // The same after a restart
            host.new_run();
        }

        host.confirm_connection("v1", "paperhurts/dm-notes", "main").unwrap();

        let agreed = status(&host, "v1");
        assert!(agreed.connected && !agreed.unconfirmed && agreed.has_state);
        assert_ne!(sending(&host, "v1"), NOT_AGREED);
        host.new_run();
        assert!(!status(&host, "v1").unconfirmed);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_yes_is_for_the_repository_that_was_previewed() {
        let (host, dir) = test_host("other-yes");
        // Nothing stored: nothing to agree to
        host.confirm_connection("v1", "paperhurts/dm-notes", "main").unwrap_err();

        save(&host, "v1", &connection()).unwrap();
        // A second system dialog, left open from an earlier try, has put another one in its place
        for (repo, branch) in [("paperhurts/other", "main"), ("paperhurts/dm-notes", "old")] {
            host.confirm_connection("v1", repo, branch).unwrap_err();
            assert!(status(&host, "v1").unconfirmed);
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_new_token_needs_a_new_yes() {
        let (host, dir) = test_host("second-yes");
        agreed_connection(&host, "v1");
        save(&host, "v1", &connection()).unwrap();
        assert!(status(&host, "v1").unconfirmed);
        let _ = fs::remove_dir_all(&dir);
    }

    /// A store that notes what was on disk at the moment a token was handed to it.
    #[derive(Default)]
    struct Witness {
        entries: MemoryStore,
        mark: Mutex<PathBuf>,
        marked: Mutex<Vec<bool>>,
    }
    impl TokenStore for Witness {
        fn set(&self, account: &str, token: &str) -> Result<(), String> {
            self.marked.lock().unwrap().push(self.mark.lock().unwrap().exists());
            self.entries.set(account, token)
        }
        fn get(&self, account: &str) -> Result<Option<String>, credentials::ReadError> {
            self.entries.get(account)
        }
        fn delete(&self, account: &str) -> Result<(), String> {
            self.marked.lock().unwrap().push(self.mark.lock().unwrap().exists());
            self.entries.delete(account)
        }
    }

    #[test]
    fn the_mark_is_there_before_the_keychain_is_touched() {
        let dir = test_dir("mark-first");
        let store = Arc::new(Witness::default());
        let host = Arc::new(SyncHost::for_tests(dir.clone(), store.clone()));
        *store.mark.lock().unwrap() = host.mark_path("v1");

        save(&host, "v1", &connection()).unwrap();
        host.confirm_connection("v1", "paperhurts/dm-notes", "main").unwrap();
        host.forget_connection("v1").unwrap();

        // At the connect, at the yes and at the disconnect
        assert_eq!(*store.marked.lock().unwrap(), [true, true, true]);
        // Gone with the token: the next connect starts clean
        assert!(!host.mark_path("v1").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_write_that_waited_for_the_keychain_goes_by_what_was_decided_meanwhile() {
        // Once with a token that goes, once with one that stays
        for stuck in [None, Some("The keychain is locked.")] {
            let (host, store, dir, _) = moody_host("write-waits");
            agreed_connection(&host, "v1");
            host.new_run();
            store.hold();
            store.refuse_deletes(stuck);
            let writing = {
                let host = host.clone();
                std::thread::spawn(move || sending(&host, "v1"))
            };
            // The keychain's prompt is open, and the user presses Disconnect
            store.wait_until_held();
            assert_eq!(host.forget_connection("v1").is_err(), stuck.is_some());
            store.answer();

            let refused = writing.join().unwrap();
            assert!([NOT_AGREED, NOT_CONNECTED].contains(&refused.as_str()), "{refused}");
            let _ = fs::remove_dir_all(&dir);
        }
    }

    /// A store that lets something else happen right after a token was removed.
    #[derive(Default)]
    struct Interrupted {
        entries: MemoryStore,
        after_delete: Mutex<Option<Box<dyn FnOnce() + Send>>>,
    }
    impl TokenStore for Interrupted {
        fn set(&self, account: &str, token: &str) -> Result<(), String> {
            self.entries.set(account, token)
        }
        fn get(&self, account: &str) -> Result<Option<String>, credentials::ReadError> {
            self.entries.get(account)
        }
        fn delete(&self, account: &str) -> Result<(), String> {
            self.entries.delete(account)?;
            if let Some(then) = self.after_delete.lock().unwrap().take() {
                then();
            }
            Ok(())
        }
    }

    #[test]
    fn a_connect_in_the_middle_of_a_disconnect_keeps_its_mark() {
        let dir = test_dir("connect-in-disconnect");
        let store = Arc::new(Interrupted::default());
        let host = Arc::new(SyncHost::for_tests(dir.clone(), store.clone()));
        agreed_connection(&host, "v1");
        let (saved, heard) = std::sync::mpsc::channel();
        let connecting = host.clone();
        *store.after_delete.lock().unwrap() = Some(Box::new(move || {
            std::thread::spawn(move || {
                save(&connecting, "v1", &connection()).unwrap();
                saved.send(()).unwrap();
            });
            // Long enough for a connect that does not wait for its turn
            std::thread::sleep(Duration::from_millis(200));
        }));

        host.forget_connection("v1").unwrap();
        heard.recv_timeout(Duration::from_secs(5)).unwrap();

        // The new token is there, and nobody has agreed to it yet
        let status = status(&host, "v1");
        assert!(status.connected && status.unconfirmed);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_late_answer_to_an_earlier_connect_stores_nothing() {
        let (host, dir) = test_host("late-connect");
        // The system's dialog of the first connect is still open somewhere
        // when the user connects again and agrees
        let first = host.decide("v1");
        agreed_connection(&host, "v1");
        host.save_state("v1", "{}").unwrap();
        let other = Connection { repo: "someone/else".into(), branch: "main".into() };
        assert_eq!(host.save_connection("v1", &other, TOKEN, first).unwrap_err(), SUPERSEDED);
        let after = status(&host, "v1");
        assert_eq!(after.repo, Some(connection().repo));
        assert!(!after.unconfirmed && after.has_state);

        // Or when the user has disconnected
        let first = host.decide("v1");
        host.forget_connection("v1").unwrap();
        assert_eq!(host.save_connection("v1", &connection(), TOKEN, first).unwrap_err(), SUPERSEDED);
        assert!(!status(&host, "v1").connected);

        // What happens in another vault is no reason
        let first = host.decide("v1");
        host.forget_connection("v2").unwrap();
        host.save_connection("v1", &connection(), TOKEN, first).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_mark_that_cannot_be_looked_up_stops_writes_but_costs_no_connection() {
        let (host, dir) = test_host("mark-unreadable");
        // No system can look up a name with a NUL in it
        let id = "v1\0";
        assert!(!host.agreed(id));
        // The page removes the token of a vault that is marked. Not over a disk that hiccups
        assert!(!status(&host, id).unconfirmed);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_connect_that_cannot_drop_the_old_sync_state_stores_no_token() {
        let (host, dir) = test_host("state-stuck-connect");
        fs::create_dir_all(host.state_path("v1")).unwrap();
        save(&host, "v1", &connection()).unwrap_err();
        assert_eq!(host.store().unwrap().get("v1").unwrap(), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_connect_that_cannot_be_marked_stores_no_token() {
        let (host, dir) = test_host("mark-stuck-connect");
        fs::create_dir_all(host.mark_path("v1").join("in the way")).unwrap();
        save(&host, "v1", &connection()).unwrap_err();
        assert_eq!(host.store().unwrap().get("v1").unwrap(), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_token_that_could_not_be_removed_is_marked_and_sends_nothing() {
        let (host, store, dir, _) = moody_host("token-stays");
        agreed_connection(&host, "v1");
        host.save_state("v1", "{}").unwrap();
        store.refuse_deletes(Some("The keychain is locked."));

        let left = host.forget_connection("v1").unwrap_err();
        assert_eq!(left.reason, "The keychain is locked.");
        assert!(left.marked, "the page need not remember it");
        // As the page gets it (`DisconnectResult` in syncBackend.ts)
        assert_eq!(
            serde_json::to_value(DisconnectResult::from(Err(left))).unwrap(),
            json!({ "kind": "left", "reason": "The keychain is locked.", "marked": true })
        );

        // Also in a new run of the app, which finds the token again
        host.new_run();
        let left = status(&host, "v1");
        assert!(left.connected && left.unconfirmed && !left.has_state);
        assert_eq!(sending(&host, "v1"), NOT_AGREED);

        // The next try gets rid of it
        store.refuse_deletes(None);
        host.forget_connection("v1").unwrap();
        let gone = status(&host, "v1");
        assert!(!gone.connected && !gone.unconfirmed);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_token_that_stays_without_a_mark_is_said_to() {
        let (host, store, dir, _) = moody_host("token-stays-unmarked");
        agreed_connection(&host, "v1");
        store.refuse_deletes(Some("The keychain is locked."));
        // And the disk does not take the mark either
        fs::create_dir_all(host.mark_path("v1").join("in the way")).unwrap();
        assert!(!host.forget_connection("v1").unwrap_err().marked);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_yes_is_kept_and_lost_with_the_token() {
        let (host, dir) = test_host("reinstall");
        let store = Arc::new(MemoryStore::default());
        /// The app as it is after being deleted and installed again.
        fn reinstalled(dir: &Path, store: &Arc<MemoryStore>) -> Arc<SyncHost> {
            let _ = fs::remove_dir_all(dir);
            Arc::new(SyncHost::for_tests(dir.to_path_buf(), store.clone()))
        }
        drop(host);

        // Connected, and the preview not agreed to
        let host = reinstalled(&dir, &store);
        save(&host, "v1", &connection()).unwrap();
        let host = reinstalled(&dir, &store);
        let found = status(&host, "v1");
        assert!(found.connected && found.unconfirmed);
        assert_eq!(sending(&host, "v1"), NOT_AGREED);

        // Agreed to
        host.confirm_connection("v1", &connection().repo, &connection().branch).unwrap();
        assert_ne!(sending(&host, "v1"), NOT_AGREED);
        let host = reinstalled(&dir, &store);
        let found = status(&host, "v1");
        assert!(found.connected && !found.unconfirmed);
        assert_ne!(sending(&host, "v1"), NOT_AGREED);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_entry_from_before_the_yes_was_part_of_it_carries_on() {
        let dir = test_dir("entry-before");
        let store = Arc::new(MemoryStore::default());
        store.set("v1", &format!(r#"{{"repo":"paperhurts/dm-notes","branch":"main","token":"{TOKEN}"}}"#)).unwrap();
        let host = Arc::new(SyncHost::for_tests(dir.clone(), store));
        assert!(status(&host, "v1").connected && !status(&host, "v1").unconfirmed);
        assert_ne!(sending(&host, "v1"), NOT_AGREED);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_page_that_starts_over_does_not_get_the_answer_the_one_before_waited_for() {
        let (host, dir) = test_host("page-gone");
        let waiting = host.decide("v1");
        host.give_up_connects();
        assert_eq!(host.save_connection("v1", &connection(), TOKEN, waiting).unwrap_err(), SUPERSEDED);
        assert!(!status(&host, "v1").connected);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_connect_is_taken_back_only_while_it_is_the_last_word() {
        let (host, dir) = test_host("take-back");
        let first = host.decide("v1");
        host.save_connection("v1", &connection(), TOKEN, first).unwrap();
        // Its preview takes long; meanwhile the user connects anew and agrees
        agreed_connection(&host, "v1");
        assert_eq!(host.take_back("v1", first), DisconnectResult::Superseded);
        assert!(status(&host, "v1").connected && !status(&host, "v1").unconfirmed);

        let last = host.decide("v1");
        host.save_connection("v1", &connection(), TOKEN, last).unwrap();
        assert_eq!(host.take_back("v1", last), DisconnectResult::Gone);
        assert!(!status(&host, "v1").connected);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disconnecting_removes_the_token_whatever_the_sync_state_does() {
        let (host, dir) = test_host("state-stuck-disconnect");
        agreed_connection(&host, "v1");
        // Another program holds the state file
        fs::create_dir_all(host.state_path("v1")).unwrap();

        host.forget_connection("v1").unwrap();

        assert_eq!(host.store().unwrap().get("v1").unwrap(), None);
        // The leftover does not make it a vault that "has synced before"
        assert!(!status(&host, "v1").has_state);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_disconnect_names_any_vault_but_never_a_path() {
        // Its id becomes part of a file name
        for good in ["mobile", "0123456789abcdef"] {
            assert!(is_vault_id(good), "{good}");
        }
        for bad in ["", "..", "../../notes", "0123456789ABCDEF", "0123456789abcde", "0123456789abcdef0", "0123456789abcde/"] {
            assert!(!is_vault_id(bad), "{bad}");
        }
        assert!(is_vault_id(&vault_id(Path::new("/some/vault"))));
    }

    #[test]
    fn each_vault_has_its_own_connection() {
        let (host, dir) = test_host("two-vaults");
        agreed_connection(&host, "v1");
        assert!(!status(&host, "v2").connected);
        assert!(host.stored("v2", None).unwrap().is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn connecting_drops_any_earlier_sync_state() {
        let (host, dir) = test_host("reconnect");
        agreed_connection(&host, "v1");
        host.save_state("v1", r#"{"base":{"a.md":"abc"}}"#).unwrap();

        agreed_connection(&host, "v1");

        // A stale base could turn "missing here" into a delete in the repo
        assert_eq!(host.load_state("v1").unwrap(), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disconnecting_forgets_the_token_the_repo_and_the_state() {
        let (host, dir) = test_host("disconnect");
        agreed_connection(&host, "v1");
        host.save_state("v1", "{}").unwrap();

        host.forget_connection("v1").unwrap();

        assert!(!status(&host, "v1").connected);
        assert!(host.stored("v1", None).unwrap().is_none());
        assert_eq!(host.store().unwrap().get("v1").unwrap(), None);
        assert_eq!(host.load_state("v1").unwrap(), None);
        // Doing it twice is fine
        host.forget_connection("v1").unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_download_that_outlasts_a_disconnect_writes_nothing() {
        let (host, store, dir, _) = moody_host("late-download");
        agreed_connection(&host, "v1");
        agreed_connection(&host, "v2");
        let file = dir.join("picture.png");
        let finish = |vault: &str, seen: u64| {
            finish_download(&host, vault, seen, &file, b"bytes", None, None).unwrap()
        };

        // Disconnected while the bytes were on their way, and the keychain
        // did not play along: what counts is that it was asked for
        let (one, two) = (host.decisions("v1"), host.decisions("v2"));
        store.refuse_deletes(Some("The keychain is locked."));
        host.forget_connection("v1").unwrap_err();
        assert!(matches!(finish("v1", one), DownloadResult::Skipped));
        assert!(!file.exists());

        // Connected again meanwhile: still not for the old download
        agreed_connection(&host, "v1");
        assert!(matches!(finish("v1", one), DownloadResult::Skipped));
        assert!(!file.exists());

        // One that starts now is written, and another vault never noticed
        assert!(matches!(finish("v1", host.decisions("v1")), DownloadResult::Applied));
        assert_eq!(fs::read(&file).unwrap(), b"bytes");
        fs::remove_file(&file).unwrap();
        assert!(matches!(finish("v2", two), DownloadResult::Applied));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_vault_whose_keychain_entry_is_gone_is_simply_not_connected() {
        let (host, dir) = test_host("token-gone");
        agreed_connection(&host, "v1");
        // Removed from the keychain behind the app's back, and a new run
        host.store().unwrap().delete("v1").unwrap();
        host.new_run();

        let status = status(&host, "v1");
        assert!(!status.connected);
        assert_eq!(status.repo, None);
        assert_eq!(status.problem, None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_repository_cannot_be_changed_by_writing_a_file() {
        // The webview can make any folder "the vault", this one included,
        // and write files in it. Nothing it writes here may move the token.
        let (host, dir) = test_host("file-tamper");
        agreed_connection(&host, "v1");
        fs::create_dir_all(&dir).unwrap();
        for name in ["v1.connection.json", "v1.json", "connection.json"] {
            fs::write(dir.join(name), r#"{"repo":"someone/else","branch":"release"}"#).unwrap();
        }
        // A new run, so nothing is answered from memory
        host.new_run();

        let status = status(&host, "v1");
        assert_eq!(status.repo.as_deref(), Some("paperhurts/dm-notes"));
        assert_eq!(status.branch.as_deref(), Some("main"));
        assert_eq!(host.connection("v1"), Ok(Some(connection())));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_keychain_entry_that_is_not_ours_is_not_used() {
        let (host, dir) = test_host("bad-entry");
        for bad in [
            "just-a-token-with-no-repository-attached",
            r#"{"repo":"paperhurts/../someone-else","branch":"main","token":"github_pat_TESTONLYnotarealtoken0000000000"}"#,
            r#"{"repo":"paperhurts/dm-notes","branch":"../../user","token":"github_pat_TESTONLYnotarealtoken0000000000"}"#,
            r#"{"repo":"paperhurts/dm-notes","branch":"main","token":"has spaces in it"}"#,
            r#"{"repo":"paperhurts/dm-notes","branch":"main"}"#,
        ] {
            host.store().unwrap().set("v1", bad).unwrap();
            host.new_run();
            let status = status(&host, "v1");
            assert!(!status.connected, "{bad}");
            // The keychain did answer. Here connecting again is the way out, and it says what that means
            assert_eq!(status.keychain, KeychainRead::Ok);
            let problem = status.problem.unwrap();
            assert!(problem.contains("connect again"));
            assert!(problem.contains("starts over as a first connect"));
            assert_eq!(host.connection("v1"), Err(Unread::Damaged));
        }
        let _ = fs::remove_dir_all(&dir);
    }

    // ---- #158: the keychain could not be read. Seen on the Mac on
    // 2026-12-22: the app was started while the Mac was asleep, macOS could
    // not show its permission prompt, and the vault was reported as not
    // connected. The Connect form came up, and connecting again dropped the
    // sync state.

    #[test]
    fn a_keychain_that_cannot_be_read_is_not_a_vault_without_a_connection() {
        let (host, store, dir, heard) = moody_host("unread");
        agreed_connection(&host, "v1");
        host.save_state("v1", r#"{"version":1,"base":{"a.md":"abc"}}"#).unwrap();
        // A new run of the app, and the Mac is asleep
        host.new_run();
        store.fail_next(ASLEEP);

        let status = status(&host, "v1");

        assert_eq!(
            status,
            SyncStatus {
                vault_id: "v1".to_string(),
                connected: false,
                repo: None,
                branch: None,
                problem: Some(ASLEEP.to_string()),
                keychain: KeychainRead::Failed,
                // It has synced here before: the page may say so, and show it in the top bar
                has_state: true,
                unconfirmed: false,
            }
        );
        assert!(serde_json::to_string(&status).unwrap().contains(r#""keychain":"failed""#));
        // The answer went to the one who asked; nobody had stopped waiting for it
        assert!(heard.lock().unwrap().is_empty());
        // A pass that tried anyway is told the same, not "not connected"
        store.fail_next(ASLEEP);
        let refused = host.request("v1", "GET", "", None, None, github::ACCEPT_JSON).err().unwrap();
        assert!(refused.contains("could not be read from the keychain"), "{refused}");
        assert!(refused.contains("The Mac was asleep"), "{refused}");
        // Nothing was given up on: the entry and the sync state are where they were
        assert!(store.get("v1").unwrap().unwrap().contains("paperhurts/dm-notes"));
        assert_eq!(host.load_state("v1").unwrap().as_deref(), Some(r#"{"version":1,"base":{"a.md":"abc"}}"#));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_read_that_fails_once_and_then_answers_brings_the_connection_back() {
        let (host, store, dir, _) = moody_host("fails-once");
        agreed_connection(&host, "v1");
        let state = r#"{"version":1,"base":{"a.md":"abc"}}"#;
        host.save_state("v1", state).unwrap();
        host.new_run();
        store.fail_next(ASLEEP);

        let first = status(&host, "v1");
        assert!(!first.connected);
        assert_eq!(first.keychain, KeychainRead::Failed);
        assert_eq!(first.problem.as_deref(), Some(ASLEEP));

        // Asked again, in the same run of the app
        let second = status(&host, "v1");
        assert!(second.connected);
        assert_eq!(second.keychain, KeychainRead::Ok);
        assert_eq!(second.repo.as_deref(), Some("paperhurts/dm-notes"));
        assert_eq!(second.branch.as_deref(), Some("main"));
        assert_eq!(second.problem, None);
        // The sync state is the one from before: the next pass is not a first connect
        assert_eq!(host.load_state("v1").unwrap().as_deref(), Some(state));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_keychain_that_could_not_be_opened_is_opened_again_the_next_time() {
        // A Linux session whose Secret Service starts after the app does
        let dir = test_dir("open-later");
        let store = Arc::new(MemoryStore::default());
        store
            .set("v1", &serde_json::to_string(&Stored { connection: connection(), token: TOKEN.to_string(), agreed: true }).unwrap())
            .unwrap();
        let tries = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let (opened, counter) = (store.clone(), tries.clone());
        let host = Arc::new(SyncHost::for_tests_with(
            dir.clone(),
            Box::new(move || {
                if counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                    return Err("Could not open the system keychain: no Secret Service is running".to_string());
                }
                Ok(opened.clone() as Arc<dyn TokenStore>)
            }),
            Box::new(|_| {}),
        ));

        let first = status(&host, "v1");
        assert_eq!(first.keychain, KeychainRead::Failed);
        assert!(first.problem.unwrap().contains("no Secret Service"));

        let second = status(&host, "v1");
        assert!(second.connected);
        assert_eq!(second.repo.as_deref(), Some("paperhurts/dm-notes"));
        // Once open, it stays open
        let _ = status(&host, "v1");
        assert_eq!(tries.load(std::sync::atomic::Ordering::SeqCst), 2);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_read_that_outlasts_the_request_is_answered_as_waiting_and_heard_later() {
        let (host, store, dir, heard) = moody_host("waiting");
        agreed_connection(&host, "v1");
        host.new_run();
        // macOS is showing its permission prompt, and nobody has answered it
        store.hold();

        let asked = Instant::now();
        let first = super::status(&host, "v1", SOON);
        assert!(asked.elapsed() < Duration::from_secs(5), "the request was held open");
        assert_eq!(
            first,
            SyncStatus {
                vault_id: "v1".to_string(),
                connected: false,
                repo: None,
                branch: None,
                problem: Some(WAITING.to_string()),
                keychain: KeychainRead::Waiting,
                has_state: false,
                unconfirmed: false,
            }
        );
        assert!(serde_json::to_string(&first).unwrap().contains(r#""keychain":"waiting""#));

        // Asked again (the webview sending its request once more, "Try
        // again"): the same read is waited for. A second read would put a
        // second prompt behind the first.
        store.wait_until_held();
        assert_eq!(super::status(&host, "v1", SOON).keychain, KeychainRead::Waiting);
        assert_eq!(store.reads(), 1);
        assert!(heard.lock().unwrap().is_empty());

        // The prompt is answered: the page is told, once, and without the token
        store.answer();
        let told = eventually(|| heard.lock().unwrap().first().cloned());
        assert!(told.connected);
        assert_eq!(told.repo.as_deref(), Some("paperhurts/dm-notes"));
        assert_eq!(told.keychain, KeychainRead::Ok);
        assert!(!serde_json::to_string(&told).unwrap().contains(TOKEN));
        assert!(status(&host, "v1").connected);
        assert_eq!(store.reads(), 1);
        assert_eq!(heard.lock().unwrap().len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_prompt_that_is_denied_after_the_request_gave_up_is_heard_as_a_failure() {
        let (host, store, dir, heard) = moody_host("denied-late");
        agreed_connection(&host, "v1");
        host.save_state("v1", "{}").unwrap();
        host.new_run();
        let denied = "The keychain did not hand it over: its permission prompt was denied.";
        store.refuse_next(denied);
        store.hold();

        assert_eq!(super::status(&host, "v1", SOON).keychain, KeychainRead::Waiting);
        store.answer();

        let told = eventually(|| heard.lock().unwrap().first().cloned());
        assert!(!told.connected);
        // A person said no: the page is told so, and will not ask again unasked
        assert_eq!(told.keychain, KeychainRead::Refused);
        assert_eq!(told.problem.as_deref(), Some(denied));
        assert!(told.has_state);
        // Nothing asks again by itself, and nothing was given up on
        assert_eq!(store.reads(), 1);
        assert_eq!(host.load_state("v1").unwrap().as_deref(), Some("{}"));
        // Asked again, it answers
        assert!(status(&host, "v1").connected);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_keychain_that_cannot_be_opened_does_not_claim_a_vault_was_connected() {
        // A Linux session without a Secret Service, and a vault that never synced
        let dir = test_dir("no-keychain");
        let host = Arc::new(SyncHost::for_tests_with(
            dir.clone(),
            Box::new(|| Err("Could not open the system keychain: no Secret Service is running".to_string())),
            Box::new(|_| {}),
        ));

        let never = status(&host, "v1");
        assert_eq!(never.keychain, KeychainRead::Failed);
        assert!(never.problem.unwrap().contains("no Secret Service"));
        assert!(!never.has_state);

        // The same system, a vault that has synced: the page may say that it was connected
        host.save_state("v2", "{}").unwrap();
        assert!(status(&host, "v2").has_state);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn many_questions_at_once_make_one_read() {
        let (host, store, dir, _) = moody_host("crowd");
        agreed_connection(&host, "v1");
        host.new_run();
        store.hold();

        let askers: Vec<_> = (0..6)
            .map(|_| {
                let host = host.clone();
                std::thread::spawn(move || status(&host, "v1"))
            })
            .collect();
        store.wait_until_held();
        // Give the others time to arrive behind the first
        std::thread::sleep(Duration::from_millis(50));
        store.answer();

        for asker in askers {
            assert!(asker.join().unwrap().connected);
        }
        assert_eq!(store.reads(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_store_that_panics_fails_that_read_and_not_the_ones_after_it() {
        let (host, store, dir, _) = moody_host("panic");
        agreed_connection(&host, "v1");
        host.new_run();
        store.panic_next();

        let first = status(&host, "v1");
        assert_eq!(first.keychain, KeychainRead::Failed);
        assert!(first.problem.unwrap().contains("stopped unexpectedly"));
        // Nothing is left waiting, and the next question is asked afresh
        assert!(lock(&host.readings).is_empty());
        assert!(status(&host, "v1").connected);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_connection_made_while_a_read_was_under_way_is_the_one_that_is_kept() {
        let (host, store, dir, _) = moody_host("connect-during-read");
        agreed_connection(&host, "v1");
        host.new_run();
        store.hold();
        assert_eq!(super::status(&host, "v1", SOON).keychain, KeychainRead::Waiting);
        // The read has fetched the old entry and is held back with it
        store.wait_until_held();

        let other = Connection { repo: "paperhurts/other-notes".to_string(), branch: "main".to_string() };
        save(&host, "v1", &other).unwrap();
        store.answer();
        eventually(|| lock(&host.readings).is_empty().then_some(()));

        // The token must not go to the repository it was read for before
        assert_eq!(host.connection("v1"), Ok(Some(other)));
        assert_eq!(status(&host, "v1").repo.as_deref(), Some("paperhurts/other-notes"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_disconnect_while_a_read_was_under_way_stays_a_disconnect() {
        let (host, store, dir, _) = moody_host("disconnect-during-read");
        agreed_connection(&host, "v1");
        host.new_run();
        store.hold();
        assert_eq!(super::status(&host, "v1", SOON).keychain, KeychainRead::Waiting);
        store.wait_until_held();

        host.forget_connection("v1").unwrap();
        store.answer();
        eventually(|| lock(&host.readings).is_empty().then_some(()));

        // What the read had fetched before the delete is not used
        assert!(lock(&host.known).entries.is_empty());
        assert!(!status(&host, "v1").connected);
        assert_eq!(store.get("v1").unwrap(), None);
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
        // The user is never asked about something that did not pass the checks
        let never = |_: &str| -> bool { panic!("asked the user about a connection that was refused") };
        assert!(connect(&host, "v1", "not a repo", TOKEN, never).unwrap_err().contains("owner/name"));
        assert!(connect(&host, "v1", "paperhurts/dm-notes", "   ", never).unwrap_err().contains("token"));
        assert!(connect(&host, "v1", "paperhurts/dm-notes", "two words here", never).is_err());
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
        let never = |_: &str| -> bool { panic!("asked the user about a refused token") };
        let err = connect(&host, "v1", "octocat/Hello-World", made_up, never).unwrap_err();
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
        let keychain = Keychain::open("com.docmd.app").expect("the platform has a keychain");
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
