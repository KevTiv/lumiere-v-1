//! OAuth 2.0 PKCE, state nonce validation, AES-256-GCM token encryption/rotation,
//! and provider revocation endpoints for Google Calendar and Microsoft 365.
//!
//! Apple iCloud Calendar uses CalDAV + app-specific password (see `icloud_caldav.rs`)
//! and is intentionally excluded from `OAuthProvider`.

use crate::{
    auth_password::{decrypt_token, encrypt_token},
    error::ApiError,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Duration, Utc};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fmt;
use url::Url;

pub const STATE_TTL_MINUTES: i64 = 10;

/// Supported external calendar providers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CalendarProvider {
    Google,
    Microsoft,
    Icloud,
}

impl CalendarProvider {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Google => "google",
            Self::Microsoft => "microsoft",
            Self::Icloud => "icloud",
        }
    }

    pub fn supports_oauth(self) -> bool {
        matches!(self, Self::Google | Self::Microsoft)
    }
}

/// Providers that support standards-compliant OAuth 2.0 PKCE.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OAuthProvider {
    Google,
    Microsoft,
}

impl OAuthProvider {
    pub fn as_provider(self) -> CalendarProvider {
        match self {
            Self::Google => CalendarProvider::Google,
            Self::Microsoft => CalendarProvider::Microsoft,
        }
    }

    pub fn as_str(self) -> &'static str {
        self.as_provider().as_str()
    }

    pub fn default_scopes(self) -> &'static str {
        match self {
            Self::Google => {
                "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly"
            }
            Self::Microsoft => "offline_access Calendars.ReadWrite",
        }
    }
}

impl TryFrom<CalendarProvider> for OAuthProvider {
    type Error = ApiError;

    fn try_from(value: CalendarProvider) -> Result<Self, Self::Error> {
        match value {
            CalendarProvider::Google => Ok(Self::Google),
            CalendarProvider::Microsoft => Ok(Self::Microsoft),
            CalendarProvider::Icloud => Err(ApiError::BadRequest(
                "iCloud Calendar uses CalDAV with an app-specific password, not OAuth".into(),
            )),
        }
    }
}

/// RFC 7636 PKCE verifier + S256 challenge pair.
#[derive(Clone, PartialEq, Eq)]
pub struct PkcePair {
    verifier: String,
    pub challenge: String,
    pub method: &'static str,
}

impl PkcePair {
    pub fn generate() -> Self {
        let mut bytes = [0u8; 48];
        rand::thread_rng().fill_bytes(&mut bytes);
        let verifier = URL_SAFE_NO_PAD.encode(bytes);
        let challenge = pkce_s256_challenge(&verifier);
        Self {
            verifier,
            challenge,
            method: "S256",
        }
    }

    pub fn verifier(&self) -> &str {
        &self.verifier
    }
}

impl fmt::Debug for PkcePair {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PkcePair")
            .field("verifier", &"[REDACTED]")
            .field("challenge", &self.challenge)
            .field("method", &self.method)
            .finish()
    }
}

/// Computes an RFC 7636 S256 code challenge for a PKCE code verifier.
pub fn pkce_s256_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

/// Constant-time verification that `verifier` matches `challenge`.
pub fn verify_pkce_verifier(verifier: &str, expected_challenge: &str) -> bool {
    if verifier.len() < 43 || verifier.len() > 128 {
        return false;
    }
    let computed = pkce_s256_challenge(verifier);
    constant_time_eq(computed.as_bytes(), expected_challenge.as_bytes())
}

/// Cryptographically random single-use OAuth state nonce (256-bit).
pub fn generate_state_nonce() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter()
        .zip(b.iter())
        .fold(0u8, |acc, (x, y)| acc | (x ^ y))
        == 0
}

/// OAuth client configuration for a provider.
#[derive(Clone)]
pub struct OAuthClientConfig {
    pub provider: OAuthProvider,
    pub client_id: String,
    client_secret: Option<String>,
    pub tenant_id: String,
    pub auth_endpoint: String,
    pub token_endpoint: String,
    pub revoke_endpoint: String,
}

