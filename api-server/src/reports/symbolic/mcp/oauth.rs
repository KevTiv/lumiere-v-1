//! OAuth 2.1 token verification (RFC 7662 introspection, pinned asymmetric JWT,
//! and live cached HTTPS JWKS) with server-side subject-to-canonical-actor
//! mapping and deployment cohesion validation.
//!
//! No fallback to browser sessions, WorkOS cookies, ERP tokens, or report
//! writer tokens. All verification failures are opaque to remote callers.

use std::{
    collections::{BTreeMap, BTreeSet},
    future::Future,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use jsonwebtoken::{
    decode, decode_header,
    jwk::{Jwk, JwkSet, KeyAlgorithm},
    Algorithm, DecodingKey, Validation,
};
use lumiere_policy_core::tenant_privacy::recipient::RecipientScope;
use serde::Deserialize;
use url::Url;

use super::{
    https_url,
    jwks::{is_allowed_asymmetric_jwk, CachedJwksClient},
    media_type, Endpoint, TokenVerifier, VerifiedToken, REQUIRED_SCOPE,
};
use crate::reports::symbolic::lifecycle::{
    IntakeCredentialError, IntakePrincipal, NativeIntakeHost,
};

const MAX_BEARER_BYTES: usize = 16 * 1024;
const MAX_INTROSPECTION_RESPONSE_BYTES: usize = 64 * 1024;
const MAX_SUBJECT_DIRECTORY_BYTES: usize = 256 * 1024;
const SUBJECT_DIRECTORY_SCHEMA_VERSION: u32 = 1;
const MAX_CLAIM_LEN: usize = 512;
const MAX_ALLOWED_CLOCK_SKEW_SECS: i64 = 30;
const INTROSPECTION_TIMEOUT_SECS: u64 = 10;

/// Opaque authorization rejection surfaced to the MCP HTTP boundary.
/// Never carries IdP diagnostics, claim values, or internal identifiers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::reports) enum OAuthRejection {
    Unauthorized,
    InsufficientScope,
}

/// Configuration errors surfaced only at server startup / host wiring time.
#[allow(dead_code)] // Config error variants for host wiring once MCP intake is mounted.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub(in crate::reports) enum OAuthConfigError {
    #[error("invalid https url")]
    InvalidUrl,
    #[error("invalid https origin")]
    InvalidOrigin,
    #[error("invalid oauth client credential")]
    InvalidCredential,
    #[error("forbidden or unsupported jwt algorithm")]
    UnsupportedAlgorithm,
    #[error("invalid clock skew configuration")]
    InvalidClockSkew,
    #[error("invalid subject mapping entry")]
    InvalidSubjectMapping,
    #[error("invalid or oversized subject directory json")]
    InvalidSubjectDirectory,
    #[error("duplicate subject mapping entry")]
    DuplicateSubjectMapping,
    #[error("subject directory must contain at least one verified entry")]
    EmptySubjectDirectory,
    #[error("subject directory issuer does not match endpoint issuer")]
    IssuerMismatch,
    #[error("subject directory organization does not match intake principal")]
    OrganizationMismatch,
    #[error("failed to construct hardened http client")]
    HttpClientBuild,
}

/// Canonical 64-character lowercase hexadecimal SpacetimeDB actor identity.
#[must_use]
pub(in crate::reports) fn is_canonical_actor_identity(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        && !value.bytes().all(|byte| byte == b'0')
}

/// Validates non-empty bounded ASCII graphic identifiers without wildcards.
#[must_use]
pub(in crate::reports) fn is_valid_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_CLAIM_LEN
        && value
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && byte != b'*')
}

/// Server-side binding from an external OAuth `(issuer, sub, client_id)` tuple
/// to a canonical Lumière actor identity and target delegation scope.
/// Never constructed from client-supplied request body fields.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::reports) struct MappedSubject {
    pub organization_id: u64,
    pub company_id: u64,
    pub endpoint_id: String,
    pub actor_identity: String,
    /// Optional grant revision pinned on the server-side binding. When `Some`,
    /// the resolved live native grant must match this exact revision.
    pub expected_grant_revision: Option<u64>,
}

impl MappedSubject {
    #[must_use]
    pub(in crate::reports) fn is_valid(&self) -> bool {
        self.organization_id > 0
            && self.company_id > 0
            && is_valid_identifier(&self.endpoint_id)
            && is_canonical_actor_identity(&self.actor_identity)
            && self.expected_grant_revision.is_none_or(|rev| rev > 0)
    }
}

/// Trusted server-side subject mapping interface.
pub(in crate::reports) trait SubjectMapper: Sync {
    fn map_subject(
        &self,
        issuer: &str,
        subject: &str,
        client_id: &str,
    ) -> impl Future<Output = Option<MappedSubject>> + Send;
}

/// Deterministic server-side mapping keyed strictly by `(issuer, subject, client_id)`.
#[derive(Clone, Debug, Default)]
pub(in crate::reports) struct StaticSubjectMapper {
    entries: BTreeMap<(String, String, String), MappedSubject>,
}

impl StaticSubjectMapper {
    pub(in crate::reports) fn new() -> Self {
        Self::default()
    }

