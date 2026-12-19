//! Hardened live HTTPS JWKS cache and refresher for asymmetric OAuth 2.1 JWT
//! verification.
//!
//! Enforces strict HTTPS (no userinfo/query/fragment), `no_proxy()`,
//! `redirect::Policy::none()`, bounded response reads (`<= 64 KiB`), strict
//! `application/json` content-type, asymmetric-only JWK filtering (rejecting
//! symmetric `oct` keys even if returned by the IdP), bounded cache TTL, and
//! bounded minimum refresh intervals to prevent `kid`-miss refresh storms.

use std::{
    collections::{BTreeMap, BTreeSet},
    time::Duration,
};

use jsonwebtoken::{
    jwk::{AlgorithmParameters, Jwk, JwkSet, KeyAlgorithm, PublicKeyUse},
    DecodingKey,
};
use tokio::sync::{Mutex, RwLock};
use url::Url;

use super::{https_url, media_type, oauth::is_valid_identifier};

const MAX_JWKS_RESPONSE_BYTES: usize = 64 * 1024;
const MAX_JWKS_KEYS: usize = 128;
const JWKS_TIMEOUT_SECS: u64 = 10;
const MIN_TTL_SECS: u64 = 1;
const MAX_TTL_SECS: u64 = 3_600;
const MIN_REFRESH_INTERVAL_SECS: u64 = 1;
const MAX_REFRESH_INTERVAL_SECS: u64 = 300;

/// Startup configuration errors for [`CachedJwksClient`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub(in crate::reports) enum JwksConfigError {
    #[error("invalid https jwks url")]
    InvalidUrl,
    #[error("jwks ttl must be between 1s and 3600s")]
    InvalidTtl,
    #[error("jwks min refresh interval must be between 1s and 300s")]
    InvalidRefreshInterval,
    #[error("failed to construct hardened jwks http client")]
    HttpClientBuild,
}

#[derive(Default)]
struct JwksCacheState {
    keys_by_kid: BTreeMap<String, Jwk>,
    last_fetch_unix: Option<i64>,
    last_success_unix: Option<i64>,
}

impl JwksCacheState {
    fn is_fresh(&self, now_unix: i64, ttl_secs: i64) -> bool {
        let Some(last_success) = self.last_success_unix else {
            return false;
        };
        now_unix >= last_success && now_unix.saturating_sub(last_success) < ttl_secs
    }

    fn can_refresh(&self, now_unix: i64, min_refresh_interval_secs: i64) -> bool {
        match self.last_fetch_unix {
            None => true,
            Some(last_fetch) => {
                now_unix < last_fetch
                    || now_unix.saturating_sub(last_fetch) >= min_refresh_interval_secs
            }
        }
    }
}

/// Caching HTTPS JWKS client with bounded TTL, single-flight refresh,
/// anti-storm cooldown on `kid` misses, and asymmetric-only key filtering.
pub(in crate::reports) struct CachedJwksClient {
    jwks_url: Url,
    http: reqwest::Client,
    ttl_secs: i64,
    min_refresh_interval_secs: i64,
    cache: RwLock<JwksCacheState>,
    refresh_gate: Mutex<()>,
}

impl std::fmt::Debug for CachedJwksClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CachedJwksClient")
            .field("jwks_url", &self.jwks_url.as_str())
            .field("ttl_secs", &self.ttl_secs)
            .field("min_refresh_interval_secs", &self.min_refresh_interval_secs)
            .finish_non_exhaustive()
    }
}

impl CachedJwksClient {
    /// Production constructor enforcing a strict HTTPS JWKS URL (no userinfo,
    /// query, or fragment), bounded `ttl` (`1s..=3600s`), bounded
    /// `min_refresh_interval` (`1s..=300s`), `no_proxy()`,
    /// `redirect::Policy::none()`, and a 10 s HTTP timeout.
    #[allow(dead_code)] // Production host constructor; intentionally unmounted until review completes.
    pub(in crate::reports) fn new(
        jwks_url: &str,
        ttl: Duration,
        min_refresh_interval: Duration,
    ) -> Result<Self, JwksConfigError> {
        let url = https_url(jwks_url).ok_or(JwksConfigError::InvalidUrl)?;
        Self::from_validated_url(url, ttl, min_refresh_interval)
    }

