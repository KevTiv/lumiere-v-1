//! Translate an authorized, unbound proposal into a pending receipt. The
//! registered intake worker has no report or approval path through this adapter.
//! Only the owner can atomically check revocation, deduplicate, audit and commit.

use std::{collections::BTreeSet, future::Future, time::Duration};

use lumiere_policy_core::{
    symbolic::DesignV1,
    tenant_privacy::{
        recipient::{
            authorize_proposal, RecipientContext, RecipientGrant, RecipientProfile, RecipientScope,
            VerifiedEndpoint,
        },
        PrivacyPolicyDocument, ProtectedOperation, ProviderMode, TenantPrivacyPolicy,
    },
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

use super::{
    compiler::CompiledDesign,
    mcp::{
        oauth::{is_canonical_actor_identity, is_valid_identifier},
        Endpoint, IntakeError, ProposalIntake, VerifiedToken,
    },
};

const MAX_GRANT_RESPONSE_BYTES: usize = 64 * 1024;
const NATIVE_RESOLVE_TIMEOUT_SECS: u64 = 15;
const NATIVE_COMMIT_TIMEOUT_SECS: u64 = 20;

/// Unbound personal draft. A receipt is neither confirmation nor a run.
#[derive(PartialEq, Eq)]
pub(in crate::reports) struct PendingProposal {
    pub request_key: String,
    pub request_digest: String,
    pub design: DesignV1,
    grant_digest: String,
    request_id: String,
}

fn fingerprint(domain: &[u8], data: &impl Serialize) -> Result<String, IntakeError> {
    let encoded = serde_json::to_vec(data).map_err(|_| IntakeError::Unavailable)?;
    Ok(hex::encode(
        Sha256::new()
            .chain_update(domain)
            .chain_update(encoded)
            .finalize(),
    ))
}

impl PendingProposal {
    fn new(
        grant: &RecipientGrant,
        id: &str,
        compiled: &CompiledDesign,
    ) -> Result<Self, IntakeError> {
        Self::from_design(
            grant,
            id,
            compiled.unbound_design().map_err(|_| IntakeError::Denied)?,
        )
    }

    fn from_design(
        grant: &RecipientGrant,
        id: &str,
        design: DesignV1,
    ) -> Result<Self, IntakeError> {
        let s = &grant.scope;
        let request_key = fingerprint(
            b"lumiere:reports.expense_review.propose:v1\0",
            &(
                s.organization_id,
                s.company_id,
                &s.actor_identity,
                &s.issuer,
                &s.audience,
                &s.subject,
                &s.client_id,
                id,
            ),
        )?;
        let grant_digest = grant.fingerprint().map_err(|_| IntakeError::Denied)?;
        let request_digest = fingerprint(
            b"lumiere:proposal-content:v1\0",
            &(&request_key, &design, &grant_digest),
        )?;
        Ok(Self {
            request_id: id.to_owned(),
            request_key,
            request_digest,
            design,
            grant_digest,
        })
    }

    fn recheck(
        &self,
        grant: &RecipientGrant,
        current: &RecipientContext<'_>,
    ) -> Result<(), IntakeError> {
        authorize_proposal(grant, current).map_err(|_| IntakeError::Denied)?;
        self.check_integrity(grant)
    }

    fn check_integrity(&self, grant: &RecipientGrant) -> Result<(), IntakeError> {
        if grant.revoked
            || self.design.digest().is_err()
            || *self != Self::from_design(grant, &self.request_id, self.design.clone())?
        {
            return Err(IntakeError::Denied);
        }
        Ok(())
    }

    /// Check inside the same transaction that writes the pending row and
    /// restricted audit receipt. Never use a preflight lookup as a reservation.
    pub(super) fn decide(
        &self,
        grant: &RecipientGrant,
        current: &RecipientContext<'_>,
        existing: Option<&Self>,
    ) -> Result<Write, IntakeError> {
        self.recheck(grant, current)?;
        match existing {
            None => Ok(Write::Insert),
            Some(prior) if prior == self => Ok(Write::Replay),
            Some(_) => Err(IntakeError::Conflict),
        }
    }

    /// Match a previously accepted receipt against the independently pinned
    /// private WorkProgram revision. This grants no authority to run it.
    pub(super) fn resolve_layout(
        &self,
        grant: &RecipientGrant,
        current: &RecipientContext<'_>,
        stored_bytes: &[u8],
        pinned_hash: &str,
    ) -> Result<CompiledDesign, IntakeError> {
        self.recheck(grant, current)?;
        let manifest = lumiere_policy_core::symbolic::ManifestV2::parse(stored_bytes)
            .map_err(|_| IntakeError::Denied)?;
        if manifest.design != self.design {
            return Err(IntakeError::Denied);
        }
        CompiledDesign::restore(&manifest, pinned_hash).map_err(|_| IntakeError::Denied)
    }
}

#[derive(PartialEq, Eq)]
pub(super) enum Write {
    Insert,
    Replay,
}

/// Implement only through the transaction owning the verified grant and
/// generated capability. An uncertain commit must return Unavailable.
pub(in crate::reports) trait PendingOwner: Sync {
    fn commit(
        &self,
        grant: &RecipientGrant,
        pending: PendingProposal,
    ) -> impl Future<Output = Result<(), IntakeError>> + Send;
}

pub(in crate::reports) struct ProposalService<Owner>(pub Owner);

impl<Owner: PendingOwner> ProposalIntake for ProposalService<Owner> {
    async fn persist(
        &self,
        grant: &RecipientGrant,
        request_id: &str,
        design: &CompiledDesign,
    ) -> Result<(), IntakeError> {
        let pending = PendingProposal::new(grant, request_id, design)?;
        self.0.commit(grant, pending).await
    }
}

/// A dedicated service binding, selected for the verified tenant and placement
/// by the trusted host. A browser credential or the incoming OAuth token must
/// never be used to construct this client.
pub(in crate::reports) struct NativePendingOwner<'a> {
    pub client: &'a stdb_client::StdbClient,
    pub organization_id: u64,
    pub placement_generation: u64,
}