    /// Register a verified server-side mapping from `(issuer, external_subject, client_id)`
    /// to a canonical Lumière actor identity and delegation target.
    pub(in crate::reports) fn insert(
        &mut self,
        issuer: impl Into<String>,
        external_subject: impl Into<String>,
        client_id: impl Into<String>,
        mapped: MappedSubject,
    ) -> Result<(), OAuthConfigError> {
        let issuer = issuer.into();
        let external_subject = external_subject.into();
        let client_id = client_id.into();
        if https_url(&issuer).is_none()
            || !is_valid_identifier(&external_subject)
            || !is_valid_identifier(&client_id)
            || !mapped.is_valid()
        {
            return Err(OAuthConfigError::InvalidSubjectMapping);
        }
        self.entries
            .insert((issuer, external_subject, client_id), mapped);
        Ok(())
    }
}

impl SubjectMapper for StaticSubjectMapper {
    async fn map_subject(
        &self,
        issuer: &str,
        subject: &str,
        client_id: &str,
    ) -> Option<MappedSubject> {
        self.entries
            .get(&(issuer.to_owned(), subject.to_owned(), client_id.to_owned()))
            .filter(|entry| entry.is_valid())
            .cloned()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WireSubjectDirectory {
    schema_version: u32,
    entries: Vec<WireSubjectEntry>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WireSubjectEntry {
    issuer: String,
    external_subject: String,
    client_id: String,
    organization_id: u64,
    company_id: u64,
    endpoint_id: String,
    actor_identity: String,
    #[serde(default)]
    expected_grant_revision: Option<u64>,
}

/// Production server-side subject directory loaded from strict, schema-validated
/// JSON. Rejects unknown fields, oversized payloads (`> 256 KiB`), non-HTTPS
/// issuers, wildcard identifiers, non-canonical actor identities, zero tenant
/// or company IDs, and duplicate `(issuer, external_subject, client_id)` keys.
#[derive(Clone)]
pub(in crate::reports) struct SubjectDirectory {
    entries: BTreeMap<String, BTreeMap<String, BTreeMap<String, MappedSubject>>>,
    len: usize,
}

impl std::fmt::Debug for SubjectDirectory {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SubjectDirectory")
            .field("entry_count", &self.len)
            .finish_non_exhaustive()
    }
}

impl SubjectDirectory {
    /// Parse and validate a server-side subject directory from UTF-8 JSON bytes.
    pub(in crate::reports) fn from_json_bytes(bytes: &[u8]) -> Result<Self, OAuthConfigError> {
        if bytes.is_empty() || bytes.len() > MAX_SUBJECT_DIRECTORY_BYTES {
            return Err(OAuthConfigError::InvalidSubjectDirectory);
        }

        let wire: WireSubjectDirectory =
            serde_json::from_slice(bytes).map_err(|_| OAuthConfigError::InvalidSubjectDirectory)?;
        if wire.schema_version != SUBJECT_DIRECTORY_SCHEMA_VERSION {
            return Err(OAuthConfigError::InvalidSubjectDirectory);
        }

        let mut entries: BTreeMap<String, BTreeMap<String, BTreeMap<String, MappedSubject>>> =
            BTreeMap::new();
        let mut len = 0usize;

        for entry in wire.entries {
            let mapped = MappedSubject {
                organization_id: entry.organization_id,
                company_id: entry.company_id,
                endpoint_id: entry.endpoint_id,
                actor_identity: entry.actor_identity,
                expected_grant_revision: entry.expected_grant_revision,
            };
            if https_url(&entry.issuer).is_none()
                || !is_valid_identifier(&entry.external_subject)
                || !is_valid_identifier(&entry.client_id)
                || !mapped.is_valid()
            {
                return Err(OAuthConfigError::InvalidSubjectMapping);
            }

            let by_client = entries
                .entry(entry.issuer)
                .or_default()
                .entry(entry.external_subject)
                .or_default();
            if by_client.contains_key(&entry.client_id) {
                return Err(OAuthConfigError::DuplicateSubjectMapping);
            }
            by_client.insert(entry.client_id, mapped);
            len = len.saturating_add(1);
        }

        Ok(Self { entries, len })
    }

    #[allow(dead_code)] // Directory inspection accessor for host startup validation.
    #[must_use]
    pub(in crate::reports) fn len(&self) -> usize {
        self.len
    }

    #[must_use]
    pub(in crate::reports) fn is_empty(&self) -> bool {
        self.len == 0
    }

    #[must_use]
    pub(in crate::reports) fn all_match_issuer(&self, expected_issuer: &str) -> bool {
        self.entries.keys().all(|issuer| issuer == expected_issuer)
    }

    #[must_use]
    pub(in crate::reports) fn all_match_organization(&self, expected_org_id: u64) -> bool {
        self.entries
            .values()
            .flat_map(BTreeMap::values)
            .flat_map(BTreeMap::values)
            .all(|mapped| mapped.organization_id == expected_org_id)
    }
}

impl SubjectMapper for SubjectDirectory {
    async fn map_subject(
        &self,
        issuer: &str,
        subject: &str,
        client_id: &str,
    ) -> Option<MappedSubject> {
        self.entries
            .get(issuer)?
            .get(subject)?
            .get(client_id)
            .filter(|entry| entry.is_valid())
            .cloned()
    }
}

impl SubjectMapper for Arc<SubjectDirectory> {
    async fn map_subject(
        &self,
        issuer: &str,
        subject: &str,
        client_id: &str,
    ) -> Option<MappedSubject> {
        self.as_ref().map_subject(issuer, subject, client_id).await
    }
}

/// Client authentication sent by the MCP resource server to the OAuth 2.0
/// Token Introspection endpoint (RFC 7662 §2.1).
#[derive(Clone)]
pub(in crate::reports) enum IntrospectionAuth {
    ClientSecretBasic {
        client_id: String,
        client_secret: String,
    },
    Bearer(String),
}

impl std::fmt::Debug for IntrospectionAuth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::ClientSecretBasic { client_id, .. } => f
                .debug_struct("ClientSecretBasic")
                .field("client_id", client_id)
                .finish_non_exhaustive(),
            Self::Bearer(_) => f.write_str("Bearer(<redacted>)"),
        }
    }
}

