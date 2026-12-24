//! Where the GitHub token lives: the operating system's own secret store.
//!
//! | Platform | Store |
//! |---|---|
//! | macOS | Keychain (login keychain) |
//! | iOS | Keychain (data protection, this device only) |
//! | Windows | Credential Manager |
//! | Linux | Secret Service (GNOME Keyring, KWallet) |
//!
//! The token is written here by `sync_connect`, read only inside Rust when a
//! request is built, and never handed back to the webview: there is no
//! command that returns it.
//!
//! `keyring-core` is used with one store crate per platform, because the
//! all-in-one `keyring` crate does not cover iOS. Android has no store wired
//! up yet (#79).

/// The keychain "service" every doc-md sync token is filed under. The
/// "account" is the vault's id, so each connected vault has its own token.
const SERVICE: &str = "doc-md sync";

/// The identifiers doc-md is shipped with (`tauri.conf.json`, `tauri.ios.conf.json`).
const SHIPPED: [&str; 2] = ["com.docmd.app", "com.paperhurts.docmd"];

/// The service for the running app. A copy started with an identifier of its
/// own, to try something next to the installed app, has its own settings and
/// sync files; with the installed app's token it would sync a vault that was
/// never agreed to there (#185, #186).
fn service_for(identifier: &str) -> String {
    if SHIPPED.contains(&identifier) {
        SERVICE.to_string()
    } else {
        format!("{} ({})", SERVICE, identifier)
    }
}

/// Why a read of the store gave no answer. It says nothing about whether
/// there is an entry: one that was saved is still there.
#[derive(Debug, Clone, PartialEq)]
pub struct ReadError {
    /// A sentence for the user.
    pub reason: String,
    /// A person said no: the system's permission prompt was denied or
    /// cancelled. Asking again unasked would put the same prompt in front
    /// of them again, so only a person may ask again.
    pub refused: bool,
}

impl ReadError {
    /// A failure that may pass by itself (asleep, locked, not running yet).
    pub fn failed(reason: impl Into<String>) -> Self {
        Self { reason: reason.into(), refused: false }
    }
}

/// A place to keep one token per vault. A trait so the commands can be tested
/// without touching the real keychain.
pub trait TokenStore: Send + Sync {
    fn set(&self, account: &str, token: &str) -> Result<(), String>;
    /// `Ok(None)` when no token is stored for this account.
    ///
    /// `Err` when the store could not be asked or did not hand the entry
    /// over (the computer was asleep, its permission prompt was closed, it
    /// is locked): see `ReadError` and `read_problem`.
    fn get(&self, account: &str) -> Result<Option<String>, ReadError>;
    /// Removing a token that is not there is not an error.
    fn delete(&self, account: &str) -> Result<(), String>;
}

/// The operating system's secret store.
pub struct Keychain {
    service: String,
    #[cfg(any(target_os = "macos", target_os = "ios", target_os = "windows", target_os = "linux"))]
    store: std::sync::Arc<keyring_core::CredentialStore>,
}

#[cfg(any(target_os = "macos", target_os = "ios", target_os = "windows", target_os = "linux"))]
impl Keychain {
    /// Open the platform's store for the app with this identifier. Fails
    /// where there is none to open (a Linux session without a Secret
    /// Service, for example).
    pub fn open(identifier: &str) -> Result<Self, String> {
        #[cfg(target_os = "macos")]
        let store = apple_native_keyring_store::keychain::Store::new();
        #[cfg(target_os = "ios")]
        let store = apple_native_keyring_store::protected::Store::new();
        #[cfg(target_os = "windows")]
        let store = windows_native_keyring_store::Store::new();
        #[cfg(target_os = "linux")]
        let store = zbus_secret_service_keyring_store::Store::new();

        let store: std::sync::Arc<keyring_core::CredentialStore> =
            store.map_err(|e| format!("Could not open the system keychain: {}", e))?;
        Ok(Self { service: service_for(identifier), store })
    }

    fn entry(&self, account: &str) -> Result<keyring_core::Entry, String> {
        // iOS: readable once the phone has been unlocked after a restart, and
        // never copied to another device or into a backup. Each device gets
        // its own token.
        #[cfg(target_os = "ios")]
        let modifiers = std::collections::HashMap::from([(
            "access-policy",
            "after-first-unlock-this-device-only",
        )]);
        #[cfg(not(target_os = "ios"))]
        let modifiers = std::collections::HashMap::new();

        keyring_core::Entry::new_in_store_with_modifiers(&self.store, &self.service, account, &modifiers)
            .map_err(|e| format!("Keychain error: {}", e))
    }
}

#[cfg(any(target_os = "macos", target_os = "ios", target_os = "windows", target_os = "linux"))]
impl TokenStore for Keychain {
    fn set(&self, account: &str, token: &str) -> Result<(), String> {
        self.entry(account)?
            .set_password(token)
            .map_err(|e| format!("Could not save the token in the keychain: {}", e))
    }

