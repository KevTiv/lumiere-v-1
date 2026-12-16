//! Translate an authorized, unbound proposal into a pending receipt. The
//! registered intake worker has no report or approval path through this adapter.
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

/// A dedicated service binding, selected for the verified tenant and placement
/// by the trusted host. A browser credential or the incoming OAuth token must
/// never be used to construct this client.
pub(super) struct NativePendingOwner<'a> {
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
        let transport = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(20))
            .build()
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
}