impl IntrospectionAuth {
    fn validate(&self) -> Result<(), OAuthConfigError> {
        match self {
            Self::ClientSecretBasic {
                client_id,
                client_secret,
            } => {
                if !is_valid_identifier(client_id)
                    || client_id.contains(':')
                    || client_secret.trim().is_empty()
                    || client_secret != client_secret.trim()
                {
                    return Err(OAuthConfigError::InvalidCredential);
                }
                Ok(())
            }
            Self::Bearer(token) => {
                if token.trim().is_empty()
                    || token != token.trim()
                    || !token.bytes().all(|b| b.is_ascii_graphic())
                {
                    return Err(OAuthConfigError::InvalidCredential);
                }
                Ok(())
            }
        }
    }
}

/// Hardened RFC 7662 introspection backend configuration.
#[derive(Clone)]
pub(in crate::reports) struct IntrospectionConfig {
    endpoint_url: Url,
    auth: IntrospectionAuth,
    http: reqwest::Client,
}

impl IntrospectionConfig {
    /// Production constructor enforcing HTTPS, no userinfo/query/fragment,
    /// `no_proxy()`, `redirect::Policy::none()`, and bounded timeout.
    pub(in crate::reports) fn new(
        introspection_url: &str,
        auth: IntrospectionAuth,
    ) -> Result<Self, OAuthConfigError> {
        let endpoint_url = https_url(introspection_url).ok_or(OAuthConfigError::InvalidUrl)?;
        Self::from_validated_url(endpoint_url, auth)
    }

    #[cfg(test)]
    pub(in crate::reports) fn new_for_loopback_test(
        introspection_url: &str,
        auth: IntrospectionAuth,
    ) -> Result<Self, OAuthConfigError> {
        let url = Url::parse(introspection_url).map_err(|_| OAuthConfigError::InvalidUrl)?;
        let is_loopback = matches!(url.host_str(), Some("127.0.0.1" | "::1" | "[::1]"));
        if !(url.scheme() == "https" || (url.scheme() == "http" && is_loopback))
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(OAuthConfigError::InvalidUrl);
        }
        Self::from_validated_url(url, auth)
    }

    fn from_validated_url(
        endpoint_url: Url,
        auth: IntrospectionAuth,
    ) -> Result<Self, OAuthConfigError> {
        auth.validate()?;
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(INTROSPECTION_TIMEOUT_SECS))
            .build()
            .map_err(|_| OAuthConfigError::HttpClientBuild)?;
        Ok(Self {
            endpoint_url,
            auth,
            http,
        })
    }
}

/// Asymmetric JWT verification configuration backed by a host-supplied JWKS.
#[derive(Clone)]
pub(in crate::reports) struct JwtConfig {
    jwks: Arc<JwkSet>,
    algorithms: Vec<Algorithm>,
}

impl JwtConfig {
    /// Construct a JWT verification configuration accepting only asymmetric
    /// signing algorithms (`RS*`, `ES*`, `EdDSA`). Symmetric HMAC algorithms
    /// are unconditionally rejected.
    pub(in crate::reports) fn new(
        jwks: JwkSet,
        algorithms: Vec<Algorithm>,
    ) -> Result<Self, OAuthConfigError> {
        if algorithms.is_empty() || algorithms.iter().any(|alg| !is_asymmetric_algorithm(*alg)) {
            return Err(OAuthConfigError::UnsupportedAlgorithm);
        }
        Ok(Self {
            jwks: Arc::new(jwks),
            algorithms,
        })
    }
}

fn is_asymmetric_algorithm(alg: Algorithm) -> bool {
    matches!(
        alg,
        Algorithm::RS256
            | Algorithm::RS384
            | Algorithm::RS512
            | Algorithm::PS256
            | Algorithm::PS384
            | Algorithm::PS512
            | Algorithm::ES256
            | Algorithm::ES384
            | Algorithm::EdDSA
    )
}