impl PendingProposal {
    fn native_arguments(&self, grant: &RecipientGrant) -> Result<serde_json::Value, IntakeError> {
        self.check_integrity(grant)?;
        let design_json =
            serde_json::to_string(&self.design).map_err(|_| IntakeError::Unavailable)?;
        Ok(serde_json::json!([grant.scope.organization_id, {
            "company_id": grant.scope.company_id,
            "grant_digest": self.grant_digest,
            "request_id": self.request_id,
            "design_json": design_json
        }]))
    }
}

fn hardened_http_client(timeout_secs: u64) -> Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(timeout_secs))
        .build()
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&left, &right) in a.iter().zip(b.iter()) {
        diff |= left ^ right;
    }
    diff == 0
}

impl PendingOwner for NativePendingOwner<'_> {
    async fn commit(
        &self,
        grant: &RecipientGrant,
        pending: PendingProposal,
    ) -> Result<(), IntakeError> {
        if self.organization_id != grant.scope.organization_id
            || self.placement_generation != grant.scope.placement_generation
            || self.client.token().is_empty()
        {
            return Err(IntakeError::Denied);
        }
        let call = stdb_client::ReducerCall::from_name(
            "submit_ai_symbolic_proposal",
            pending.native_arguments(grant)?,
        )
        .map_err(|_| IntakeError::Unavailable)?;
        // A missing generated contract, uncertain commit or unknown native
        // response must never produce an intake acknowledgement.
        let transport = hardened_http_client(NATIVE_COMMIT_TIMEOUT_SECS)
            .map_err(|_| IntakeError::Unavailable)?;
        self.client
            .clone()
            .with_http_client(transport)
            .call_reducer(call)
            .await
            .map_err(|error| {
                let Some(native) = error.downcast_ref::<stdb_client::StdbClientError>() else {
                    return IntakeError::Unavailable;
                };
                match native.response_body().map(str::trim) {
                    Some("symbolic proposal denied") => IntakeError::Denied,
                    Some("symbolic proposal idempotency conflict") => IntakeError::Conflict,
                    _ => IntakeError::Unavailable,
                }
            })
    }
}

/// Configuration failures when constructing the dedicated `symbolic_proposal_intake`
/// service principal.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub(in crate::reports) enum IntakeCredentialError {
    #[error("invalid intake tenant or placement scope")]
    InvalidScope,
    #[error("invalid spacetimedb base url or module name")]
    InvalidEndpoint,
    #[error("intake service token is empty or malformed")]
    EmptyOrMalformedToken,
    #[error("intake service token must not reuse browser, erp, admin, or writer credentials")]
    ReusedForbiddenToken,
    #[error("failed to construct hardened http client")]
    HttpClientBuild,
}

/// Credentials that must never be reused for the dedicated
/// `symbolic_proposal_intake` service identity.
#[derive(Clone, Copy, Default)]
pub(in crate::reports) struct ForbiddenTokens<'a> {
    pub api_server_token: Option<&'a str>,
    pub report_writer_token: Option<&'a str>,
    pub browser_or_erp_tokens: &'a [&'a str],
}

/// Dedicated service principal for the registered active `symbolic_proposal_intake`
/// identity. Rejects empty credentials and any credential shared with browser
/// sessions, WorkOS/ERP tokens, API server admin authority, or `ai_spend_writer`.
#[derive(Clone)]
pub(in crate::reports) struct IntakePrincipal {
    client: stdb_client::StdbClient,
    organization_id: u64,
    placement_generation: u64,
}

impl std::fmt::Debug for IntakePrincipal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("IntakePrincipal")
            .field("base_url", &self.client.base_url())
            .field("module", &self.client.module())
            .field("organization_id", &self.organization_id)
            .field("placement_generation", &self.placement_generation)
            .finish_non_exhaustive()
    }
}

