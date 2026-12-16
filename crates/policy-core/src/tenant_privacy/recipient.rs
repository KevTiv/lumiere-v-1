//! Additional restrictions on accepting a layout from a registered external client.
//! Inputs come from trusted authority owners. None are deserializable request DTOs.
//! The existing privacy flag and actor-only protected operations remain unchanged.

use super::{
    canonical_actor_identity, PrivacyPolicyDocument, ProtectedOperation, ProviderMode, MAX_REVISION,
};
use std::collections::BTreeSet;

/// Exact identity and policy snapshot for one user's grant to one client.
/// The authority advances the grant revision on every disconnect or replacement.
#[derive(Clone, PartialEq, Eq)]
pub struct RecipientScope {
    pub organization_id: u64,
    pub company_id: u64,
    pub actor_identity: String,
    pub role_ids: BTreeSet<u64>,
    pub issuer: String,
    pub audience: String,
    pub client_id: String,
    pub subject: String,
    pub endpoint_id: String,
    pub placement_generation: u64,
    pub authorization_revision: u64,
    pub privacy_revision: u64,
    pub grant_revision: u64,
}

impl RecipientScope {
    fn valid(&self) -> bool {
        self.organization_id > 0
            && self.company_id > 0
            && canonical_actor_identity(&self.actor_identity)
            && !self.role_ids.contains(&0)
            && self.placement_generation > 0
            && self.authorization_revision > 0
            && (1..=MAX_REVISION).contains(&self.privacy_revision)
            && self.grant_revision > 0
            && [
                &self.issuer,
                &self.audience,
                &self.client_id,
                &self.subject,
                &self.endpoint_id,
            ]
            .into_iter()
            .all(|id| {
                !id.is_empty()
                    && id.len() <= 512
                    && id.bytes().all(|b| b.is_ascii_graphic() && b != b'*')
            })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecipientProfile {
    MonthlyExpenseReviewV1,
}

/// Read from the current grant owner on every call, retry and pending acceptance.
#[derive(Clone)]
pub struct RecipientGrant {
    pub scope: RecipientScope,
    pub operation: ProtectedOperation,
    pub profile: RecipientProfile,
    pub expires_at_unix: i64,
    pub revoked: bool,
}

impl RecipientGrant {
    /// Bind an unbound proposal to the precise consent under which it arrived.
    /// Revocation and expiry must still be checked live with `authorize_proposal`.
    pub fn fingerprint(&self) -> Result<String, &'static str> {
        use sha2::{Digest, Sha256};
        let s = &self.scope;
        let bytes = serde_json::to_vec(&(
            (
                s.organization_id,
                s.company_id,
                &s.actor_identity,
                &s.role_ids,
            ),
            (
                &s.issuer,
                &s.audience,
                &s.subject,
                &s.client_id,
                &s.endpoint_id,
            ),
            (
                s.placement_generation,
                s.authorization_revision,
                s.privacy_revision,
                s.grant_revision,
            ),
            self.expires_at_unix,
        ))
        .map_err(|_| "invalid grant fingerprint")?;
        Ok(format!(
            "{:x}",
            Sha256::new()
                .chain_update(b"lumiere:proposal-grant:v1\0")
                .chain_update(bytes)
                .finalize()
        ))
    }
}

/// Independent deployment verification for the exact registered endpoint.
/// A client assertion or tenant preference cannot supply this evidence.
#[derive(Clone, Copy)]
pub struct VerifiedEndpoint<'a> {
    pub endpoint_id: &'a str,
    pub valid_until_unix: i64,
    pub zero_retention: bool,
}

/// Rebuild after validating the OAuth token and resolving current actor membership.
/// Do not derive the live scope or authoring authority from the grant itself.
pub struct RecipientContext<'a> {
    pub scope: &'a RecipientScope,
    pub policy: &'a PrivacyPolicyDocument,
    pub now_unix: i64,
    pub active_human_member: bool,
    /// Explicit tenant opt-in for this client and purpose. Missing means disabled.
    pub proposal_enabled: bool,
    /// Current authority to propose this layout, independent of report read grants.
    pub may_author: bool,
    pub endpoint: Option<VerifiedEndpoint<'a>>,
}

/// No scope details or underlying policy reasons cross the client boundary.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecipientDenied;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecipientRequest {
    ProposeLayout,
    Summary,
    SelectedRecords,
    ProtectedDocument,
}

/// Check a single external action. No operation permits even a partial result
/// to be disclosed. A future derived release requires a separate operation,
/// grant and atomic cross-client disclosure accounting before any data access.
pub fn authorize_recipient(
    grant: &RecipientGrant,
    current: &RecipientContext<'_>,
    request: RecipientRequest,
) -> Result<(), RecipientDenied> {
    match request {
        RecipientRequest::ProposeLayout => authorize_proposal(grant, current),
        RecipientRequest::Summary
        | RecipientRequest::SelectedRecords
        | RecipientRequest::ProtectedDocument => Err(RecipientDenied),
    }
}

/// Authorizes only intake of a bounded, unbound monthly expense layout.
/// No report read, execution, or data export permission follows from success.
pub fn authorize_proposal(
    grant: &RecipientGrant,
    current: &RecipientContext<'_>,
) -> Result<(), RecipientDenied> {
    if !current.proposal_enabled
        || !current.active_human_member
        || !current.may_author
        || grant.revoked
        || current.now_unix <= 0
        || grant.expires_at_unix <= current.now_unix
        || grant.operation != ProtectedOperation::ExpensePostingReviewV1
        || grant.profile != RecipientProfile::MonthlyExpenseReviewV1
        || &grant.scope != current.scope
        || !current.scope.valid()
        || current.policy.revision != current.scope.privacy_revision
        || current.policy.policy.validate().is_err()
    {
        return Err(RecipientDenied);
    }

    let endpoint = current.endpoint.ok_or(RecipientDenied)?;
    if endpoint.endpoint_id != current.scope.endpoint_id
        || endpoint.valid_until_unix <= current.now_unix
    {
        return Err(RecipientDenied);
    }

    let roles: Vec<_> = current.scope.role_ids.iter().copied().collect();
    let effective = current
        .policy
        .for_actor(&roles, &current.scope.actor_identity);
    match effective.provider_mode {
        ProviderMode::PrivateOnly => Err(RecipientDenied),
        ProviderMode::ApprovedZeroRetention if !endpoint.zero_retention => Err(RecipientDenied),
        ProviderMode::TenantApproved | ProviderMode::ApprovedZeroRetention => Ok(()),
    }
}

#[cfg(test)]
mod tests;
