//! Dedicated encryption, token hashing, UUID v4 generation, and masking helpers
//! for mobile-money provider credentials.
//!
//! Credentials are encrypted with AES-256-GCM using a dedicated key env var
//! (`LUMIERE_PAYMENT_CREDENTIAL_ENCRYPTION_KEY`) separate from
//! `STDB_CREDENTIAL_ENCRYPTION_KEY`.

use rand::RngCore;
use ring::hmac;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::auth_password::{decrypt_token, encrypt_token, generate_secure_token};
use crate::error::ApiError;

pub const CREDENTIAL_KEY_ENV: &str = "LUMIERE_PAYMENT_CREDENTIAL_ENCRYPTION_KEY";
pub const MOMO_ENABLED_ENV: &str = "LUMIERE_MOMO_ENABLED";
/// Controlled live collection activation flag (PAY-03). Kept OFF by default so
/// sandbox transport can be enabled without exposing live collections prematurely.
pub const MOMO_LIVE_COLLECTION_ENABLED_ENV: &str = "LUMIERE_MOMO_LIVE_COLLECTION_ENABLED";
/// PAY-05: Airtel Money live execution flag — gated OFF by default until separately
/// authorized field tests are recorded.
pub const AIRTEL_LIVE_COLLECTION_ENABLED_ENV: &str = "LUMIERE_AIRTEL_LIVE_COLLECTION_ENABLED";
/// PAY-05: M-Pesa live execution flag — gated OFF by default until separately
/// authorized field tests are recorded.
pub const MPESA_LIVE_COLLECTION_ENABLED_ENV: &str = "LUMIERE_MPESA_LIVE_COLLECTION_ENABLED";
/// PAY-02: Opt-in runtime enablement for `payment-integration-worker` (OFF by default).
pub const PAYMENT_WORKER_ENABLED_ENV: &str = "LUMIERE_PAYMENT_WORKER_ENABLED";
/// PAY-02: Opt-in schema migration flag for `payment-integration-worker --migrate` (OFF by default).
pub const PAYMENT_WORKER_OPT_IN_MIGRATION_ENV: &str = "LUMIERE_PAYMENT_WORKER_OPT_IN_MIGRATION";
/// PAY-04: Live outbound payout execution flag (OFF by default).
pub const PAYMENT_PAYOUTS_LIVE_ENABLED_ENV: &str = "LUMIERE_PAYMENT_PAYOUTS_LIVE_ENABLED";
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

/// Secret payload for Airtel Money Collections Open API (never stored in SpacetimeDB).
#[derive(Clone, Serialize, Deserialize)]
pub struct AirtelMoneySecrets {
    pub client_id: String,
    pub client_secret: String,
}

impl std::fmt::Debug for AirtelMoneySecrets {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AirtelMoneySecrets")
            .field("client_id", &mask_secret(&self.client_id))
            .field("client_secret", &"[REDACTED]")
            .finish()
    }
}

/// Secret payload for M-Pesa Daraja Express STK Push API (never stored in SpacetimeDB).
#[derive(Clone, Serialize, Deserialize)]
pub struct MpesaSecrets {
    pub consumer_key: String,
    pub consumer_secret: String,
    pub passkey: String,
    pub short_code: String,
}

impl std::fmt::Debug for MpesaSecrets {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MpesaSecrets")
            .field("consumer_key", &mask_secret(&self.consumer_key))
            .field("consumer_secret", &"[REDACTED]")
            .field("passkey", &"[REDACTED]")
            .field("short_code", &self.short_code)
            .finish()
    }
}

#[must_use]
pub fn parse_env_flag(raw: Option<&str>) -> bool {
    matches!(
        raw.map(str::trim).map(str::to_ascii_lowercase).as_deref(),
        Some("1" | "true" | "yes")
    )
}

#[must_use]
pub fn is_env_flag_enabled(var: &str) -> bool {
    parse_env_flag(std::env::var(var).ok().as_deref())
}

#[must_use]
pub fn is_momo_enabled() -> bool {
    std::env::var(MOMO_ENABLED_ENV).as_deref() == Ok("1")
}