impl IntakePrincipal {
    pub(in crate::reports) fn new(
        base_url: &str,
        module: &str,
        intake_token: &str,
        organization_id: u64,
        placement_generation: u64,
        forbidden: &ForbiddenTokens<'_>,
    ) -> Result<Self, IntakeCredentialError> {
        if organization_id == 0 || placement_generation == 0 {
            return Err(IntakeCredentialError::InvalidScope);
        }
        let parsed = Url::parse(base_url).map_err(|_| IntakeCredentialError::InvalidEndpoint)?;
        if !matches!(parsed.scheme(), "https" | "http")
            || parsed.host_str().is_none()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.query().is_some()
            || parsed.fragment().is_some()
            || !is_valid_identifier(module)
            || module.contains('/')
        {
            return Err(IntakeCredentialError::InvalidEndpoint);
        }
        if intake_token.trim().is_empty()
            || intake_token != intake_token.trim()
            || !intake_token.bytes().all(|b| b.is_ascii_graphic())
        {
            return Err(IntakeCredentialError::EmptyOrMalformedToken);
        }
        let token_bytes = intake_token.as_bytes();
        let forbidden_match = forbidden
            .api_server_token
            .into_iter()
            .chain(forbidden.report_writer_token)
            .chain(forbidden.browser_or_erp_tokens.iter().copied())
            .map(str::trim)
            .filter(|candidate| !candidate.is_empty())
            .any(|candidate| constant_time_eq(token_bytes, candidate.as_bytes()));
        if forbidden_match {
            return Err(IntakeCredentialError::ReusedForbiddenToken);
        }
        let client = stdb_client::StdbClient::new(
            base_url.to_owned(),
            module.to_owned(),
            intake_token.to_owned(),
        );
        Ok(Self {
            client,
            organization_id,
            placement_generation,
        })
    }

    #[allow(dead_code)] // Intentionally unmounted until independent MCP capability review completes.
    #[must_use]
    pub(in crate::reports) fn organization_id(&self) -> u64 {
        self.organization_id
    }

    #[allow(dead_code)] // Intentionally unmounted until independent MCP capability review completes.
    #[must_use]
    pub(in crate::reports) fn placement_generation(&self) -> u64 {
        self.placement_generation
    }

    /// Returns `true` if `candidate` matches this dedicated intake token.
    /// Used to reject any external caller attempting to present the intake
    /// service credential as an OAuth bearer token.
    #[must_use]
    pub(in crate::reports) fn matches_token(&self, candidate: &str) -> bool {
        constant_time_eq(self.client.token().as_bytes(), candidate.trim().as_bytes())
    }

    /// Construct a `NativePendingOwner` backed by this exact dedicated intake
    /// identity and verified tenant/placement binding.
    #[must_use]
    pub(in crate::reports) fn pending_owner(&self) -> NativePendingOwner<'_> {
        NativePendingOwner {
            client: &self.client,
            organization_id: self.organization_id,
            placement_generation: self.placement_generation,
        }
    }
}

/// Server-derived lookup key for `resolve_ai_symbolic_intake_grant`.
/// Never populated directly from untrusted client request bodies.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::reports) struct GrantLookup<'a> {
    pub organization_id: u64,
    pub company_id: u64,
    pub endpoint_id: &'a str,
    pub actor_identity_hex: &'a str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::reports) enum GrantResolveError {
    Denied,
    Unavailable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::reports) enum TokenBindingRejection {
    Unauthorized,
    Forbidden,
}

/// Live native grant, endpoint registration, and membership/privacy snapshot
/// returned by `resolve_ai_symbolic_intake_grant` and cryptographically checked
/// against `RecipientGrant::fingerprint()`.
#[allow(dead_code)] // Fields exposed for host inspection once MCP intake is mounted after review.
#[derive(Clone)]
pub(in crate::reports) struct ResolvedNativeGrant {
    pub now_unix: i64,
    pub grant: RecipientGrant,
    pub endpoint_id: String,
    pub endpoint_issuer: String,
    pub endpoint_audience: String,
    pub endpoint_client_id: String,
    pub endpoint_placement_generation: u64,
    pub endpoint_valid_until_unix: i64,
    pub endpoint_zero_retention: bool,
    pub tenant_enabled: bool,
    pub policy_revision: u64,
    pub authorization_revision: u64,
    pub active_role_ids: BTreeSet<u64>,
    pub active_company_ids: BTreeSet<u64>,
    pub interactive_member: bool,
    pub grant_digest: String,
    live_scope: RecipientScope,
    policy: PrivacyPolicyDocument,
}