fn key_algorithm_matches(key_alg: KeyAlgorithm, alg: Algorithm) -> bool {
    matches!(
        (key_alg, alg),
        (KeyAlgorithm::RS256, Algorithm::RS256)
            | (KeyAlgorithm::RS384, Algorithm::RS384)
            | (KeyAlgorithm::RS512, Algorithm::RS512)
            | (KeyAlgorithm::PS256, Algorithm::PS256)
            | (KeyAlgorithm::PS384, Algorithm::PS384)
            | (KeyAlgorithm::PS512, Algorithm::PS512)
            | (KeyAlgorithm::ES256, Algorithm::ES256)
            | (KeyAlgorithm::ES384, Algorithm::ES384)
            | (KeyAlgorithm::EdDSA, Algorithm::EdDSA)
    )
}

fn validate_backend(backend: &OAuthBackend) -> Result<(), OAuthConfigError> {
    match backend {
        OAuthBackend::Introspection(_) => Ok(()),
        OAuthBackend::Jwt(config) => {
            if config.algorithms.is_empty()
                || config
                    .algorithms
                    .iter()
                    .any(|alg| !is_asymmetric_algorithm(*alg))
            {
                return Err(OAuthConfigError::UnsupportedAlgorithm);
            }
            Ok(())
        }
        OAuthBackend::LiveJwks {
            allowed_algorithms, ..
        } => {
            if allowed_algorithms.is_empty()
                || allowed_algorithms
                    .iter()
                    .any(|alg| !is_asymmetric_algorithm(*alg))
            {
                return Err(OAuthConfigError::UnsupportedAlgorithm);
            }
            Ok(())
        }
    }
}

#[derive(Clone)]
pub(in crate::reports) enum OAuthBackend {
    Introspection(IntrospectionConfig),
    Jwt(JwtConfig),
    LiveJwks {
        client: Arc<CachedJwksClient>,
        allowed_algorithms: Vec<Algorithm>,
    },
}

/// Production deployment cohesion validator pairing an MCP `Endpoint`,
/// `OAuthBackend`, server-side `SubjectDirectory`, and dedicated
/// `IntakePrincipal`. Defaults strictly to `enabled = false`.
#[allow(dead_code)] // Intentionally unmounted host configuration validator until review completes.
pub(in crate::reports) struct OAuthHostConfig {
    enabled: bool,
    resource: String,
    issuer: String,
    origins: Vec<String>,
    backend: OAuthBackend,
    subjects: SubjectDirectory,
    principal: IntakePrincipal,
    clock_skew_secs: i64,
}

impl std::fmt::Debug for OAuthHostConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let backend_kind = match &self.backend {
            OAuthBackend::Introspection(_) => "Introspection",
            OAuthBackend::Jwt(_) => "Jwt",
            OAuthBackend::LiveJwks { .. } => "LiveJwks",
        };
        f.debug_struct("OAuthHostConfig")
            .field("enabled", &self.enabled)
            .field("resource", &self.resource)
            .field("issuer", &self.issuer)
            .field("origin_count", &self.origins.len())
            .field("backend", &backend_kind)
            .field("subjects", &self.subjects)
            .field("principal", &self.principal)
            .field("clock_skew_secs", &self.clock_skew_secs)
            .finish()
    }
}

#[allow(dead_code)] // Intentionally unmounted host configuration builder until review completes.
impl OAuthHostConfig {
    /// Validate cohesion across `resource`, `issuer`, HTTPS `origins`,
    /// `OAuthBackend`, `SubjectDirectory`, and `IntakePrincipal`.
    /// Constructs in the default-off (`enabled == false`) posture.
    pub(in crate::reports) fn new(
        resource: impl Into<String>,
        issuer: impl Into<String>,
        origins: Vec<String>,
        backend: OAuthBackend,
        subjects: SubjectDirectory,
        principal: IntakePrincipal,
    ) -> Result<Self, OAuthConfigError> {
        let resource = resource.into();
        let issuer = issuer.into();
        let origin_refs: Vec<&str> = origins.iter().map(String::as_str).collect();
        let endpoint = Endpoint {
            enabled: false,
            resource: &resource,
            issuer: &issuer,
            origins: &origin_refs,
        };
        Self::validate_cohesion(&endpoint, &backend, &subjects, &principal)?;
        Ok(Self {
            enabled: false,
            resource,
            issuer,
            origins,
            backend,
            subjects,
            principal,
            clock_skew_secs: 0,
        })
    }

    /// Validate that an `Endpoint`, `OAuthBackend`, `SubjectDirectory`, and
    /// `IntakePrincipal` agree on HTTPS URLs, strict HTTPS origins, asymmetric
    /// algorithm allowlists, issuer binding, and tenant organization binding.
    pub(in crate::reports) fn validate_cohesion(
        endpoint: &Endpoint<'_>,
        backend: &OAuthBackend,
        subjects: &SubjectDirectory,
        principal: &IntakePrincipal,
    ) -> Result<(), OAuthConfigError> {
        if https_url(endpoint.resource).is_none() || https_url(endpoint.issuer).is_none() {
            return Err(OAuthConfigError::InvalidUrl);
        }

        let mut seen_origins: BTreeSet<&str> = BTreeSet::new();
        for origin in endpoint.origins {
            let valid_origin =
                https_url(origin).is_some_and(|url| url.origin().ascii_serialization() == *origin);
            if !valid_origin || !seen_origins.insert(*origin) {
                return Err(OAuthConfigError::InvalidOrigin);
            }
        }

        validate_backend(backend)?;

        if subjects.is_empty() {
            return Err(OAuthConfigError::EmptySubjectDirectory);
        }
        if !subjects.all_match_issuer(endpoint.issuer) {
            return Err(OAuthConfigError::IssuerMismatch);
        }
        if !subjects.all_match_organization(principal.organization_id()) {
            return Err(OAuthConfigError::OrganizationMismatch);
        }

        Ok(())
    }

