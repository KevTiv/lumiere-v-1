//! Dedicated encryption, token hashing, UUID v4 generation, and masking helpers
//! for mobile-money provider credentials.
//!
//! Credentials are encrypted with AES-256-GCM using a dedicated key env var
//! (`LUMIERE_PAYMENT_CREDENTIAL_ENCRYPTION_KEY`) separate from
//! `STDB_CREDENTIAL_ENCRYPTION_KEY`.

use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::auth_password::{decrypt_token, encrypt_token, generate_secure_token};
use crate::error::ApiError;

pub const CREDENTIAL_KEY_ENV: &str = "LUMIERE_PAYMENT_CREDENTIAL_ENCRYPTION_KEY";
pub const MOMO_ENABLED_ENV: &str = "LUMIERE_MOMO_ENABLED";
/// Controlled live collection activation flag (PAY-03). Kept OFF by default so
/// sandbox transport can be enabled without exposing live collections prematurely.
pub const MOMO_LIVE_COLLECTION_ENABLED_ENV: &str = "LUMIERE_MOMO_LIVE_COLLECTION_ENABLED";
pub const PUBLIC_API_BASE_URL_ENV: &str = "LUMIERE_PUBLIC_API_BASE_URL";

/// Secret payload for MTN MoMo Collections API (never stored in SpacetimeDB).
#[derive(Clone, Serialize, Deserialize)]
pub struct MtnMomoSecrets {
    pub api_user: String,
    pub api_key: String,
    pub subscription_key: String,
}

impl std::fmt::Debug for MtnMomoSecrets {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MtnMomoSecrets")
            .field("api_user", &mask_secret(&self.api_user))
            .field("api_key", &"[REDACTED]")
            .field("subscription_key", &mask_secret(&self.subscription_key))
            .finish()
    }
}

#[must_use]
pub fn is_momo_enabled() -> bool {
    std::env::var(MOMO_ENABLED_ENV).as_deref() == Ok("1")
}

#[must_use]
pub fn is_momo_live_collection_enabled() -> bool {
    std::env::var(MOMO_LIVE_COLLECTION_ENABLED_ENV).as_deref() == Ok("1")
}

pub fn require_momo_enabled() -> Result<(), ApiError> {
    if is_momo_enabled() {
        Ok(())
    } else {
        Err(ApiError::Unavailable(
            "MTN MoMo direct API transport is disabled (set LUMIERE_MOMO_ENABLED=1)".into(),
        ))
    }
}

pub fn parse_hex_key(raw: &str) -> Option<[u8; 32]> {
    let trimmed = raw.trim();
    if trimmed.len() != 64 {
        return None;
    }
    let mut key = [0u8; 32];
    hex::decode_to_slice(trimmed.as_bytes(), &mut key).ok()?;
    Some(key)
}

pub fn require_encryption_key() -> Result<[u8; 32], ApiError> {
    let raw = std::env::var(CREDENTIAL_KEY_ENV)
        .map_err(|_| ApiError::Unavailable(format!("{CREDENTIAL_KEY_ENV} is not configured")))?;
    parse_hex_key(&raw).ok_or_else(|| {
        ApiError::Unavailable(format!(
            "{CREDENTIAL_KEY_ENV} must be exactly 64 hex characters (32 bytes)"
        ))
    })
}

pub fn encrypt_secrets(key: &[u8; 32], secrets: &MtnMomoSecrets) -> Result<String, ApiError> {
    let json = serde_json::to_string(secrets).map_err(ApiError::internal)?;
    encrypt_token(key, &json)
}

pub fn decrypt_secrets(key: &[u8; 32], ciphertext: &str) -> Result<MtnMomoSecrets, ApiError> {
    let json = decrypt_token(key, ciphertext)?;
    serde_json::from_str(&json).map_err(ApiError::internal)
}

pub fn encrypt_webhook_token(key: &[u8; 32], token: &str) -> Result<String, ApiError> {
    encrypt_token(key, token)
}

pub fn decrypt_webhook_token(key: &[u8; 32], ciphertext: &str) -> Result<String, ApiError> {
    decrypt_token(key, ciphertext)
}

/// Returns `(plaintext_url_safe_token, sha256_hex_hash)`.
#[must_use]
pub fn new_webhook_token() -> (String, String) {
    generate_secure_token()
}

#[must_use]
pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