impl ResolvedNativeGrant {
    #[must_use]
    pub(in crate::reports) fn context(&self) -> RecipientContext<'_> {
        RecipientContext {
            scope: &self.live_scope,
            policy: &self.policy,
            now_unix: self.now_unix,
            active_human_member: self.interactive_member,
            proposal_enabled: self.tenant_enabled,
            may_author: self
                .active_company_ids
                .contains(&self.grant.scope.company_id),
            endpoint: Some(VerifiedEndpoint {
                endpoint_id: &self.endpoint_id,
                valid_until_unix: self.endpoint_valid_until_unix,
                zero_retention: self.endpoint_zero_retention,
            }),
        }
    }

    /// Re-verify that the authenticated OAuth token claims, endpoint
    /// configuration, live native grant digest, and policy authorization all
    /// agree before dispatching any MCP method.
    pub(in crate::reports) fn verify_token_binding(
        &self,
        token: &VerifiedToken,
        endpoint: &Endpoint<'_>,
    ) -> Result<(), TokenBindingRejection> {
        let g = &self.grant.scope;
        let t = &token.delegation;

        // Credential-level claims mismatch -> 401 Unauthorized (opaque)
        if t.issuer != endpoint.issuer
            || g.issuer != endpoint.issuer
            || self.endpoint_issuer != endpoint.issuer
            || t.audience != endpoint.resource
            || g.audience != endpoint.resource
            || self.endpoint_audience != endpoint.resource
            || t.client_id != g.client_id
            || self.endpoint_client_id != g.client_id
            || t.actor_identity != g.actor_identity
            || t.subject != g.subject
            || token.expires_at_unix <= self.now_unix
        {
            return Err(TokenBindingRejection::Unauthorized);
        }

        // Tenant, company, endpoint, revision, digest, and live policy checks -> 403 Forbidden
        if t.organization_id != g.organization_id
            || t.company_id != g.company_id
            || t.endpoint_id != g.endpoint_id
            || self.endpoint_id != g.endpoint_id
            || (t.grant_revision != 0 && t.grant_revision != g.grant_revision)
            || !self.active_company_ids.contains(&g.company_id)
        {
            return Err(TokenBindingRejection::Forbidden);
        }

        let computed_digest = self
            .grant
            .fingerprint()
            .map_err(|_| TokenBindingRejection::Forbidden)?;
        if computed_digest != self.grant_digest {
            return Err(TokenBindingRejection::Forbidden);
        }

        authorize_proposal(&self.grant, &self.context())
            .map_err(|_| TokenBindingRejection::Forbidden)
    }

    fn from_wire(
        lookup: &GrantLookup<'_>,
        expected_placement_generation: u64,
        wire: WireResolvedGrant,
    ) -> Result<Self, GrantResolveError> {
        if wire.now_unix <= 0 || expected_placement_generation == 0 {
            return Err(GrantResolveError::Denied);
        }
        let operation = match wire.grant.operation.as_str() {
            "expense_posting_review_v1" => ProtectedOperation::ExpensePostingReviewV1,
            _ => return Err(GrantResolveError::Denied),
        };
        let profile = match wire.grant.profile.as_str() {
            "monthly_expense_review_v1" => RecipientProfile::MonthlyExpenseReviewV1,
            _ => return Err(GrantResolveError::Denied),
        };

        let s = wire.grant.scope;
        let ep = wire.endpoint;
        if s.organization_id != lookup.organization_id
            || s.company_id != lookup.company_id
            || s.endpoint_id != lookup.endpoint_id
            || !is_canonical_actor_identity(&s.actor_identity)
            || s.actor_identity != lookup.actor_identity_hex
            || ep.endpoint_id != s.endpoint_id
            || ep.issuer != s.issuer
            || ep.audience != s.audience
            || ep.client_id != s.client_id
            || ep.placement_generation != s.placement_generation
            || ep.placement_generation != expected_placement_generation
            || s.placement_generation != expected_placement_generation
            || wire.grant_digest.len() != 64
        {
            return Err(GrantResolveError::Denied);
        }

        let scope = RecipientScope {
            organization_id: s.organization_id,
            company_id: s.company_id,
            actor_identity: s.actor_identity,
            role_ids: s.role_ids,
            issuer: s.issuer,
            audience: s.audience,
            client_id: s.client_id,
            subject: s.subject,
            endpoint_id: s.endpoint_id,
            placement_generation: s.placement_generation,
            authorization_revision: s.authorization_revision,
            privacy_revision: s.privacy_revision,
            grant_revision: s.grant_revision,
        };
        let grant = RecipientGrant {
            scope: scope.clone(),
            operation,
            profile,
            expires_at_unix: wire.grant.expires_at_unix,
            revoked: wire.grant.revoked,
        };
        let computed_digest = grant.fingerprint().map_err(|_| GrantResolveError::Denied)?;
        if computed_digest != wire.grant_digest {
            return Err(GrantResolveError::Denied);
        }

        let live_scope = RecipientScope {
            organization_id: scope.organization_id,
            company_id: scope.company_id,
            actor_identity: scope.actor_identity.clone(),
            role_ids: wire.active_role_ids.clone(),
            issuer: ep.issuer.clone(),
            audience: ep.audience.clone(),
            client_id: ep.client_id.clone(),
            subject: scope.subject.clone(),
            endpoint_id: ep.endpoint_id.clone(),
            placement_generation: ep.placement_generation,
            authorization_revision: wire.authorization_revision,
            privacy_revision: wire.policy_revision,
            grant_revision: scope.grant_revision,
        };
        let policy = PrivacyPolicyDocument {
            revision: wire.policy_revision,
            policy: TenantPrivacyPolicy {
                provider_mode: if ep.zero_retention {
                    ProviderMode::ApprovedZeroRetention
                } else {
                    ProviderMode::TenantApproved
                },
                ..TenantPrivacyPolicy::default()
            },
        };

        let resolved = Self {
            now_unix: wire.now_unix,
            grant,
            endpoint_id: ep.endpoint_id,
            endpoint_issuer: ep.issuer,
            endpoint_audience: ep.audience,
            endpoint_client_id: ep.client_id,
            endpoint_placement_generation: ep.placement_generation,
            endpoint_valid_until_unix: ep.valid_until_unix,
            endpoint_zero_retention: ep.zero_retention,
            tenant_enabled: wire.tenant_enabled,
            policy_revision: wire.policy_revision,
            authorization_revision: wire.authorization_revision,
            active_role_ids: wire.active_role_ids,
            active_company_ids: wire.active_company_ids,
            interactive_member: wire.interactive_member,
            grant_digest: wire.grant_digest,
            live_scope,
            policy,
        };
        authorize_proposal(&resolved.grant, &resolved.context())
            .map_err(|_| GrantResolveError::Denied)?;
        Ok(resolved)
    }
}