    /// Loopback-only constructor for local integration and conformance tests.
    /// Permits `http://127.0.0.1` and `http://[::1]` while preserving all other
    /// URL, transport, size, cooldown, and asymmetric key invariants.
    #[cfg(test)]
    pub(in crate::reports) fn new_for_loopback_test(
        jwks_url: &str,
        ttl: Duration,
        min_refresh_interval: Duration,
    ) -> Result<Self, JwksConfigError> {
        let url = Url::parse(jwks_url).map_err(|_| JwksConfigError::InvalidUrl)?;
        let is_loopback = matches!(url.host_str(), Some("127.0.0.1" | "::1" | "[::1]"));
        if !(url.scheme() == "https" || (url.scheme() == "http" && is_loopback))
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(JwksConfigError::InvalidUrl);
        }
        Self::from_validated_url(url, ttl, min_refresh_interval)
    }

    fn from_validated_url(
        jwks_url: Url,
        ttl: Duration,
        min_refresh_interval: Duration,
    ) -> Result<Self, JwksConfigError> {
        let min_ttl = Duration::from_secs(MIN_TTL_SECS);
        let max_ttl = Duration::from_secs(MAX_TTL_SECS);
        if ttl < min_ttl || ttl > max_ttl {
            return Err(JwksConfigError::InvalidTtl);
        }

        let min_refresh = Duration::from_secs(MIN_REFRESH_INTERVAL_SECS);
        let max_refresh = Duration::from_secs(MAX_REFRESH_INTERVAL_SECS);
        if min_refresh_interval < min_refresh || min_refresh_interval > max_refresh {
            return Err(JwksConfigError::InvalidRefreshInterval);
        }

        let ttl_secs = i64::try_from(ttl.as_secs()).map_err(|_| JwksConfigError::InvalidTtl)?;
        let min_refresh_interval_secs = i64::try_from(min_refresh_interval.as_secs())
            .map_err(|_| JwksConfigError::InvalidRefreshInterval)?;

        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(JWKS_TIMEOUT_SECS))
            .build()
            .map_err(|_| JwksConfigError::HttpClientBuild)?;

        Ok(Self {
            jwks_url,
            http,
            ttl_secs,
            min_refresh_interval_secs,
            cache: RwLock::new(JwksCacheState::default()),
            refresh_gate: Mutex::new(()),
        })
    }

    /// Configured JWKS endpoint URL.
    #[allow(dead_code)] // Host configuration accessor; intentionally unmounted until review completes.
    #[must_use]
    pub(in crate::reports) fn jwks_url(&self) -> &str {
        self.jwks_url.as_str()
    }

    /// Resolve an asymmetric signing [`Jwk`] by `kid` at `now_unix`.
    ///
    /// Returns the cached key when the cache is fresh and contains `kid`. On
    /// cache expiry or `kid` miss, refreshes from the JWKS endpoint at most
    /// once per `min_refresh_interval` and retries lookup once. Never leaks
    /// upstream HTTP errors or raw key material to callers.
    pub(in crate::reports) async fn resolve_key(&self, kid: &str, now_unix: i64) -> Option<Jwk> {
        if now_unix <= 0 || !is_valid_identifier(kid) {
            return None;
        }

        // Fast path: inspect cache without contending on the refresh gate.
        {
            let state = self.cache.read().await;
            if state.is_fresh(now_unix, self.ttl_secs) {
                if let Some(jwk) = state.keys_by_kid.get(kid) {
                    return Some(jwk.clone());
                }
            }
            if !state.can_refresh(now_unix, self.min_refresh_interval_secs) {
                return None;
            }
        }

        // Single-flight refresh path. Never hold the cache lock across HTTP I/O.
        let _refresh_guard = self.refresh_gate.lock().await;
        {
            let state = self.cache.read().await;
            if state.is_fresh(now_unix, self.ttl_secs) {
                if let Some(jwk) = state.keys_by_kid.get(kid) {
                    return Some(jwk.clone());
                }
            }
            if !state.can_refresh(now_unix, self.min_refresh_interval_secs) {
                return None;
            }
        }

        let fetched = self.fetch_jwks().await;
        let mut state = self.cache.write().await;
        state.last_fetch_unix = Some(now_unix);
        match fetched {
            Some(keys) => {
                state.keys_by_kid = keys;
                state.last_success_unix = Some(now_unix);
                state.keys_by_kid.get(kid).cloned()
            }
            None => None,
        }
    }

    async fn fetch_jwks(&self) -> Option<BTreeMap<String, Jwk>> {
        let mut response = self
            .http
            .get(self.jwks_url.clone())
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await
            .ok()?;

        if response.status() != reqwest::StatusCode::OK {
            return None;
        }

        let content_type_ok = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|ct| media_type(ct, "application/json"));
        if !content_type_ok {
            return None;
        }

        if response
            .content_length()
            .is_some_and(|len| len > MAX_JWKS_RESPONSE_BYTES as u64)
        {
            return None;
        }

        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if chunk.len() > MAX_JWKS_RESPONSE_BYTES.saturating_sub(bytes.len()) {
                return None;
            }
            bytes.extend_from_slice(&chunk);
        }

        let jwk_set: JwkSet = serde_json::from_slice(&bytes).ok()?;
        filter_asymmetric_keys(jwk_set)
    }
}