    /// Returns whether external exposure is enabled (always `false` by default).
    #[must_use]
    pub(in crate::reports) fn is_enabled(&self) -> bool {
        self.enabled
    }

    /// Explicitly toggle endpoint enablement (remains `false` unless opted in).
    #[must_use]
    pub(in crate::reports) fn with_enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }

    /// Configure bounded clock skew tolerance (`0..=30` seconds).
    pub(in crate::reports) fn with_clock_skew_secs(
        mut self,
        secs: i64,
    ) -> Result<Self, OAuthConfigError> {
        if !(0..=MAX_ALLOWED_CLOCK_SKEW_SECS).contains(&secs) {
            return Err(OAuthConfigError::InvalidClockSkew);
        }
        self.clock_skew_secs = secs;
        Ok(self)
    }

    #[must_use]
    pub(in crate::reports) fn origin_strs(&self) -> Vec<&str> {
        self.origins.iter().map(String::as_str).collect()
    }

    #[must_use]
    pub(in crate::reports) fn as_endpoint<'a>(&'a self, origins: &'a [&'a str]) -> Endpoint<'a> {
        Endpoint {
            enabled: self.enabled,
            resource: &self.resource,
            issuer: &self.issuer,
            origins,
        }
    }

    /// Construct an [`OAuthTokenVerifier`] bound to this validated deployment.
    pub(in crate::reports) fn build_verifier(
        &self,
    ) -> Result<OAuthTokenVerifier<SubjectDirectory>, OAuthConfigError> {
        OAuthTokenVerifier::new(
            &self.issuer,
            &self.resource,
            self.backend.clone(),
            self.subjects.clone(),
        )?
        .with_clock_skew_secs(self.clock_skew_secs)
    }

    /// Construct a [`NativeIntakeHost`] bound to this validated principal.
    pub(in crate::reports) fn build_native_host(
        &self,
    ) -> Result<NativeIntakeHost, IntakeCredentialError> {
        NativeIntakeHost::new(self.principal.clone())
    }
}

type ClockFn = Arc<dyn Fn() -> i64 + Send + Sync>;

fn system_now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(0))
}

/// Trait implemented by verifiers that distinguish unauthenticated tokens
/// (`401 Unauthorized`) from authenticated tokens lacking the required scope
/// (`403 Forbidden`, `error="insufficient_scope"`).
pub(in crate::reports) trait DelegatedTokenVerifier: Sync {
    fn authenticate(
        &self,
        bearer: &str,
    ) -> impl Future<Output = Result<VerifiedToken, OAuthRejection>> + Send;
}

/// Production OAuth 2.0 verifier supporting RFC 7662 introspection and
/// asymmetric JWT validation with server-side subject mapping.
pub(in crate::reports) struct OAuthTokenVerifier<M: SubjectMapper> {
    expected_issuer: String,
    expected_resource: String,
    backend: OAuthBackend,
    subject_mapper: M,
    clock_skew_secs: i64,
    clock: ClockFn,
}

impl<M: SubjectMapper> OAuthTokenVerifier<M> {
    /// Create a verifier bound strictly to an HTTPS `issuer` and `resource`
    /// (RFC 8707 audience) with zero clock skew by default.
    pub(in crate::reports) fn new(
        issuer: &str,
        resource: &str,
        backend: OAuthBackend,
        subject_mapper: M,
    ) -> Result<Self, OAuthConfigError> {
        if https_url(issuer).is_none() || https_url(resource).is_none() {
            return Err(OAuthConfigError::InvalidUrl);
        }
        validate_backend(&backend)?;
        Ok(Self {
            expected_issuer: issuer.to_owned(),
            expected_resource: resource.to_owned(),
            backend,
            subject_mapper,
            clock_skew_secs: 0,
            clock: Arc::new(system_now_unix),
        })
    }

    /// Configure a bounded clock skew tolerance (0..=30 seconds) for `iat`/`nbf`.
    #[allow(dead_code)] // Host builder method for post-review MCP mounting.
    pub(in crate::reports) fn with_clock_skew_secs(
        mut self,
        secs: i64,
    ) -> Result<Self, OAuthConfigError> {
        if !(0..=MAX_ALLOWED_CLOCK_SKEW_SECS).contains(&secs) {
            return Err(OAuthConfigError::InvalidClockSkew);
        }
        self.clock_skew_secs = secs;
        Ok(self)
    }

    /// Override the clock for deterministic boundary testing.
    #[cfg(test)]
    pub(in crate::reports) fn with_clock(
        mut self,
        clock: impl Fn() -> i64 + Send + Sync + 'static,
    ) -> Self {
        self.clock = Arc::new(clock);
        self
    }