impl fmt::Debug for OAuthClientConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OAuthClientConfig")
            .field("provider", &self.provider)
            .field("client_id", &self.client_id)
            .field(
                "client_secret",
                &self.client_secret.as_ref().map(|_| "[REDACTED]"),
            )
            .field("tenant_id", &self.tenant_id)
            .field("auth_endpoint", &self.auth_endpoint)
            .field("token_endpoint", &self.token_endpoint)
            .field("revoke_endpoint", &self.revoke_endpoint)
            .finish()
    }
}

impl OAuthClientConfig {
    pub fn google(
        client_id: impl Into<String>,
        client_secret: Option<String>,
    ) -> Result<Self, ApiError> {
        let client_id = client_id.into();
        if client_id.trim().is_empty() {
            return Err(ApiError::BadRequest(
                "Missing Google OAuth client_id".into(),
            ));
        }
        Ok(Self {
            provider: OAuthProvider::Google,
            client_id,
            client_secret,
            tenant_id: String::new(),
            auth_endpoint: "https://accounts.google.com/o/oauth2/v2/auth".into(),
            token_endpoint: "https://oauth2.googleapis.com/token".into(),
            revoke_endpoint: "https://oauth2.googleapis.com/revoke".into(),
        })
    }

    pub fn microsoft(
        client_id: impl Into<String>,
        client_secret: Option<String>,
        tenant_id: Option<String>,
    ) -> Result<Self, ApiError> {
        let client_id = client_id.into();
        if client_id.trim().is_empty() {
            return Err(ApiError::BadRequest(
                "Missing Microsoft OAuth client_id".into(),
            ));
        }
        let tenant = tenant_id
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| "common".into());
        if !tenant
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err(ApiError::BadRequest("Invalid Microsoft tenant_id".into()));
        }
        Ok(Self {
            provider: OAuthProvider::Microsoft,
            client_id,
            client_secret,
            auth_endpoint: format!(
                "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize"
            ),
            token_endpoint: format!("https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token"),
            revoke_endpoint: "https://graph.microsoft.com/v1.0/me/revokeSignInSessions".into(),
            tenant_id: tenant,
        })
    }

    /// Loads provider OAuth client configuration from environment variables.
    pub fn from_env(provider: OAuthProvider) -> Result<Self, ApiError> {
        match provider {
            OAuthProvider::Google => {
                let client_id = std::env::var("LUMIERE_GOOGLE_CALENDAR_CLIENT_ID")
                    .ok()
                    .filter(|v| !v.trim().is_empty())
                    .ok_or_else(|| {
                        ApiError::Unavailable("Google Calendar OAuth is not configured".into())
                    })?;
                let client_secret = std::env::var("LUMIERE_GOOGLE_CALENDAR_CLIENT_SECRET")
                    .ok()
                    .filter(|v| !v.trim().is_empty());
                Self::google(client_id, client_secret)
            }
            OAuthProvider::Microsoft => {
                let client_id = std::env::var("LUMIERE_MICROSOFT_CALENDAR_CLIENT_ID")
                    .ok()
                    .filter(|v| !v.trim().is_empty())
                    .ok_or_else(|| {
                        ApiError::Unavailable("Microsoft Calendar OAuth is not configured".into())
                    })?;
                let client_secret = std::env::var("LUMIERE_MICROSOFT_CALENDAR_CLIENT_SECRET")
                    .ok()
                    .filter(|v| !v.trim().is_empty());
                let tenant_id = std::env::var("LUMIERE_MICROSOFT_CALENDAR_TENANT_ID")
                    .ok()
                    .filter(|v| !v.trim().is_empty());
                Self::microsoft(client_id, client_secret, tenant_id)
            }
        }
    }

    pub fn client_secret(&self) -> Option<&str> {
        self.client_secret.as_deref()
    }
}