    fn get(&self, account: &str) -> Result<Option<String>, ReadError> {
        match self.entry(account).map_err(ReadError::failed)?.get_password() {
            Ok(token) => Ok(Some(token)),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(e) => Err(read_problem(&e)),
        }
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        match self.entry(account)?.delete_credential() {
            Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("Could not remove the token from the keychain: {}", e)),
        }
    }
}

/// Why the keychain did not hand over an entry: a sentence for the user,
/// and whether it was a person who said no.
///
/// The failures that pass by themselves are named for what happened. The
/// store's own words for them ("Platform failure: In dark wake, no UI
/// possible") read like a broken connection, and were once answered by
/// setting sync up again, which was never needed (#158).
#[cfg(any(target_os = "macos", target_os = "ios", target_os = "windows", target_os = "linux"))]
fn read_problem(error: &keyring_core::Error) -> ReadError {
    use keyring_core::Error;
    let code = os_status(error);
    if let Some(reason) = code.and_then(|code| apple_reason(code, cfg!(target_os = "ios"))) {
        return ReadError { reason: reason.to_string(), refused: code.is_some_and(apple_refusal) };
    }
    ReadError::failed(match error {
        Error::NoStorageAccess(cause) => {
            format!("The keychain is locked or not available right now ({}).", cause)
        }
        Error::PlatformFailure(cause) => format!("The keychain answered with an error ({}).", cause),
        // These two carry the bytes that were stored: say what kind of
        // trouble it is and nothing more
        Error::BadEncoding(_) | Error::BadDataFormat(..) => {
            "The keychain entry does not hold text that doc-md can read.".to_string()
        }
        // The entries themselves stay out of the sentence
        Error::Ambiguous(found) => {
            format!("The keychain holds {} entries for this vault where there should be one.", found.len())
        }
        // What is left describes a setting or a limit, never what was stored
        other => format!("The keychain answered with an error ({}).", other),
    })
}

/// Apple's status code for a failed keychain call, when that is what the error holds.
#[cfg(any(target_os = "macos", target_os = "ios"))]
fn os_status(error: &keyring_core::Error) -> Option<i32> {
    use keyring_core::Error;
    let (Error::PlatformFailure(cause) | Error::NoStorageAccess(cause)) = error else {
        return None;
    };
    cause.downcast_ref::<security_framework::base::Error>().map(|e| e.code())
}

#[cfg(any(target_os = "windows", target_os = "linux"))]
fn os_status(_error: &keyring_core::Error) -> Option<i32> {
    None
}

/// True for the Apple statuses that mean a person answered the permission
/// prompt with no: errSecUserCanceled and errSecAuthFailed.
#[cfg(any(test, target_os = "macos", target_os = "ios", target_os = "windows", target_os = "linux"))]
fn apple_refusal(code: i32) -> bool {
    matches!(code, -128 | -25293)
}

/// What an Apple keychain status means for someone who only wanted their
/// notes to sync (codes from `Security/SecBase.h`). `None` for a code with
/// no better words than the system's own.
#[cfg(any(test, target_os = "macos", target_os = "ios", target_os = "windows", target_os = "linux"))]
fn apple_reason(code: i32, phone: bool) -> Option<&'static str> {
    match (code, phone) {
        // errSecInDarkWake: the Mac was running with its screen off (checking
        // mail, a backup), and in that state macOS shows no dialogs
        (-25320, _) => Some(
            "The Mac was asleep when doc-md asked the keychain, so macOS could not show its permission prompt.",
        ),
        // errSecInteractionNotAllowed, errSecInteractionRequired. On a phone:
        // the entry is readable only after the first unlock since it was switched on
        (-25308 | -25315, true) => Some(
            "The phone's keychain stays closed until the phone has been unlocked once after being switched on.",
        ),
        (-25308 | -25315, false) => Some(
            "macOS could not show the keychain's permission prompt just then: the Mac was asleep or its screen was locked.",
        ),
        // errSecUserCanceled
        (-128, _) => Some("The keychain's permission prompt was cancelled or closed, so nothing was handed over."),
        // errSecAuthFailed
        (-25293, _) => Some(
            "The keychain did not hand it over: its permission prompt was denied, or the password typed into it was not right.",
        ),
        _ => None,
    }
}

#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "windows", target_os = "linux")))]
impl Keychain {
    pub fn open(_identifier: &str) -> Result<Self, String> {
        Err("Sync is not available on this platform yet.".to_string())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "windows", target_os = "linux")))]