    async fn extract_claims(&self, bearer: &str) -> Result<RawOAuthClaims, OAuthRejection> {
        if bearer.is_empty()
            || bearer.len() > MAX_BEARER_BYTES
            || !bearer
                .bytes()
                .all(|byte| byte.is_ascii_graphic() && byte != b',')
        {
            return Err(OAuthRejection::Unauthorized);
        }
        match &self.backend {
            OAuthBackend::Introspection(config) => self.introspect(config, bearer).await,
            OAuthBackend::Jwt(config) => self.verify_static_jwt(config, bearer),
            OAuthBackend::LiveJwks {
                client,
                allowed_algorithms,
            } => {
                self.verify_live_jwks_jwt(client, allowed_algorithms, bearer)
                    .await
            }
        }
    }

    async fn introspect(
        &self,
        config: &IntrospectionConfig,
        bearer: &str,
    ) -> Result<RawOAuthClaims, OAuthRejection> {
        let mut request = config
            .http
            .post(config.endpoint_url.clone())
            .header(reqwest::header::ACCEPT, "application/json")
            .form(&[("token", bearer), ("token_type_hint", "access_token")]);
        request = match &config.auth {
            IntrospectionAuth::ClientSecretBasic {
                client_id,
                client_secret,
            } => request.basic_auth(client_id, Some(client_secret)),
            IntrospectionAuth::Bearer(token) => request.bearer_auth(token),
        };
        let mut response = request
            .send()
            .await
            .map_err(|_| OAuthRejection::Unauthorized)?;
        if response.status() != reqwest::StatusCode::OK {
            return Err(OAuthRejection::Unauthorized);
        }
        let content_type_ok = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|ct| media_type(ct, "application/json"));
        if !content_type_ok {
            return Err(OAuthRejection::Unauthorized);
        }
        if response
            .content_length()
            .is_some_and(|len| len > MAX_INTROSPECTION_RESPONSE_BYTES as u64)
        {
            return Err(OAuthRejection::Unauthorized);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| OAuthRejection::Unauthorized)?
        {
            if chunk.len() > MAX_INTROSPECTION_RESPONSE_BYTES.saturating_sub(bytes.len()) {
                return Err(OAuthRejection::Unauthorized);
            }
            bytes.extend_from_slice(&chunk);
        }
        let parsed: IntrospectionResponse =
            serde_json::from_slice(&bytes).map_err(|_| OAuthRejection::Unauthorized)?;
        if !parsed.active {
            return Err(OAuthRejection::Unauthorized);
        }
        if let Some(token_type) = parsed.token_type.as_deref() {
            if !token_type.eq_ignore_ascii_case("bearer") {
                return Err(OAuthRejection::Unauthorized);
            }
        }
        Ok(RawOAuthClaims {
            iss: parsed.iss,
            aud: parsed.aud,
            sub: parsed.sub,
            client_id: parsed.client_id,
            azp: None,
            scope: parsed.scope,
            scp: None,
            exp: parsed.exp,
            iat: parsed.iat,
            nbf: parsed.nbf,
            grant_revision: parsed.grant_revision,
            organization_id: parsed.organization_id,
            company_id: parsed.company_id,
            endpoint_id: parsed.endpoint_id,
        })
    }

    fn parse_jwt_header(
        bearer: &str,
        allowed_algorithms: &[Algorithm],
    ) -> Result<(Algorithm, String), OAuthRejection> {
        let header = decode_header(bearer).map_err(|_| OAuthRejection::Unauthorized)?;
        if !is_asymmetric_algorithm(header.alg) || !allowed_algorithms.contains(&header.alg) {
            return Err(OAuthRejection::Unauthorized);
        }
        // Never allow untrusted embedded or remote key references in JWT headers.
        if header.jku.is_some() || header.x5u.is_some() || header.jwk.is_some() {
            return Err(OAuthRejection::Unauthorized);
        }
        if let Some(typ) = header.typ.as_deref() {
            if !(typ.eq_ignore_ascii_case("at+jwt")
                || typ.eq_ignore_ascii_case("application/at+jwt")
                || typ.eq_ignore_ascii_case("jwt"))
            {
                return Err(OAuthRejection::Unauthorized);
            }
        }
        let kid = header
            .kid
            .as_deref()
            .filter(|k| is_valid_identifier(k))
            .ok_or(OAuthRejection::Unauthorized)?;
        Ok((header.alg, kid.to_owned()))
    }

    fn verify_static_jwt(
        &self,
        config: &JwtConfig,
        bearer: &str,
    ) -> Result<RawOAuthClaims, OAuthRejection> {
        let (alg, kid) = Self::parse_jwt_header(bearer, &config.algorithms)?;
        let jwk = config.jwks.find(&kid).ok_or(OAuthRejection::Unauthorized)?;
        self.decode_jwt_with_jwk(bearer, alg, jwk)
    }

    async fn verify_live_jwks_jwt(
        &self,
        client: &CachedJwksClient,
        allowed_algorithms: &[Algorithm],
        bearer: &str,
    ) -> Result<RawOAuthClaims, OAuthRejection> {
        let (alg, kid) = Self::parse_jwt_header(bearer, allowed_algorithms)?;
        let now_unix = (self.clock)();
        if now_unix <= 0 {
            return Err(OAuthRejection::Unauthorized);
        }
        let jwk = client
            .resolve_key(&kid, now_unix)
            .await
            .ok_or(OAuthRejection::Unauthorized)?;
        self.decode_jwt_with_jwk(bearer, alg, &jwk)
    }

    fn decode_jwt_with_jwk(
        &self,
        bearer: &str,
        alg: Algorithm,
        jwk: &Jwk,
    ) -> Result<RawOAuthClaims, OAuthRejection> {
        if !is_allowed_asymmetric_jwk(jwk) {
            return Err(OAuthRejection::Unauthorized);
        }
        if let Some(key_alg) = jwk.common.key_algorithm {
            if !key_algorithm_matches(key_alg, alg) {
                return Err(OAuthRejection::Unauthorized);
            }
        }
        let key = DecodingKey::from_jwk(jwk).map_err(|_| OAuthRejection::Unauthorized)?;

        let mut validation = Validation::new(alg);
        validation.validate_exp = false;
        validation.validate_nbf = false;
        validation.validate_aud = true;
        validation.set_issuer(&[self.expected_issuer.as_str()]);
        validation.set_audience(&[self.expected_resource.as_str()]);
        validation.required_spec_claims.clear();

        let token_data = decode::<JwtClaims>(bearer, &key, &validation)
            .map_err(|_| OAuthRejection::Unauthorized)?;
        let c = token_data.claims;
        Ok(RawOAuthClaims {
            iss: c.iss,
            aud: c.aud,
            sub: c.sub,
            client_id: c.client_id,
            azp: c.azp,
            scope: c.scope,
            scp: c.scp,
            exp: c.exp,
            iat: c.iat,
            nbf: c.nbf,
            grant_revision: c.grant_revision,
            organization_id: c.organization_id,
            company_id: c.company_id,
            endpoint_id: c.endpoint_id,
        })
    }

    async fn validate_claims(&self, raw: RawOAuthClaims) -> Result<VerifiedToken, OAuthRejection> {
        let now_unix = (self.clock)();
        if now_unix <= 0 {
            return Err(OAuthRejection::Unauthorized);
        }

        // Strict issuer check
        let iss = raw.iss.as_deref().ok_or(OAuthRejection::Unauthorized)?;
        if iss != self.expected_issuer {
            return Err(OAuthRejection::Unauthorized);
        }

        // Strict RFC 8707 audience check
        let aud = raw.aud.ok_or(OAuthRejection::Unauthorized)?;
        if !aud.matches(&self.expected_resource) {
            return Err(OAuthRejection::Unauthorized);
        }

        // Strict client_id check (if JWT has both client_id and azp, they must match)
        let client_id = match (raw.client_id.as_deref(), raw.azp.as_deref()) {
            (Some(cid), Some(azp)) if cid == azp => cid,
            (Some(_), Some(_)) => return Err(OAuthRejection::Unauthorized),
            (Some(cid), None) => cid,
            (None, Some(azp)) => azp,
            (None, None) => return Err(OAuthRejection::Unauthorized),
        };
        if !is_valid_identifier(client_id) {
            return Err(OAuthRejection::Unauthorized);
        }

        // Strict subject check
        let external_sub = raw.sub.as_deref().ok_or(OAuthRejection::Unauthorized)?;
        if !is_valid_identifier(external_sub) {
            return Err(OAuthRejection::Unauthorized);
        }

        // Strict lifetime sanity checks: exp > now, nbf <= now + skew, iat <= now + skew & iat < exp
        let exp = raw.exp.ok_or(OAuthRejection::Unauthorized)?;
        if exp <= now_unix {
            return Err(OAuthRejection::Unauthorized);
        }
        let max_valid_start = now_unix.saturating_add(self.clock_skew_secs);
        if let Some(nbf) = raw.nbf {
            if nbf <= 0 || nbf > max_valid_start || nbf >= exp {
                return Err(OAuthRejection::Unauthorized);
            }
        }
        if let Some(iat) = raw.iat {
            if iat <= 0 || iat > max_valid_start || iat >= exp {
                return Err(OAuthRejection::Unauthorized);
            }
        }

        // Explicit server-side subject-to-canonical-actor mapping (never from request body)
        let mapped = self
            .subject_mapper
            .map_subject(iss, external_sub, client_id)
            .await
            .filter(MappedSubject::is_valid)
            .ok_or(OAuthRejection::Unauthorized)?;

        // If the token itself carries optional binding claims, they must match
        // the server-side mapped delegation strictly.
        if raw
            .organization_id
            .is_some_and(|org| org != mapped.organization_id)
            || raw
                .company_id
                .is_some_and(|company| company != mapped.company_id)
            || raw
                .endpoint_id
                .as_deref()
                .is_some_and(|ep| ep != mapped.endpoint_id)
        {
            return Err(OAuthRejection::Unauthorized);
        }

        let grant_revision = match (raw.grant_revision, mapped.expected_grant_revision) {
            (Some(0), _) => return Err(OAuthRejection::Unauthorized),
            (Some(token_rev), Some(mapped_rev)) if token_rev != mapped_rev => {
                return Err(OAuthRejection::Unauthorized);
            }
            (Some(rev), None) | (None, Some(rev)) | (Some(rev), Some(_)) => rev,
            (None, None) => 0,
        };

        // Normalize and check required scope (distinct 403 insufficient_scope rejection)
        let scope = normalize_scopes(raw.scope.as_deref(), raw.scp.as_deref())
            .ok_or(OAuthRejection::Unauthorized)?;
        if !scope
            .split_ascii_whitespace()
            .any(|token_scope| token_scope == REQUIRED_SCOPE)
        {
            return Err(OAuthRejection::InsufficientScope);
        }

        Ok(VerifiedToken {
            delegation: RecipientScope {
                organization_id: mapped.organization_id,
                company_id: mapped.company_id,
                actor_identity: mapped.actor_identity.clone(),
                role_ids: BTreeSet::new(),
                issuer: iss.to_owned(),
                audience: self.expected_resource.clone(),
                client_id: client_id.to_owned(),
                // Native grants bind `subject` to the canonical actor identity.
                subject: mapped.actor_identity,
                endpoint_id: mapped.endpoint_id,
                placement_generation: 0,
                authorization_revision: 0,
                privacy_revision: 0,
                grant_revision,
            },
            expires_at_unix: exp,
            scope,
        })
    }
}