/// Validates that an OAuth redirect URI is HTTPS (or loopback HTTP for local development)
/// with no credentials or fragments.
pub fn validate_redirect_uri(raw: &str) -> Result<Url, ApiError> {
    let url =
        Url::parse(raw).map_err(|_| ApiError::BadRequest("Invalid OAuth redirect URI".into()))?;
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "::1"));
    if (url.scheme() != "https" && !(url.scheme() == "http" && loopback))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(ApiError::BadRequest(
            "Unsupported OAuth redirect URI".into(),
        ));
    }
    Ok(url)
}

/// Builds a provider OAuth 2.0 PKCE authorization URL.
pub fn build_authorization_url(
    config: &OAuthClientConfig,
    redirect_uri: &str,
    state_nonce: &str,
    pkce: &PkcePair,
) -> Result<String, ApiError> {
    let validated_redirect = validate_redirect_uri(redirect_uri)?;
    if state_nonce.len() < 16 {
        return Err(ApiError::BadRequest("OAuth state nonce too short".into()));
    }
    let mut url = Url::parse(&config.auth_endpoint)
        .map_err(|_| ApiError::Internal("Invalid OAuth authorization endpoint".into()))?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("response_type", "code");
        query.append_pair("client_id", &config.client_id);
        query.append_pair("redirect_uri", validated_redirect.as_str());
        query.append_pair("scope", config.provider.default_scopes());
        query.append_pair("state", state_nonce);
        query.append_pair("code_challenge", &pkce.challenge);
        query.append_pair("code_challenge_method", pkce.method);
        match config.provider {
            OAuthProvider::Google => {
                query.append_pair("access_type", "offline");
                query.append_pair("prompt", "consent");
                query.append_pair("include_granted_scopes", "true");
            }
            OAuthProvider::Microsoft => {
                query.append_pair("response_mode", "query");
                query.append_pair("prompt", "select_account");
            }
        }
    }
    Ok(url.into())
}

/// Single-use OAuth state record bound to actor, org, company, provider, and redirect URI.
#[derive(Clone)]
pub struct PendingOAuthState {
    pub state_nonce: String,
    pub organization_id: String,
    pub company_id: String,
    pub actor_id: String,
    pub provider: OAuthProvider,
    pub pkce_verifier_enc: String,
    pub redirect_uri: String,
    pub expires_at: DateTime<Utc>,
    pub consumed_at: Option<DateTime<Utc>>,
}

impl fmt::Debug for PendingOAuthState {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PendingOAuthState")
            .field("organization_id", &self.organization_id)
            .field("company_id", &self.company_id)
            .field("actor_id", &self.actor_id)
            .field("provider", &self.provider)
            .field("pkce_verifier_enc", &"[ENCRYPTED]")
            .field("expires_at", &self.expires_at)
            .field("consumed", &self.consumed_at.is_some())
            .finish()
    }
}

impl PendingOAuthState {
    pub fn create(
        key: &[u8; 32],
        organization_id: String,
        company_id: String,
        actor_id: String,
        provider: OAuthProvider,
        redirect_uri: String,
        pkce: &PkcePair,
        now: DateTime<Utc>,
    ) -> Result<Self, ApiError> {
        let validated = validate_redirect_uri(&redirect_uri)?;
        let pkce_verifier_enc = encrypt_token(key, pkce.verifier())?;
        Ok(Self {
            state_nonce: generate_state_nonce(),
            organization_id,
            company_id,
            actor_id,
            provider,
            pkce_verifier_enc,
            redirect_uri: validated.into(),
            expires_at: now + Duration::minutes(STATE_TTL_MINUTES),
            consumed_at: None,
        })
    }