#[must_use]
pub fn constant_time_eq_hex(expected_hex: &str, candidate_hex: &str) -> bool {
    let left = expected_hex.as_bytes();
    let right = candidate_hex.as_bytes();
    if left.len() != right.len() {
        return false;
    }
    left.iter()
        .zip(right.iter())
        .fold(0_u8, |acc, (a, b)| acc | (a ^ b))
        == 0
}

#[must_use]
pub fn verify_webhook_token(expected_hash_hex: &str, candidate_token: &str) -> bool {
    if candidate_token.trim().is_empty() || expected_hash_hex.len() != 64 {
        return false;
    }
    let candidate_hash = sha256_hex(candidate_token.as_bytes());
    constant_time_eq_hex(expected_hash_hex, &candidate_hash)
}

/// Generate a random RFC 4122 UUID v4 string without adding a crate dependency.
#[must_use]
pub fn new_uuid_v4() -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format!(
        "{:08x}-{:04x}-{:04x}-{:04x}-{:012x}",
        u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]),
        u16::from_be_bytes([bytes[4], bytes[5]]),
        u16::from_be_bytes([bytes[6], bytes[7]]),
        u16::from_be_bytes([bytes[8], bytes[9]]),
        u64::from_be_bytes([
            0, 0, bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
        ]),
    )
}

/// Mask a secret or identifier for safe display (never exposes full value).
#[must_use]
pub fn mask_secret(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() <= 6 {
        return "****".to_string();
    }
    let prefix: String = trimmed.chars().take(4).collect();
    let suffix: String = trimmed
        .chars()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    format!("{prefix}…{suffix}")
}

#[must_use]
pub fn credentials_reference_for(org_id: u64, company_id: u64, payment_account_id: u64) -> String {
    format!("pg://lumiere_payments/secret/{org_id}/{company_id}/{payment_account_id}")
}

#[must_use]
pub fn webhook_secret_reference_for(
    org_id: u64,
    company_id: u64,
    payment_account_id: u64,
) -> String {
    format!("pg://lumiere_payments/webhook/{org_id}/{company_id}/{payment_account_id}")
}

#[must_use]
pub fn build_momo_webhook_url(connection_id: u64, token: &str) -> Option<String> {
    let base = std::env::var(PUBLIC_API_BASE_URL_ENV).ok()?;
    let trimmed = base.trim().trim_end_matches('/');
    if trimmed.is_empty() || !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return None;
    }
    Some(format!(
        "{trimmed}/v1/webhooks/payments/mtn-momo/{connection_id}/{token}"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypt_decrypt_roundtrip_and_tamper_rejected() {
        let key = parse_hex_key(&"01".repeat(32)).expect("valid 64-hex key");
        let secrets = MtnMomoSecrets {
            api_user: "550e8400-e29b-41d4-a716-446655440000".into(),
            api_key: "super-secret-api-key".into(),
            subscription_key: "abcdef1234567890abcdef1234567890".into(),
        };
        let enc = encrypt_secrets(&key, &secrets).expect("encrypt");
        assert!(!enc.contains("super-secret"));
        let dec = decrypt_secrets(&key, &enc).expect("decrypt");
        assert_eq!(dec.api_key, secrets.api_key);
        assert_eq!(dec.subscription_key, secrets.subscription_key);

        let wrong_key = parse_hex_key(&"02".repeat(32)).expect("other key");
        assert!(decrypt_secrets(&wrong_key, &enc).is_err());

        let dbg = format!("{secrets:?}");
        assert!(!dbg.contains("super-secret"));
        assert!(dbg.contains("[REDACTED]"));
    }

    #[test]
    fn parse_hex_key_rejects_short_or_long() {
        assert!(parse_hex_key(&"aa".repeat(31)).is_none());
        assert!(parse_hex_key(&"aa".repeat(33)).is_none());
        assert!(parse_hex_key(&"zz".repeat(32)).is_none());
        assert!(parse_hex_key(&"ab".repeat(32)).is_some());
    }

    #[test]
    fn webhook_token_verification_is_exact() {
        let (token, hash) = new_webhook_token();
        assert!(verify_webhook_token(&hash, &token));
        assert!(!verify_webhook_token(&hash, "wrong-token"));
        assert!(!verify_webhook_token(&hash, ""));
        assert!(!verify_webhook_token("short", &token));
    }

    #[test]
    fn uuid_v4_has_valid_shape_and_version_bits() {
        let id = new_uuid_v4();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert!(["8", "9", "a", "b"].contains(&&id[19..20]));
    }
}