#[must_use]
pub fn is_momo_live_collection_enabled() -> bool {
    std::env::var(MOMO_LIVE_COLLECTION_ENABLED_ENV).as_deref() == Ok("1")
}

#[must_use]
pub fn is_airtel_live_collection_enabled() -> bool {
    is_env_flag_enabled(AIRTEL_LIVE_COLLECTION_ENABLED_ENV)
}

#[must_use]
pub fn is_mpesa_live_collection_enabled() -> bool {
    is_env_flag_enabled(MPESA_LIVE_COLLECTION_ENABLED_ENV)
}

#[must_use]
pub fn is_payment_worker_enabled() -> bool {
    is_env_flag_enabled(PAYMENT_WORKER_ENABLED_ENV)
}

#[must_use]
pub fn is_payment_worker_opt_in_migration_enabled() -> bool {
    is_env_flag_enabled(PAYMENT_WORKER_OPT_IN_MIGRATION_ENV)
}

#[must_use]
pub fn is_payouts_live_enabled() -> bool {
    is_env_flag_enabled(PAYMENT_PAYOUTS_LIVE_ENABLED_ENV)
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

/// Compute lowercase hex HMAC-SHA256 for callback signature signing/verification.
#[must_use]
pub fn compute_hmac_sha256_hex(secret: &str, payload: &[u8]) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    let tag = hmac::sign(&key, payload);
    hex::encode(tag.as_ref())
}

/// Verify an HMAC-SHA256 signature header (raw hex or `sha256=<hex>`) in constant time.
#[must_use]
pub fn verify_hmac_sha256_signature(
    secret: &str,
    payload: &[u8],
    provided_signature: &str,
) -> bool {
    if secret.trim().is_empty() {
        return false;
    }
    let trimmed = provided_signature.trim();
    let hex_sig = trimmed
        .strip_prefix("sha256=")
        .or_else(|| trimmed.strip_prefix("SHA256="))
        .unwrap_or(trimmed);
    if hex_sig.len() != 64 || !hex_sig.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    let expected = compute_hmac_sha256_hex(secret, payload);
    constant_time_eq_hex(&expected, &hex_sig.to_ascii_lowercase())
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

    #[test]
    fn hmac_sha256_signature_verifies_and_rejects_tampering() {
        let secret = "whsec-test-signing-key";
        let payload = br#"{"referenceId":"ref-1","status":"SUCCESSFUL"}"#;
        let sig = compute_hmac_sha256_hex(secret, payload);
        assert!(verify_hmac_sha256_signature(secret, payload, &sig));
        assert!(verify_hmac_sha256_signature(
            secret,
            payload,
            &format!("sha256={sig}")
        ));
        assert!(!verify_hmac_sha256_signature(
            secret,
            br#"{"referenceId":"ref-1","status":"FAILED"}"#,
            &sig
        ));
        assert!(!verify_hmac_sha256_signature("other-secret", payload, &sig));
        assert!(!verify_hmac_sha256_signature(secret, payload, "not-hex"));
        assert!(!verify_hmac_sha256_signature("", payload, &sig));
    }

    #[test]
    fn redacted_debug_never_leaks_airtel_or_mpesa_secrets() {
        let airtel = AirtelMoneySecrets {
            client_id: "airtel-client-123456".into(),
            client_secret: "ultra-secret-airtel-key".into(),
        };
        let airtel_dbg = format!("{airtel:?}");
        assert!(!airtel_dbg.contains("ultra-secret-airtel-key"));
        assert!(airtel_dbg.contains("[REDACTED]"));

        let mpesa = MpesaSecrets {
            consumer_key: "mpesa-consumer-123456".into(),
            consumer_secret: "ultra-secret-mpesa-consumer".into(),
            passkey: "ultra-secret-passkey".into(),
            short_code: "174379".into(),
        };
        let mpesa_dbg = format!("{mpesa:?}");
        assert!(!mpesa_dbg.contains("ultra-secret-mpesa-consumer"));
        assert!(!mpesa_dbg.contains("ultra-secret-passkey"));
        assert!(mpesa_dbg.contains("[REDACTED]"));
    }
}