    /// Validates scope binding, expiry, replay protection, and decrypts the PKCE verifier.
    pub fn verify_and_consume(
        &mut self,
        key: &[u8; 32],
        organization_id: &str,
        company_id: &str,
        actor_id: &str,
        provider: OAuthProvider,
        presented_state: &str,
        redirect_uri: &str,
        now: DateTime<Utc>,
    ) -> Result<String, ApiError> {
        if self.consumed_at.is_some() {
            return Err(ApiError::Conflict("OAuth state already consumed".into()));
        }
        if now > self.expires_at {
            return Err(ApiError::BadRequest("OAuth state expired".into()));
        }
        if !constant_time_eq(self.state_nonce.as_bytes(), presented_state.as_bytes())
            || self.organization_id != organization_id
            || self.company_id != company_id
            || self.actor_id != actor_id
            || self.provider != provider
            || self.redirect_uri != redirect_uri
        {
            return Err(ApiError::Forbidden("OAuth state mismatch".into()));
        }
        let verifier =
            decrypt_token(key, &self.pkce_verifier_enc).map_err(|_| ApiError::Unauthorized)?;
        self.consumed_at = Some(now);
        Ok(verifier)
    }
}

/// Encrypted-at-rest OAuth 2.0 token bundle with rotation metadata.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OAuthTokenBundle {
    pub provider: OAuthProvider,
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at: DateTime<Utc>,
    pub scope: String,
    pub token_version: u64,
    pub calendar_id: String,
    pub tenant_id: Option<String>,
    pub account_label: String,
}

impl fmt::Debug for OAuthTokenBundle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OAuthTokenBundle")
            .field("provider", &self.provider)
            .field("access_token", &"[REDACTED]")
            .field("refresh_token", &"[REDACTED]")
            .field("expires_at", &self.expires_at)
            .field("token_version", &self.token_version)
            .field("calendar_id", &self.calendar_id)
            .field("tenant_id", &self.tenant_id)
            .field("account_label", &self.account_label)
            .finish()
    }
}

impl OAuthTokenBundle {
    pub fn encrypt(&self, key: &[u8; 32]) -> Result<String, ApiError> {
        let payload = serde_json::to_string(self).map_err(ApiError::internal)?;
        encrypt_token(key, &payload)
    }

    pub fn decrypt(key: &[u8; 32], ciphertext: &str) -> Result<Self, ApiError> {
        let plain = decrypt_token(key, ciphertext).map_err(|_| ApiError::Unauthorized)?;
        serde_json::from_str(&plain).map_err(|_| ApiError::Unauthorized)
    }

    /// Applies rotated tokens from an OAuth refresh response, incrementing `token_version`
    /// and re-encrypting with a fresh AES-GCM nonce.
    pub fn rotate(
        &self,
        new_access_token: String,
        new_refresh_token: Option<String>,
        expires_in_secs: i64,
        now: DateTime<Utc>,
    ) -> Result<Self, ApiError> {
        if new_access_token.trim().is_empty() {
            return Err(ApiError::BadRequest("Empty rotated access token".into()));
        }
        let refresh_token = match new_refresh_token {
            Some(rt) if !rt.trim().is_empty() => rt,
            _ => self.refresh_token.clone(),
        };
        let ttl = expires_in_secs.clamp(60, 86_400 * 7);
        Ok(Self {
            provider: self.provider,
            access_token: new_access_token,
            refresh_token,
            expires_at: now + Duration::seconds(ttl),
            scope: self.scope.clone(),
            token_version: self.token_version.saturating_add(1),
            calendar_id: self.calendar_id.clone(),
            tenant_id: self.tenant_id.clone(),
            account_label: self.account_label.clone(),
        })
    }
}

/// Token response returned by Google or Microsoft OAuth 2.0 token endpoints.
#[derive(Clone, Deserialize)]
pub struct OAuthTokenResponse {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default = "default_expires_in")]
    pub expires_in: i64,
    #[serde(default)]
    pub scope: Option<String>,
}

fn default_expires_in() -> i64 {
    3600
}

impl fmt::Debug for OAuthTokenResponse {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OAuthTokenResponse")
            .field("access_token", &"[REDACTED]")
            .field(
                "refresh_token",
                &self.refresh_token.as_ref().map(|_| "[REDACTED]"),
            )
            .field("expires_in", &self.expires_in)
            .finish()
    }
}