/// Resolves live native endpoint, grant, and membership state on every request.
pub(in crate::reports) trait GrantResolver: Sync {
    fn resolve(
        &self,
        lookup: &GrantLookup<'_>,
    ) -> impl Future<Output = Result<ResolvedNativeGrant, GrantResolveError>> + Send;
}

/// Live SpacetimeDB grant resolver calling the private
/// `resolve_ai_symbolic_intake_grant` procedure under the dedicated
/// `symbolic_proposal_intake` principal.
pub(in crate::reports) struct NativeGrantResolver {
    principal: IntakePrincipal,
    http: reqwest::Client,
}

impl NativeGrantResolver {
    pub(in crate::reports) fn new(
        principal: IntakePrincipal,
    ) -> Result<Self, IntakeCredentialError> {
        let http = hardened_http_client(NATIVE_RESOLVE_TIMEOUT_SECS)
            .map_err(|_| IntakeCredentialError::HttpClientBuild)?;
        Ok(Self { principal, http })
    }

    #[must_use]
    pub(in crate::reports) fn principal(&self) -> &IntakePrincipal {
        &self.principal
    }
}

impl GrantResolver for NativeGrantResolver {
    async fn resolve(
        &self,
        lookup: &GrantLookup<'_>,
    ) -> Result<ResolvedNativeGrant, GrantResolveError> {
        if lookup.organization_id != self.principal.organization_id
            || lookup.company_id == 0
            || !is_valid_identifier(lookup.endpoint_id)
            || !is_canonical_actor_identity(lookup.actor_identity_hex)
        {
            return Err(GrantResolveError::Denied);
        }
        let url = format!(
            "{}/v1/database/{}/call/resolve_ai_symbolic_intake_grant",
            self.principal.client.base_url(),
            self.principal.client.module(),
        );
        let args = serde_json::json!([
            lookup.organization_id,
            lookup.company_id,
            lookup.endpoint_id,
            lookup.actor_identity_hex
        ]);
        let mut response = self
            .http
            .post(url)
            .bearer_auth(self.principal.client.token())
            .json(&args)
            .send()
            .await
            .map_err(|_| GrantResolveError::Unavailable)?;

        match response.status() {
            reqwest::StatusCode::OK => {}
            reqwest::StatusCode::UNAUTHORIZED | reqwest::StatusCode::FORBIDDEN => {
                return Err(GrantResolveError::Denied);
            }
            _ => return Err(GrantResolveError::Unavailable),
        }

        if response
            .content_length()
            .is_some_and(|len| len > MAX_GRANT_RESPONSE_BYTES as u64)
        {
            return Err(GrantResolveError::Unavailable);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| GrantResolveError::Unavailable)?
        {
            if chunk.len() > MAX_GRANT_RESPONSE_BYTES.saturating_sub(bytes.len()) {
                return Err(GrantResolveError::Unavailable);
            }
            bytes.extend_from_slice(&chunk);
        }

        let encoded = unwrap_procedure_string(&bytes)?;
        let maybe_wire: Option<WireResolvedGrant> =
            serde_json::from_str(&encoded).map_err(|_| GrantResolveError::Unavailable)?;
        let wire = maybe_wire.ok_or(GrantResolveError::Denied)?;
        ResolvedNativeGrant::from_wire(lookup, self.principal.placement_generation, wire)
    }
}

/// Unwrap the HTTP procedure response from SpacetimeDB.
/// Supports both plain JSON-string procedure returns (`"..."`) and SATS-JSON
/// `Result<String, String>` sum objects (`{"ok": "..."}` / `{"err": "..."}`).
fn unwrap_procedure_string(bytes: &[u8]) -> Result<String, GrantResolveError> {
    let outer: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|_| GrantResolveError::Unavailable)?;
    match outer {
        serde_json::Value::String(inner) => Ok(inner),
        serde_json::Value::Object(mut map) => {
            if map.len() == 1 {
                if let Some(serde_json::Value::String(inner)) = map.remove("ok") {
                    return Ok(inner);
                }
                if map.contains_key("err") {
                    return Err(GrantResolveError::Denied);
                }
            }
            Err(GrantResolveError::Unavailable)
        }
        _ => Err(GrantResolveError::Unavailable),
    }
}

