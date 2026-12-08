//! OS-backed storage for desktop refresh tokens.
//!
//! Use a stable account identifier returned by the authentication provider.
//! Vault I/O may block or prompt the user and belongs on a background executor.

use std::fmt;

#[cfg(target_os = "macos")]
use apple_native_keyring_store::keychain::Store as NativeStore;
use keyring_core::{Entry, Error as KeyringError};
use sha2::{Digest, Sha256};
use thiserror::Error;
use url::Url;
#[cfg(target_os = "windows")]
use windows_native_keyring_store::Store as NativeStore;
#[cfg(target_os = "linux")]
use zbus_secret_service_keyring_store::Store as NativeStore;
use zeroize::{Zeroize, Zeroizing};

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
const SERVICE: &str = "com.lumiere.erp.desktop.refresh-token.v1";

/// A refresh token entry scoped to one API environment and signed-in account.
pub struct CredentialVault {
    entry_id: String,
}

/// A refresh token held in a buffer that is cleared on drop.
pub struct RefreshToken(Zeroizing<String>);

impl RefreshToken {
    /// Borrow the token for a refresh request.
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for RefreshToken {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("RefreshToken([redacted])")
    }
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum VaultError {
    #[error("use an HTTP or HTTPS API base URL without credentials, a query, or a fragment")]
    InvalidApiBase,
    #[error("a stable account ID is required for credential storage")]
    MissingAccount,
    #[error("the refresh token is empty")]
    EmptyToken,
    #[error("the OS credential store is unavailable or locked")]
    StorageUnavailable,
    #[error("the OS credential store could not complete the request")]
    StorageFailure,
}

impl CredentialVault {
    /// Identify the vault entry without contacting the OS credential service.
    pub fn new(api_base: &Url, account_id: &str) -> Result<Self, VaultError> {
        if !matches!(api_base.scheme(), "http" | "https")
            || api_base.host().is_none()
            || !api_base.username().is_empty()
            || api_base.password().is_some()
            || api_base.query().is_some()
            || api_base.fragment().is_some()
        {
            return Err(VaultError::InvalidApiBase);
        }
        if account_id.trim().is_empty() {
            return Err(VaultError::MissingAccount);
        }

        let origin = api_base.origin().ascii_serialization();
        let mut digest = Sha256::new();
        for component in [&origin, api_base.path().trim_end_matches('/'), account_id] {
            // Length prefixes distinguish scopes even when IDs contain separators.
            digest.update((component.len() as u64).to_be_bytes());
            digest.update(component.as_bytes());
        }
        Ok(Self {
            entry_id: format!("{:x}", digest.finalize()),
        })
    }

    /// Store the provider-issued refresh token, replacing any previous value.
    pub fn store_refresh_token(&self, refresh_token: &str) -> Result<(), VaultError> {
        if refresh_token.is_empty() {
            return Err(VaultError::EmptyToken);
        }
        self.entry()?
            .set_password(refresh_token)
            .map_err(VaultError::from)
    }

    /// Retrieve a refresh token that zeroizes its owned buffer on drop.
    pub fn load_refresh_token(&self) -> Result<Option<RefreshToken>, VaultError> {
        match self.entry()?.get_password() {
            Ok(token) if token.is_empty() => Err(VaultError::EmptyToken),
            Ok(token) => Ok(Some(RefreshToken(Zeroizing::new(token)))),
            Err(KeyringError::NoEntry) => Ok(None),
            Err(error) => Err(VaultError::from(error)),
        }
    }

    /// Delete local refresh material during sign-out. An already absent entry is success.
    pub fn clear_refresh_token(&self) -> Result<(), VaultError> {
        match self.entry()?.delete_credential() {
            Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
            Err(error) => Err(VaultError::from(error)),
        }
    }

    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    fn entry(&self) -> Result<Entry, VaultError> {
        let store: std::sync::Arc<keyring_core::CredentialStore> =
            NativeStore::new().map_err(|_| VaultError::StorageUnavailable)?;
        Entry::new_in_store(&store, SERVICE, &self.entry_id).map_err(VaultError::from)
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    fn entry(&self) -> Result<Entry, VaultError> {
        Err(VaultError::StorageUnavailable)
    }
}

impl From<KeyringError> for VaultError {
    fn from(error: KeyringError) -> Self {
        // Backend errors can contain credential bytes or identifying attributes.
        match error {
            KeyringError::NoDefaultStore | KeyringError::NoStorageAccess(_) => {
                Self::StorageUnavailable
            }
            KeyringError::BadEncoding(mut bytes) | KeyringError::BadDataFormat(mut bytes, _) => {
                bytes.zeroize();
                Self::StorageFailure
            }
            _ => Self::StorageFailure,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vault(api_base: &str, account: &str) -> CredentialVault {
        CredentialVault::new(&Url::parse(api_base).unwrap(), account).unwrap()
    }

    #[test]
    fn isolates_accounts_and_environments_on_shared_hosts() {
        let production = vault("https://lumiere.example/prod", "account-41");
        let alpha = vault("https://lumiere.example/alpha", "account-41");
        let other_host = vault("https://other.example/prod", "account-41");
        let other_account = vault("https://lumiere.example/prod", "account-42");

        for other in [alpha, other_host, other_account] {
            assert_ne!(production.entry_id, other.entry_id);
        }
        assert_eq!(production.entry_id.len(), 64);
    }

    #[test]
    fn canonicalizes_api_base_spelling() {
        let first = vault("https://LUMIERE.example:443/alpha/", "account-41");
        let second = vault("https://lumiere.example/alpha", "account-41");
        assert_eq!(first.entry_id, second.entry_id);
    }

    #[test]
    fn rejects_invalid_scope_and_empty_refresh_token() {
        for base in [
            "file:///local",
            "https://name@lumiere.example/",
            "https://lumiere.example/?tenant=abc",
            "https://lumiere.example/#alpha",
        ] {
            assert!(matches!(
                CredentialVault::new(&Url::parse(base).unwrap(), "account-41"),
                Err(VaultError::InvalidApiBase)
            ));
        }
        let base = Url::parse("https://lumiere.example").unwrap();
        assert!(matches!(
            CredentialVault::new(&base, " "),
            Err(VaultError::MissingAccount)
        ));
        assert_eq!(
            vault(base.as_str(), "account-41").store_refresh_token(""),
            Err(VaultError::EmptyToken)
        );
    }

    #[test]
    fn redacts_sensitive_backend_error_payloads() {
        let error = VaultError::from(KeyringError::BadEncoding(b"credential bytes".to_vec()));
        assert_eq!(error, VaultError::StorageFailure);
        assert_eq!(format!("{error:?}"), "StorageFailure");
        let token = RefreshToken(Zeroizing::new("fixture-token".to_owned()));
        assert_eq!(format!("{token:?}"), "RefreshToken([redacted])");
        assert_eq!(token.expose(), "fixture-token");
    }
}