/// Builds URL-encoded form parameters for an authorization code + PKCE exchange.
pub fn build_code_exchange_form(
    config: &OAuthClientConfig,
    code: &str,
    redirect_uri: &str,
    code_verifier: &str,
) -> Result<Vec<(String, String)>, ApiError> {
    if code.trim().is_empty() || code_verifier.len() < 43 {
        return Err(ApiError::BadRequest(
            "Invalid OAuth authorization code or PKCE verifier".into(),
        ));
    }
    let validated_redirect = validate_redirect_uri(redirect_uri)?;
    let mut form = vec![
        ("grant_type".into(), "authorization_code".into()),
        ("client_id".into(), config.client_id.clone()),
        ("code".into(), code.to_owned()),
        ("redirect_uri".into(), validated_redirect.into()),
        ("code_verifier".into(), code_verifier.to_owned()),
    ];
    if let Some(secret) = config.client_secret() {
        form.push(("client_secret".into(), secret.to_owned()));
    }
    Ok(form)
}

/// Builds URL-encoded form parameters for refresh token rotation.
pub fn build_refresh_form(
    config: &OAuthClientConfig,
    refresh_token: &str,
) -> Result<Vec<(String, String)>, ApiError> {
    if refresh_token.trim().is_empty() {
        return Err(ApiError::Unauthorized);
    }
    let mut form = vec![
        ("grant_type".into(), "refresh_token".into()),
        ("client_id".into(), config.client_id.clone()),
        ("refresh_token".into(), refresh_token.to_owned()),
    ];
    if let Some(secret) = config.client_secret() {
        form.push(("client_secret".into(), secret.to_owned()));
    }
    Ok(form)
}

/// Exchanges an OAuth 2.0 authorization code + PKCE verifier for tokens.
pub async fn exchange_code_for_tokens(
    http: &reqwest::Client,
    config: &OAuthClientConfig,
    code: &str,
    redirect_uri: &str,
    code_verifier: &str,
) -> Result<OAuthTokenResponse, ApiError> {
    let form = build_code_exchange_form(config, code, redirect_uri, code_verifier)?;
    let resp = http
        .post(&config.token_endpoint)
        .form(&form)
        .send()
        .await
        .map_err(|_| ApiError::Unavailable("OAuth token exchange unavailable".into()))?;
    if !resp.status().is_success() {
        return Err(ApiError::Unauthorized);
    }
    resp.json::<OAuthTokenResponse>()
        .await
        .map_err(|_| ApiError::Unavailable("Invalid OAuth token response".into()))
}

/// Rotates an OAuth 2.0 access/refresh token pair via the provider token endpoint.
pub async fn refresh_oauth_tokens(
    http: &reqwest::Client,
    config: &OAuthClientConfig,
    bundle: &OAuthTokenBundle,
    now: DateTime<Utc>,
) -> Result<OAuthTokenBundle, ApiError> {
    let form = build_refresh_form(config, &bundle.refresh_token)?;
    let resp = http
        .post(&config.token_endpoint)
        .form(&form)
        .send()
        .await
        .map_err(|_| ApiError::Unavailable("OAuth token refresh unavailable".into()))?;
    if !resp.status().is_success() {
        return Err(ApiError::Unauthorized);
    }
    let token_resp = resp
        .json::<OAuthTokenResponse>()
        .await
        .map_err(|_| ApiError::Unavailable("Invalid OAuth refresh response".into()))?;
    bundle.rotate(
        token_resp.access_token,
        token_resp.refresh_token,
        token_resp.expires_in,
        now,
    )
}

/// Result of attempting provider-side credential revocation.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RevocationReport {
    pub provider: CalendarProvider,
    pub remote_revoked: bool,
    pub credentials_purged: bool,
}