impl<M: SubjectMapper> DelegatedTokenVerifier for OAuthTokenVerifier<M> {
    async fn authenticate(&self, bearer: &str) -> Result<VerifiedToken, OAuthRejection> {
        let raw = self.extract_claims(bearer).await?;
        self.validate_claims(raw).await
    }
}

impl<M: SubjectMapper> TokenVerifier for OAuthTokenVerifier<M> {
    async fn verify(&self, bearer: &str) -> Option<VerifiedToken> {
        self.authenticate(bearer).await.ok()
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum AudienceClaim {
    One(String),
    Many(Vec<String>),
}

impl AudienceClaim {
    fn matches(&self, expected: &str) -> bool {
        match self {
            Self::One(value) => value == expected,
            Self::Many(values) => {
                !values.is_empty()
                    && values.len() <= 32
                    && values.iter().all(|v| is_valid_identifier(v))
                    && values.iter().any(|v| v == expected)
            }
        }
    }
}

#[derive(Deserialize)]
struct IntrospectionResponse {
    active: bool,
    #[serde(default)]
    iss: Option<String>,
    #[serde(default)]
    aud: Option<AudienceClaim>,
    #[serde(default)]
    sub: Option<String>,
    #[serde(default)]
    client_id: Option<String>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    exp: Option<i64>,
    #[serde(default)]
    iat: Option<i64>,
    #[serde(default)]
    nbf: Option<i64>,
    #[serde(default)]
    token_type: Option<String>,
    #[serde(default)]
    grant_revision: Option<u64>,
    #[serde(default)]
    organization_id: Option<u64>,
    #[serde(default)]
    company_id: Option<u64>,
    #[serde(default)]
    endpoint_id: Option<String>,
}

#[derive(Deserialize)]
struct JwtClaims {
    #[serde(default)]
    iss: Option<String>,
    #[serde(default)]
    aud: Option<AudienceClaim>,
    #[serde(default)]
    sub: Option<String>,
    #[serde(default)]
    client_id: Option<String>,
    #[serde(default)]
    azp: Option<String>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    scp: Option<Vec<String>>,
    #[serde(default)]
    exp: Option<i64>,
    #[serde(default)]
    iat: Option<i64>,
    #[serde(default)]
    nbf: Option<i64>,
    #[serde(default)]
    grant_revision: Option<u64>,
    #[serde(default)]
    organization_id: Option<u64>,
    #[serde(default)]
    company_id: Option<u64>,
    #[serde(default)]
    endpoint_id: Option<String>,
}

struct RawOAuthClaims {
    iss: Option<String>,
    aud: Option<AudienceClaim>,
    sub: Option<String>,
    client_id: Option<String>,
    azp: Option<String>,
    scope: Option<String>,
    scp: Option<Vec<String>>,
    exp: Option<i64>,
    iat: Option<i64>,
    nbf: Option<i64>,
    grant_revision: Option<u64>,
    organization_id: Option<u64>,
    company_id: Option<u64>,
    endpoint_id: Option<String>,
}

fn normalize_scopes(scope: Option<&str>, scp: Option<&[String]>) -> Option<String> {
    let mut normalized = Vec::new();
    if let Some(raw) = scope {
        for part in raw.split_ascii_whitespace() {
            if !is_valid_identifier(part) {
                return None;
            }
            if !normalized.iter().any(|existing: &String| existing == part) {
                normalized.push(part.to_owned());
            }
        }
    }
    if let Some(list) = scp {
        if list.len() > 64 {
            return None;
        }
        for part in list {
            if !is_valid_identifier(part) {
                return None;
            }
            if !normalized.iter().any(|existing| existing == part) {
                normalized.push(part.clone());
            }
        }
    }
    Some(normalized.join(" "))
}