fn filter_asymmetric_keys(jwk_set: JwkSet) -> Option<BTreeMap<String, Jwk>> {
    if jwk_set.keys.len() > MAX_JWKS_KEYS {
        return None;
    }

    let mut keys_by_kid: BTreeMap<String, Jwk> = BTreeMap::new();
    let mut ambiguous_kids: BTreeSet<String> = BTreeSet::new();

    for jwk in jwk_set.keys {
        let Some(kid) = jwk.common.key_id.as_deref() else {
            continue;
        };
        if !is_valid_identifier(kid) {
            continue;
        }
        if !is_allowed_asymmetric_jwk(&jwk) {
            if keys_by_kid.remove(kid).is_some() {
                ambiguous_kids.insert(kid.to_owned());
            }
            continue;
        }
        if ambiguous_kids.contains(kid) {
            continue;
        }
        if keys_by_kid.contains_key(kid) {
            keys_by_kid.remove(kid);
            ambiguous_kids.insert(kid.to_owned());
            continue;
        }
        keys_by_kid.insert(kid.to_owned(), jwk);
    }

    Some(keys_by_kid)
}

pub(super) fn is_allowed_asymmetric_jwk(jwk: &Jwk) -> bool {
    let asymmetric_kty = matches!(
        jwk.algorithm,
        AlgorithmParameters::RSA(_)
            | AlgorithmParameters::EllipticCurve(_)
            | AlgorithmParameters::OctetKeyPair(_)
    );
    if !asymmetric_kty {
        return false;
    }
    if jwk.common.x509_url.is_some() {
        return false;
    }
    if let Some(ref public_use) = jwk.common.public_key_use {
        if *public_use != PublicKeyUse::Signature {
            return false;
        }
    }
    if let Some(key_alg) = jwk.common.key_algorithm {
        if !is_asymmetric_key_algorithm(key_alg) {
            return false;
        }
    }
    DecodingKey::from_jwk(jwk).is_ok()
}

fn is_asymmetric_key_algorithm(alg: KeyAlgorithm) -> bool {
    matches!(
        alg,
        KeyAlgorithm::RS256
            | KeyAlgorithm::RS384
            | KeyAlgorithm::RS512
            | KeyAlgorithm::PS256
            | KeyAlgorithm::PS384
            | KeyAlgorithm::PS512
            | KeyAlgorithm::ES256
            | KeyAlgorithm::ES384
            | KeyAlgorithm::EdDSA
    )
}