/// Calls the provider's revocation endpoint (Google RFC 7009 `/revoke` or Microsoft Graph
/// `revokeSignInSessions`). Even if the remote endpoint fails transiently, callers must
/// still purge local encrypted credentials and mark the connection `revoked`.
pub async fn revoke_oauth_provider_tokens(
    http: &reqwest::Client,
    config: &OAuthClientConfig,
    bundle: &OAuthTokenBundle,
) -> RevocationReport {
    let remote_revoked = match config.provider {
        OAuthProvider::Google => {
            let token_to_revoke = if !bundle.refresh_token.is_empty() {
                bundle.refresh_token.as_str()
            } else {
                bundle.access_token.as_str()
            };
            match http
                .post(&config.revoke_endpoint)
                .form(&[("token", token_to_revoke)])
                .send()
                .await
            {
                Ok(resp) => resp.status().is_success() || resp.status().as_u16() == 400,
                Err(_) => false,
            }
        }
        OAuthProvider::Microsoft => {
            match http
                .post(&config.revoke_endpoint)
                .bearer_auth(&bundle.access_token)
                .header(reqwest::header::CONTENT_LENGTH, "0")
                .send()
                .await
            {
                Ok(resp) => resp.status().is_success(),
                Err(_) => false,
            }
        }
    };
    RevocationReport {
        provider: config.provider.as_provider(),
        remote_revoked,
        credentials_purged: true,
    }
}