/// Host-owned binding pairing live native grant resolution and atomic native
/// proposal commit under one dedicated `symbolic_proposal_intake` principal.
pub(in crate::reports) struct NativeIntakeHost {
    resolver: NativeGrantResolver,
}

impl NativeIntakeHost {
    pub(in crate::reports) fn new(
        principal: IntakePrincipal,
    ) -> Result<Self, IntakeCredentialError> {
        Ok(Self {
            resolver: NativeGrantResolver::new(principal)?,
        })
    }

    #[must_use]
    pub(in crate::reports) fn principal(&self) -> &IntakePrincipal {
        self.resolver.principal()
    }

    #[must_use]
    pub(in crate::reports) fn resolver(&self) -> &NativeGrantResolver {
        &self.resolver
    }

    #[must_use]
    pub(in crate::reports) fn proposal_service(&self) -> ProposalService<NativePendingOwner<'_>> {
        ProposalService(self.resolver.principal().pending_owner())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WireResolvedGrant {
    now_unix: i64,
    grant: WireGrant,
    endpoint: WireEndpoint,
    tenant_enabled: bool,
    policy_revision: u64,
    authorization_revision: u64,
    active_role_ids: BTreeSet<u64>,
    active_company_ids: BTreeSet<u64>,
    interactive_member: bool,
    grant_digest: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WireGrant {
    scope: WireScope,
    operation: String,
    profile: String,
    expires_at_unix: i64,
    revoked: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WireScope {
    organization_id: u64,
    company_id: u64,
    actor_identity: String,
    subject: String,
    role_ids: BTreeSet<u64>,
    issuer: String,
    audience: String,
    client_id: String,
    endpoint_id: String,
    placement_generation: u64,
    authorization_revision: u64,
    privacy_revision: u64,
    grant_revision: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WireEndpoint {
    endpoint_id: String,
    issuer: String,
    audience: String,
    client_id: String,
    placement_generation: u64,
    valid_until_unix: i64,
    zero_retention: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use lumiere_policy_core::tenant_privacy::{
        recipient::{RecipientProfile, RecipientScope},
        ProtectedOperation,
    };

    const REQUEST_ID: &str = "31fd988c-312f-42f6-818a-ad8dc321bbd0";

    fn grant() -> RecipientGrant {
        RecipientGrant {
            scope: RecipientScope {
                organization_id: 7,
                company_id: 42,
                actor_identity: "a".repeat(64),
                subject: "a".repeat(64),
                role_ids: [2].into(),
                issuer: "https://id.test".into(),
                audience: "https://mcp.test/mcp".into(),
                client_id: "client".into(),
                endpoint_id: "endpoint-v1".into(),
                placement_generation: 1,
                authorization_revision: 1,
                privacy_revision: 1,
                grant_revision: 1,
            },
            operation: ProtectedOperation::ExpensePostingReviewV1,
            profile: RecipientProfile::MonthlyExpenseReviewV1,
            expires_at_unix: 200,
            revoked: false,
        }
    }

    fn pending() -> PendingProposal {
        let compiled = crate::reports::symbolic::monthly_design().unwrap();
        PendingProposal::new(&grant(), REQUEST_ID, &compiled)
            .ok()
            .unwrap()
    }

    #[test]
    fn native_handoff_matches_the_reducer_digest_and_omits_actor_and_credentials() {
        let pending = pending();
        assert_eq!(
            pending.request_key,
            "f580f702ec6b3773f4bbbb69a303847485a319f51d1dd653f8c72e4e723101d5"
        );
        assert_eq!(
            pending.request_digest,
            "d11f11024d66e31c14e93960771fb011caec639d60d32484bdb64b38abda61eb"
        );
        let args = pending.native_arguments(&grant()).ok().unwrap();
        assert_eq!(
            args,
            serde_json::json!([7,{
                "company_id":42,
                "request_id":REQUEST_ID,
                "grant_digest":"88b80d8c24c9066a1c895468093ad9ef4665d91df2dc0661393c1b641c7f25a9",
                "design_json":serde_json::to_string(&pending.design).unwrap()
            }])
        );
    }

    #[test]
    fn native_handoff_rejects_replaced_consent_and_tampered_layouts() {
        let mut pending = pending();
        let mut replaced = grant();
        replaced.scope.grant_revision += 1;
        assert!(pending.native_arguments(&replaced).is_err());
        let mut revoked = grant();
        revoked.revoked = true;
        assert!(pending.native_arguments(&revoked).is_err());
        pending.design.blocks.swap(0, 1);
        assert!(pending.native_arguments(&grant()).is_err());
    }

    #[tokio::test]
    async fn stale_tenant_placement_never_attempts_a_native_commit() {
        let client = stdb_client::StdbClient::new(
            "http://127.0.0.1:0".into(),
            "synthetic".into(),
            "synthetic".into(),
        );
        let owner = NativePendingOwner {
            client: &client,
            organization_id: 7,
            placement_generation: 2,
        };
        assert!(matches!(
            owner.commit(&grant(), pending()).await,
            Err(IntakeError::Denied)
        ));
    }

    #[test]
    fn intake_principal_rejects_empty_malformed_and_reused_browser_erp_admin_or_writer_tokens() {
        let forbidden = ForbiddenTokens {
            api_server_token: Some("api-admin-secret"),
            report_writer_token: Some("ai-spend-writer-secret"),
            browser_or_erp_tokens: &["browser-session-tok", "workos-erp-tok"],
        };
        for bad_token in [
            "",
            "   ",
            " leading-space",
            "trailing-space ",
            "has space",
            "api-admin-secret",
            "ai-spend-writer-secret",
            "browser-session-tok",
            "workos-erp-tok",
        ] {
            assert!(
                IntakePrincipal::new(
                    "https://stdb.internal",
                    "lumiere_db",
                    bad_token,
                    7,
                    1,
                    &forbidden,
                )
                .is_err(),
                "expected rejection for token {bad_token:?}"
            );
        }
        assert!(matches!(
            IntakePrincipal::new(
                "https://stdb.internal",
                "lumiere_db",
                "api-admin-secret",
                7,
                1,
                &forbidden,
            ),
            Err(IntakeCredentialError::ReusedForbiddenToken)
        ));
        assert!(matches!(
            IntakePrincipal::new(
                "https://stdb.internal",
                "lumiere_db",
                "ai-spend-writer-secret",
                7,
                1,
                &forbidden,
            ),
            Err(IntakeCredentialError::ReusedForbiddenToken)
        ));
        assert!(matches!(
            IntakePrincipal::new(
                "https://stdb.internal",
                "lumiere_db",
                "browser-session-tok",
                7,
                1,
                &forbidden,
            ),
            Err(IntakeCredentialError::ReusedForbiddenToken)
        ));
        assert!(matches!(
            IntakePrincipal::new(
                "https://stdb.internal",
                "lumiere_db",
                "dedicated-intake-tok",
                0,
                1,
                &forbidden,
            ),
            Err(IntakeCredentialError::InvalidScope)
        ));
        assert!(matches!(
            IntakePrincipal::new(
                "https://user:pass@stdb.internal",
                "lumiere_db",
                "dedicated-intake-tok",
                7,
                1,
                &forbidden,
            ),
            Err(IntakeCredentialError::InvalidEndpoint)
        ));
        let principal = IntakePrincipal::new(
            "https://stdb.internal",
            "lumiere_db",
            "dedicated-intake-tok",
            7,
            1,
            &forbidden,
        )
        .expect("dedicated intake token accepted");
        assert!(principal.matches_token("dedicated-intake-tok"));
        assert!(!principal.matches_token("other-token"));
        assert!(!format!("{principal:?}").contains("dedicated-intake-tok"));
    }

    fn native_grant_json(g: &RecipientGrant, overrides: serde_json::Value) -> serde_json::Value {
        let mut payload = serde_json::json!({
            "nowUnix": 100,
            "grant": {
                "scope": {
                    "organizationId": g.scope.organization_id,
                    "companyId": g.scope.company_id,
                    "actorIdentity": g.scope.actor_identity,
                    "subject": g.scope.subject,
                    "roleIds": g.scope.role_ids,
                    "issuer": g.scope.issuer,
                    "audience": g.scope.audience,
                    "clientId": g.scope.client_id,
                    "endpointId": g.scope.endpoint_id,
                    "placementGeneration": g.scope.placement_generation,
                    "authorizationRevision": g.scope.authorization_revision,
                    "privacyRevision": g.scope.privacy_revision,
                    "grantRevision": g.scope.grant_revision
                },
                "operation": "expense_posting_review_v1",
                "profile": "monthly_expense_review_v1",
                "expiresAtUnix": g.expires_at_unix,
                "revoked": g.revoked
            },
            "endpoint": {
                "endpointId": g.scope.endpoint_id,
                "issuer": g.scope.issuer,
                "audience": g.scope.audience,
                "clientId": g.scope.client_id,
                "placementGeneration": g.scope.placement_generation,
                "validUntilUnix": 250,
                "zeroRetention": true
            },
            "tenantEnabled": true,
            "policyRevision": g.scope.privacy_revision,
            "authorizationRevision": g.scope.authorization_revision,
            "activeRoleIds": g.scope.role_ids,
            "activeCompanyIds": [g.scope.company_id],
            "interactiveMember": true,
            "grantDigest": g.fingerprint().unwrap()
        });
        if let (Some(base), Some(patch)) = (payload.as_object_mut(), overrides.as_object()) {
            for (k, v) in patch {
                base.insert(k.clone(), v.clone());
            }
        }
        payload
    }

    #[tokio::test]
    async fn native_grant_resolver_verifies_digest_placement_and_envelope_variants() {
        use axum::{
            extract::State,
            http::{header, HeaderMap, StatusCode},
            response::IntoResponse,
            routing::post,
            Json, Router,
        };
        use std::sync::{Arc, Mutex};

        let mode = Arc::new(Mutex::new(String::from("ok-string")));
        let seen_auth = Arc::new(Mutex::new(Vec::<String>::new()));
        let g = grant();
        let g_clone = g.clone();
        let mode_clone = mode.clone();
        let seen_clone = seen_auth.clone();

        let app = Router::new()
            .route(
                "/v1/database/lumiere_test/call/resolve_ai_symbolic_intake_grant",
                post(
                    move |headers: HeaderMap,
                          State((m, seen, g)): State<(
                        Arc<Mutex<String>>,
                        Arc<Mutex<Vec<String>>>,
                        RecipientGrant,
                    )>,
                          Json(args): Json<serde_json::Value>| async move {
                        if let Some(auth) = headers
                            .get(header::AUTHORIZATION)
                            .and_then(|v| v.to_str().ok())
                        {
                            seen.lock().unwrap().push(auth.to_owned());
                        }
                        assert_eq!(
                            args,
                            serde_json::json!([7, 42, "endpoint-v1", "a".repeat(64)])
                        );
                        let current = m.lock().unwrap().clone();
                        match current.as_str() {
                            "ok-string" => {
                                let inner =
                                    native_grant_json(&g, serde_json::json!({})).to_string();
                                (StatusCode::OK, Json(serde_json::Value::String(inner)))
                                    .into_response()
                            }
                            "ok-sats-result" => {
                                let inner =
                                    native_grant_json(&g, serde_json::json!({})).to_string();
                                (StatusCode::OK, Json(serde_json::json!({ "ok": inner })))
                                    .into_response()
                            }
                            "null" => (
                                StatusCode::OK,
                                Json(serde_json::Value::String("null".into())),
                            )
                                .into_response(),
                            "sats-err" => (
                                StatusCode::OK,
                                Json(serde_json::json!({ "err": "symbolic proposal denied" })),
                            )
                                .into_response(),
                            "bad-digest" => {
                                let inner = native_grant_json(
                                    &g,
                                    serde_json::json!({ "grantDigest": "0".repeat(64) }),
                                )
                                .to_string();
                                (StatusCode::OK, Json(serde_json::Value::String(inner)))
                                    .into_response()
                            }
                            "wrong-placement" => {
                                let mut stale = g.clone();
                                stale.scope.placement_generation = 2;
                                let inner =
                                    native_grant_json(&stale, serde_json::json!({})).to_string();
                                (StatusCode::OK, Json(serde_json::Value::String(inner)))
                                    .into_response()
                            }
                            "revoked" => {
                                let mut rev = g.clone();
                                rev.revoked = true;
                                let inner =
                                    native_grant_json(&rev, serde_json::json!({})).to_string();
                                (StatusCode::OK, Json(serde_json::Value::String(inner)))
                                    .into_response()
                            }
                            "redirect" => (
                                StatusCode::FOUND,
                                [(header::LOCATION, "http://127.0.0.1:9/leak")],
                            )
                                .into_response(),
                            "oversized" => (
                                StatusCode::OK,
                                Json(serde_json::Value::String(
                                    "x".repeat(MAX_GRANT_RESPONSE_BYTES + 16),
                                )),
                            )
                                .into_response(),
                            _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
                        }
                    },
                ),
            )
            .with_state((mode_clone, seen_clone, g_clone));

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let principal = IntakePrincipal::new(
            &format!("http://{addr}"),
            "lumiere_test",
            "dedicated-intake-token",
            7,
            1,
            &ForbiddenTokens::default(),
        )
        .unwrap();
        let resolver = NativeGrantResolver::new(principal).unwrap();
        let actor = "a".repeat(64);
        let lookup = GrantLookup {
            organization_id: 7,
            company_id: 42,
            endpoint_id: "endpoint-v1",
            actor_identity_hex: &actor,
        };

        // Plain JSON string response succeeds
        let resolved = resolver.resolve(&lookup).await.expect("ok-string resolves");
        assert_eq!(resolved.grant_digest, g.fingerprint().unwrap());

        // SATS-JSON Result::Ok envelope succeeds
        *mode.lock().unwrap() = "ok-sats-result".into();
        let resolved = resolver
            .resolve(&lookup)
            .await
            .expect("ok-sats-result resolves");
        assert_eq!(resolved.grant_digest, g.fingerprint().unwrap());

        // Denied cases
        for case in [
            "null",
            "sats-err",
            "bad-digest",
            "wrong-placement",
            "revoked",
        ] {
            *mode.lock().unwrap() = case.into();
            assert_eq!(
                resolver.resolve(&lookup).await.err(),
                Some(GrantResolveError::Denied),
                "expected Denied for {case}"
            );
        }

        // Unavailable cases (redirect / oversized / 500)
        for case in ["redirect", "oversized", "server-err"] {
            *mode.lock().unwrap() = case.into();
            assert_eq!(
                resolver.resolve(&lookup).await.err(),
                Some(GrantResolveError::Unavailable),
                "expected Unavailable for {case}"
            );
        }

        // All calls used the exact dedicated intake token
        let auths = seen_auth.lock().unwrap();
        assert!(!auths.is_empty());
        assert!(auths.iter().all(|a| a == "Bearer dedicated-intake-token"));

        server.abort();
    }
}
