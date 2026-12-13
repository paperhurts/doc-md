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
            Err(e) => Err(format!("Could not read the token from the keychain: {}", e)),
        }
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        match self.entry(account)?.delete_credential() {
            Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("Could not remove the token from the keychain: {}", e)),
        }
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