/// Resolves the 32-byte AES-256-GCM encryption key for calendar connector credentials.
pub fn resolve_credential_key(state_stdb_key: Option<&[u8; 32]>) -> Result<[u8; 32], ApiError> {
    for var in [
        "LUMIERE_CALENDAR_CREDENTIAL_KEY",
        "LUMIERE_CALENDAR_DELEGATION_KEY",
    ] {
        if let Ok(encoded) = std::env::var(var) {
            if let Ok(bytes) = hex::decode(encoded.trim()) {
                if let Ok(key) = <[u8; 32]>::try_from(bytes) {
                    if key != [0u8; 32] {
                        return Ok(key);
                    }
                }
            }
        }
    }
    if let Some(key) = state_stdb_key {
        if *key != [0u8; 32] {
            return Ok(*key);
        }
    }
    Err(ApiError::Unavailable(
        "Calendar credential encryption key is not configured".into(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_s256_pair_verifies_and_redacts_verifier_in_debug() {
        let pair = PkcePair::generate();
        assert_eq!(pair.method, "S256");
        assert!(pair.verifier().len() >= 43);
        assert!(verify_pkce_verifier(pair.verifier(), &pair.challenge));
        assert!(!verify_pkce_verifier(
            "wrong-verifier-value-that-is-definitely-43-chars-long",
            &pair.challenge
        ));
        let debug = format!("{pair:?}");
        assert!(!debug.contains(pair.verifier()));
        assert!(debug.contains("[REDACTED]"));
    }

    #[test]
    fn google_and_microsoft_authorization_urls_include_pkce_and_state() {
        let pkce = PkcePair::generate();
        let state = generate_state_nonce();
        let google = OAuthClientConfig::google("g-client", Some("g-secret".into())).unwrap();
        let g_url = build_authorization_url(
            &google,
            "https://erp.example.test/api/calendar/connectors/oauth/callback",
            &state,
            &pkce,
        )
        .unwrap();
        assert!(g_url.starts_with("https://accounts.google.com/o/oauth2/v2/auth?"));
        assert!(g_url.contains("code_challenge_method=S256"));
        assert!(g_url.contains("access_type=offline"));
        assert!(g_url.contains(&format!("state={state}")));
        assert!(!g_url.contains("g-secret"));

        let ms = OAuthClientConfig::microsoft(
            "m-client",
            Some("m-secret".into()),
            Some("organizations".into()),
        )
        .unwrap();
        let m_url = build_authorization_url(
            &ms,
            "https://erp.example.test/api/calendar/connectors/oauth/callback",
            &state,
            &pkce,
        )
        .unwrap();
        assert!(m_url
            .starts_with("https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize?"));
        assert!(m_url.contains("code_challenge_method=S256"));
        assert!(m_url.contains("Calendars.ReadWrite"));
        assert!(!m_url.contains("m-secret"));
    }

    #[test]
    fn icloud_rejects_oauth_conversion() {
        assert!(!CalendarProvider::Icloud.supports_oauth());
        assert!(OAuthProvider::try_from(CalendarProvider::Icloud).is_err());
    }

    #[test]
    fn oauth_state_is_single_use_scope_bound_and_expires() {
        let key = [7u8; 32];
        let now = Utc::now();
        let pkce = PkcePair::generate();
        let redirect = "https://erp.example.test/api/calendar/connectors/oauth/callback";
        let mut pending = PendingOAuthState::create(
            &key,
            "1".into(),
            "2".into(),
            "aa".repeat(32),
            OAuthProvider::Google,
            redirect.into(),
            &pkce,
            now,
        )
        .unwrap();
        let nonce = pending.state_nonce.clone();

        // Wrong actor/provider/company rejected without consuming state.
        assert!(pending
            .verify_and_consume(
                &key,
                "1",
                "2",
                &"bb".repeat(32),
                OAuthProvider::Google,
                &nonce,
                redirect,
                now
            )
            .is_err());
        assert!(pending
            .verify_and_consume(
                &key,
                "1",
                "2",
                &"aa".repeat(32),
                OAuthProvider::Microsoft,
                &nonce,
                redirect,
                now
            )
            .is_err());
        assert!(pending
            .verify_and_consume(
                &key,
                "1",
                "2",
                &"aa".repeat(32),
                OAuthProvider::Google,
                &nonce,
                redirect,
                now + Duration::minutes(11)
            )
            .is_err());

        // Exact match succeeds once and returns original verifier.
        let verifier = pending
            .verify_and_consume(
                &key,
                "1",
                "2",
                &"aa".repeat(32),
                OAuthProvider::Google,
                &nonce,
                redirect,
                now + Duration::minutes(1),
            )
            .unwrap();
        assert_eq!(verifier, pkce.verifier());

        // Replay is rejected.
        assert!(pending
            .verify_and_consume(
                &key,
                "1",
                "2",
                &"aa".repeat(32),
                OAuthProvider::Google,
                &nonce,
                redirect,
                now + Duration::minutes(2)
            )
            .is_err());
    }

    #[test]
    fn token_bundle_encrypts_rotates_and_never_logs_secrets() {
        let key = [9u8; 32];
        let now = Utc::now();
        let bundle = OAuthTokenBundle {
            provider: OAuthProvider::Microsoft,
            access_token: "secret-access-v1".into(),
            refresh_token: "secret-refresh-v1".into(),
            expires_at: now + Duration::hours(1),
            scope: OAuthProvider::Microsoft.default_scopes().into(),
            token_version: 1,
            calendar_id: "primary".into(),
            tenant_id: Some("common".into()),
            account_label: "alice@example.test".into(),
        };
        let debug = format!("{bundle:?}");
        assert!(!debug.contains("secret-access-v1"));
        assert!(!debug.contains("secret-refresh-v1"));

        let enc1 = bundle.encrypt(&key).unwrap();
        assert!(!enc1.contains("secret-access-v1"));
        let dec = OAuthTokenBundle::decrypt(&key, &enc1).unwrap();
        assert_eq!(dec, bundle);
        assert!(OAuthTokenBundle::decrypt(&[10u8; 32], &enc1).is_err());

        let rotated = bundle
            .rotate(
                "secret-access-v2".into(),
                Some("secret-refresh-v2".into()),
                3600,
                now,
            )
            .unwrap();
        assert_eq!(rotated.token_version, 2);
        assert_eq!(rotated.access_token, "secret-access-v2");
        assert_eq!(rotated.refresh_token, "secret-refresh-v2");
        let enc2 = rotated.encrypt(&key).unwrap();
        assert_ne!(enc1, enc2);

        // Refresh without a new refresh token preserves existing refresh token.
        let rotated_same_rt = rotated
            .rotate("secret-access-v3".into(), None, 3600, now)
            .unwrap();
        assert_eq!(rotated_same_rt.token_version, 3);
        assert_eq!(rotated_same_rt.refresh_token, "secret-refresh-v2");
    }
}
