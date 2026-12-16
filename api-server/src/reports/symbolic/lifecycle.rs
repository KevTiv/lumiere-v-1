//! Translate an authorized, unbound proposal into a pending receipt. There is
//! deliberately no live owner until a native proposal capability is admitted.
//! Only the owner can atomically check revocation, deduplicate, audit and commit.

use std::future::Future;

use lumiere_policy_core::{
    symbolic::DesignV1,
    tenant_privacy::recipient::{authorize_proposal, RecipientContext, RecipientGrant},
};
use serde::Serialize;
use sha2::{Digest, Sha256};

use super::{
    compiler::CompiledDesign,
    mcp::{IntakeError, ProposalIntake},
};

/// Unbound personal draft. A receipt is neither confirmation nor a run.
#[derive(PartialEq, Eq)]
pub(super) struct PendingProposal {
    pub request_key: String,
    pub request_digest: String,
    pub design: DesignV1,
    grant_digest: String,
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
    fn grant_digest(grant: &RecipientGrant) -> Result<String, IntakeError> {
        let s = &grant.scope;
        fingerprint(
            b"lumiere:proposal-grant:v1\0",
            &(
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
                grant.expires_at_unix,
            ),
        )
    }

    fn new(
        grant: &RecipientGrant,
        id: &str,
        compiled: &CompiledDesign,
    ) -> Result<Self, IntakeError> {
        let s = &grant.scope;
        let design = compiled.unbound_design().map_err(|_| IntakeError::Denied)?;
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
        let grant_digest = Self::grant_digest(grant)?;
        let request_digest = fingerprint(
            b"lumiere:proposal-content:v1\0",
            &(&request_key, &design, &grant_digest),
        )?;
        Ok(Self {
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
        if self.grant_digest != Self::grant_digest(grant)? {
            return Err(IntakeError::Denied);
        }
        let expected = fingerprint(
            b"lumiere:proposal-content:v1\0",
            &(&self.request_key, &self.design, &self.grant_digest),
        )?;
        if self.request_digest != expected {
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
pub(super) trait PendingOwner: Sync {
    fn commit(
        &self,
        grant: &RecipientGrant,
        pending: PendingProposal,
    ) -> impl Future<Output = Result<(), IntakeError>> + Send;
}

pub(super) struct ProposalService<Owner>(pub Owner);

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