impl TokenStore for Keychain {
    fn set(&self, _account: &str, _token: &str) -> Result<(), String> {
        Err("Sync is not available on this platform yet.".to_string())
    }
    fn get(&self, _account: &str) -> Result<Option<String>, ReadError> {
        Ok(None)
    }
    fn delete(&self, _account: &str) -> Result<(), String> {
        Ok(())
    }
}

/// A token store that forgets everything when the app quits. Used in tests.
#[cfg(test)]
#[derive(Default)]
pub struct MemoryStore(std::sync::Mutex<std::collections::HashMap<String, String>>);

#[cfg(test)]
impl TokenStore for MemoryStore {
    fn set(&self, account: &str, token: &str) -> Result<(), String> {
        self.0.lock().unwrap().insert(account.to_string(), token.to_string());
        Ok(())
    }
    fn get(&self, account: &str) -> Result<Option<String>, ReadError> {
        Ok(self.0.lock().unwrap().get(account).cloned())
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        self.0.lock().unwrap().remove(account);
        Ok(())
    }
}

/// A test store that behaves like a keychain on a bad day: its next reads
/// can be made to fail, and a read can be held back the way a permission
/// prompt holds it back until somebody answers.
#[cfg(test)]
#[derive(Default)]
pub struct MoodyStore {
    entries: MemoryStore,
    /// How each of the next reads goes wrong, first to last.
    failures: std::sync::Mutex<std::collections::VecDeque<Mood>>,
    gate: std::sync::Mutex<Gate>,
    moved: std::sync::Condvar,
    reads: std::sync::atomic::AtomicUsize,
    /// Why deletes fail, while they do.
    stuck: std::sync::Mutex<Option<String>>,
}

#[cfg(test)]
enum Mood {
    Fails(ReadError),
    Panics,
}

#[cfg(test)]
#[derive(Default)]
struct Gate {
    closed: bool,
    /// Reads that have their answer and are being held back.
    held: usize,
}

#[cfg(test)]
impl MoodyStore {
    /// The next read fails with `reason`. Can be called several times.
    pub fn fail_next(&self, reason: &str) {
        self.failures.lock().unwrap().push_back(Mood::Fails(ReadError::failed(reason)));
    }

    /// The next read fails because a person answered the prompt with no.
    pub fn refuse_next(&self, reason: &str) {
        let refused = ReadError { reason: reason.to_string(), refused: true };
        self.failures.lock().unwrap().push_back(Mood::Fails(refused));
    }

    /// The next read panics, as a bug in a store crate would.
    pub fn panic_next(&self) {
        self.failures.lock().unwrap().push_back(Mood::Panics);
    }

    /// From now on a read is held back, with its answer already fetched, until `answer()`.
    pub fn hold(&self) {
        self.gate.lock().unwrap().closed = true;
    }

    /// Let held reads through, and every later one.
    pub fn answer(&self) {
        self.gate.lock().unwrap().closed = false;
        self.moved.notify_all();
    }

    /// Wait until a read is being held back (it has fetched what it will answer with).
    pub fn wait_until_held(&self) {
        let limit = std::time::Duration::from_secs(10);
        let gate = self.gate.lock().unwrap();
        let (gate, timed_out) = self.moved.wait_timeout_while(gate, limit, |gate| gate.held == 0).unwrap();
        assert!(!timed_out.timed_out() && gate.held > 0, "no read reached the keychain");
    }

    /// From now on a delete fails with this reason; `None` lets them through again.
    pub fn refuse_deletes(&self, reason: Option<&str>) {
        *self.stuck.lock().unwrap() = reason.map(str::to_string);
    }

    /// How many reads were made.
    pub fn reads(&self) -> usize {
        self.reads.load(std::sync::atomic::Ordering::SeqCst)
    }
}

