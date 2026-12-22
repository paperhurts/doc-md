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

/// A place to keep one token per vault. A trait so the commands can be tested
/// without touching the real keychain.
pub trait TokenStore: Send + Sync {
    fn set(&self, account: &str, token: &str) -> Result<(), String>;
    /// `Ok(None)` when no token is stored for this account.
    ///
    /// `Err` when the store could not be asked or did not hand the entry
    /// over (the computer was asleep, its permission prompt was closed, it
    /// is locked). That says nothing about whether there is an entry: one
    /// that was saved is still there. The error is a sentence for the user
    /// saying why (`read_problem`).
    fn get(&self, account: &str) -> Result<Option<String>, String>;
    /// Removing a token that is not there is not an error.
    fn delete(&self, account: &str) -> Result<(), String>;
}

/// The operating system's secret store.
pub struct Keychain {
    #[cfg(any(target_os = "macos", target_os = "ios", target_os = "windows", target_os = "linux"))]
    store: std::sync::Arc<keyring_core::CredentialStore>,
}

#[cfg(any(target_os = "macos", target_os = "ios", target_os = "windows", target_os = "linux"))]
impl Keychain {
    /// Open the platform's store. Fails where there is none to open (a
    /// Linux session without a Secret Service, for example).
    pub fn open() -> Result<Self, String> {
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
        Ok(Self { store })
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

        keyring_core::Entry::new_in_store_with_modifiers(&self.store, SERVICE, account, &modifiers)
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

    fn get(&self, account: &str) -> Result<Option<String>, String> {
        match self.entry(account)?.get_password() {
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

/// Why the keychain did not hand over an entry, as a sentence for the user.
///
/// The failures that pass by themselves are named for what happened. The
/// store's own words for them ("Platform failure: In dark wake, no UI
/// possible") read like a broken connection, and were once answered by
/// setting sync up again, which was never needed (#158).
#[cfg(any(target_os = "macos", target_os = "ios", target_os = "windows", target_os = "linux"))]
fn read_problem(error: &keyring_core::Error) -> String {
    use keyring_core::Error;
    if let Some(reason) = os_status(error).and_then(|code| apple_reason(code, cfg!(target_os = "ios"))) {
        return reason.to_string();
    }
    match error {
        Error::NoStorageAccess(cause) => {
            format!("The keychain is locked or not available right now ({}).", cause)
        }
        // These two carry the bytes that were stored: say what kind of
        // trouble it is and nothing more
        Error::BadEncoding(_) | Error::BadDataFormat(..) => {
            "The keychain entry does not hold text that doc-md can read.".to_string()
        }
        other => format!("The keychain answered with an error ({}).", other),
    }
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
    pub fn open() -> Result<Self, String> {
        Err("Sync is not available on this platform yet.".to_string())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "windows", target_os = "linux")))]
impl TokenStore for Keychain {
    fn set(&self, _account: &str, _token: &str) -> Result<(), String> {
        Err("Sync is not available on this platform yet.".to_string())
    }
    fn get(&self, _account: &str) -> Result<Option<String>, String> {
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
    fn get(&self, account: &str) -> Result<Option<String>, String> {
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
    /// Why each of the next reads fails, first to last.
    failures: std::sync::Mutex<std::collections::VecDeque<String>>,
    gate: std::sync::Mutex<Gate>,
    moved: std::sync::Condvar,
    reads: std::sync::atomic::AtomicUsize,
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
        self.failures.lock().unwrap().push_back(reason.to_string());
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
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        self.reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let answer = match self.failures.lock().unwrap().pop_front() {
            Some(reason) => Err(reason),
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
        self.entries.delete(account)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
            let said = read_problem(&error);
            assert!(!said.contains("TESTONLY"), "{said}");
            assert!(said.contains("does not hold text"));
        }
        let locked: Box<dyn std::error::Error + Send + Sync> = "the collection is locked".into();
        assert!(read_problem(&Error::NoStorageAccess(locked)).contains("locked or not available"));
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
        let asleep = Error::PlatformFailure(Box::new(OsError::from_code(-25320)));
        assert!(read_problem(&asleep).contains("asleep") || cfg!(target_os = "ios"));
        assert!(!read_problem(&asleep).contains("Platform failure"));

        let denied = Error::PlatformFailure(Box::new(OsError::from_code(-25293)));
        assert!(read_problem(&denied).contains("denied"));

        // A code with no words of ours keeps the system's, in a sentence
        let unavailable = Error::NoStorageAccess(Box::new(OsError::from_code(-25291)));
        assert!(read_problem(&unavailable).contains("locked or not available"));
    }

    #[test]
    fn the_moody_store_fails_as_often_as_it_was_told_and_then_answers() {
        let store = MoodyStore::default();
        store.set("v1", "secret").unwrap();
        store.fail_next("asleep");
        assert_eq!(store.get("v1"), Err("asleep".to_string()));
        assert_eq!(store.get("v1"), Ok(Some("secret".to_string())));
        assert_eq!(store.get("v2"), Ok(None));
        assert_eq!(store.reads(), 3);
    }
}