#[cfg(test)]
impl TokenStore for MoodyStore {
    fn set(&self, account: &str, token: &str) -> Result<(), String> {
        self.entries.set(account, token)
    }
    fn get(&self, account: &str) -> Result<Option<String>, ReadError> {
        self.reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let mood = self.failures.lock().unwrap().pop_front();
        let answer = match mood {
            Some(Mood::Fails(error)) => Err(error),
            Some(Mood::Panics) => panic!("the keychain store fell over"),
            None => self.entries.get(account),
        };
        let mut gate = self.gate.lock().unwrap();
        if gate.closed {
            gate.held += 1;
            self.moved.notify_all();
            gate = self.moved.wait_while(gate, |gate| gate.closed).unwrap();
            gate.held -= 1;
        }
        answer
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        if let Some(reason) = self.stuck.lock().unwrap().clone() {
            return Err(reason);
        }
        self.entries.delete(account)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_test_copy_of_the_app_has_a_token_of_its_own() {
        // The builds people use, on the identifiers they are shipped with:
        // renaming the service would lose every token there is
        for config in [include_str!("../../tauri.conf.json"), include_str!("../../tauri.ios.conf.json")] {
            let config: serde_json::Value = serde_json::from_str(config).unwrap();
            assert_eq!(service_for(config["identifier"].as_str().unwrap()), "doc-md sync");
        }
        // One started beside them with `--config '{"identifier": …}'`
        assert_eq!(service_for("com.docmd.app.try"), "doc-md sync (com.docmd.app.try)");
    }

    #[test]
    fn a_sleeping_mac_is_named_as_the_reason() {
        // What macOS answered on 2026-12-22: errSecInDarkWake
        let reason = apple_reason(-25320, false).unwrap();
        assert!(reason.contains("The Mac was asleep"));
        assert!(reason.contains("could not show its permission prompt"));
        // Nothing in it reads like "set sync up again"
        for word in ["token", "connect", "Connect"] {
            assert!(!reason.contains(word), "{reason}");
        }
    }

    #[test]
    fn a_prompt_that_was_closed_or_denied_is_named() {
        assert!(apple_reason(-128, false).unwrap().contains("cancelled or closed"));
        assert!(apple_reason(-25293, false).unwrap().contains("denied"));
        // A locked screen (interaction not allowed) on the Mac, a phone not yet unlocked
        assert!(apple_reason(-25308, false).unwrap().contains("screen was locked"));
        assert!(apple_reason(-25315, false).unwrap().contains("screen was locked"));
        assert!(apple_reason(-25308, true).unwrap().contains("unlocked once"));
    }

    #[test]
    fn only_a_no_from_a_person_counts_as_refused() {
        // Cancelled, denied: asking again unasked would nag
        assert!(apple_refusal(-128));
        assert!(apple_refusal(-25293));
        // Asleep, locked, not unlocked yet: nobody was asked, so asking again later is right
        for code in [-25320, -25308, -25315, -25291] {
            assert!(!apple_refusal(code), "{code}");
        }
    }

    #[test]
    fn other_codes_keep_the_systems_own_words() {
        // errSecItemNotFound never gets here (it is "no entry"); an unknown code has no words of ours
        assert_eq!(apple_reason(-25300, false), None);
        assert_eq!(apple_reason(-34018, true), None);
    }

    #[cfg(any(target_os = "macos", target_os = "ios", target_os = "windows", target_os = "linux"))]
    #[test]
    fn a_failure_never_repeats_what_was_stored() {
        use keyring_core::Error;
        let secret = b"github_pat_TESTONLYnotarealtoken0000000000\xff".to_vec();
        let cause: Box<dyn std::error::Error + Send + Sync> = "boom".into();
        for error in [Error::BadEncoding(secret.clone()), Error::BadDataFormat(secret, cause)] {
            let said = read_problem(&error).reason;
            assert!(!said.contains("TESTONLY"), "{said}");
            assert!(said.contains("does not hold text"));
        }
        // Several entries: how many, and nothing about them
        assert_eq!(
            read_problem(&Error::Ambiguous(Vec::new())).reason,
            "The keychain holds 0 entries for this vault where there should be one."
        );
        let locked: Box<dyn std::error::Error + Send + Sync> = "the collection is locked".into();
        let said = read_problem(&Error::NoStorageAccess(locked));
        assert!(said.reason.contains("locked or not available"));
        assert!(!said.refused);
    }

    /// The words above are only reached if the status code can be read out
    /// of the error as the Apple store hands it over. Built here the way
    /// `apple-native-keyring-store` builds it (its `decode_error`).
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    #[test]
    fn the_reason_is_read_out_of_the_error_the_apple_store_returns() {
        use keyring_core::Error;
        use security_framework::base::Error as OsError;

        // 2026-12-22: "Platform failure: In dark wake, no UI possible"
        let asleep = read_problem(&Error::PlatformFailure(Box::new(OsError::from_code(-25320))));
        assert!(asleep.reason.contains("asleep"));
        assert!(!asleep.reason.contains("Platform failure"));
        assert!(!asleep.refused);

        let denied = read_problem(&Error::PlatformFailure(Box::new(OsError::from_code(-25293))));
        assert!(denied.reason.contains("denied"));
        assert!(denied.refused);

        // A code with no words of ours keeps the system's, in a sentence
        let unavailable = read_problem(&Error::NoStorageAccess(Box::new(OsError::from_code(-25291))));
        assert!(unavailable.reason.contains("locked or not available"));
        assert!(!unavailable.refused);
    }

    #[test]
    fn the_moody_store_fails_as_often_as_it_was_told_and_then_answers() {
        let store = MoodyStore::default();
        store.set("v1", "secret").unwrap();
        store.fail_next("asleep");
        assert_eq!(store.get("v1"), Err(ReadError::failed("asleep")));
        assert_eq!(store.get("v1"), Ok(Some("secret".to_string())));
        assert_eq!(store.get("v2"), Ok(None));
        assert_eq!(store.reads(), 3);
    }
}
