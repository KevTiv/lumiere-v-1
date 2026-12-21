use anyhow::Result;
use async_trait::async_trait;
use stdb_client::StdbClient;

use super::ReconciledOutcome;
use crate::ai_spend::{
    self, AcceptAttemptRequest, AttemptResult, PriceSnapshot, ProviderAttempt,
    ProviderRecoveryAction, ReconcileAttemptRequest, RecoverAttemptRequest, RecoveryAttribution,
    Reservation, ReserveRequest, SpendBudget, SpendReader,
};

/// Persistence operations needed for admission; implemented over SpacetimeDB
/// in production and in memory for tests.
#[async_trait]
pub(crate) trait SpendLedger: Send + Sync {
    async fn budget(
        &self,
        organization_id: u64,
        agent_id: u64,
        period: &str,
    ) -> Result<Option<SpendBudget>>;
    async fn latest_price_snapshot(
        &self,
        organization_id: u64,
        agent_id: u64,
        provider: &str,
        model: &str,
        currency: &str,
    ) -> Result<Option<PriceSnapshot>>;
    async fn reservation(
        &self,
        organization_id: u64,
        run_id: u64,
        request_key: &str,
    ) -> Result<Option<Reservation>>;
    async fn reserve(&self, request: &ReserveRequest) -> Result<()>;
    async fn settle(
        &self,
        organization_id: u64,
        reservation_id: u64,
        input_tokens: u32,
        output_tokens: u32,
    ) -> Result<()>;
    async fn provider_attempt(
        &self,
        organization_id: u64,
        run_id: u64,
        request_key: &str,
    ) -> Result<Option<ProviderAttempt>>;
    async fn accept_attempt(&self, request: &AcceptAttemptRequest) -> Result<()>;
    async fn mark_attempt_dispatched(&self, organization_id: u64, attempt_id: u64) -> Result<()>;
    async fn record_attempt_result(
        &self,
        organization_id: u64,
        result: &AttemptResult,
    ) -> Result<()>;
    async fn reconcile_attempt(
        &self,
        organization_id: u64,
        attempt_id: u64,
        outcome: ReconciledOutcome,
        input_tokens: u32,
        output_tokens: u32,
        resolution: &str,
        actor_identity: &str,
        approval_id: &str,
    ) -> Result<()>;
    async fn recover_attempt(
        &self,
        organization_id: u64,
        attempt_id: u64,
        action: ProviderRecoveryAction,
        resolution: &str,
        actor_identity: &str,
        approval_id: &str,
    ) -> Result<()>;
}

/// Writes through the gateway principal; reads through the dedicated
/// `AI_SPEND_READ_STDB_TOKEN` principal.
pub(crate) struct StdbSpendLedger<'a> {
    pub writer: &'a StdbClient,
    pub reader: &'a StdbClient,
}

#[async_trait]
impl SpendLedger for StdbSpendLedger<'_> {
    async fn budget(
        &self,
        organization_id: u64,
        agent_id: u64,
        period: &str,
    ) -> Result<Option<SpendBudget>> {
        let reader = SpendReader::new(self.reader);
        if let Some(budget) = reader.budget(organization_id, agent_id, period).await? {
            return Ok(Some(budget));
        }
        // Only the approved managed enrollment can renew its pinned allowance.
        // This reducer never grants actions, creates agents or resets settled spend.
        self.writer
            .call_reducer(stdb_client::reducer_call!(
                "ensure_ai_managed_allowance",
                serde_json::json!([organization_id, agent_id]),
            ))
            .await?;
        reader.budget(organization_id, agent_id, period).await
    }

    async fn latest_price_snapshot(
        &self,
        organization_id: u64,
        agent_id: u64,
        provider: &str,
        model: &str,
        currency: &str,
    ) -> Result<Option<PriceSnapshot>> {
        SpendReader::new(self.reader)
            .latest_price_snapshot(organization_id, agent_id, provider, model, currency)
            .await
    }

    async fn reservation(
        &self,
        organization_id: u64,
        run_id: u64,
        request_key: &str,
    ) -> Result<Option<Reservation>> {
        SpendReader::new(self.reader)
            .reservation(organization_id, run_id, request_key)
            .await
    }

    async fn reserve(&self, request: &ReserveRequest) -> Result<()> {
        ai_spend::reserve(self.writer, request).await
    }

    async fn provider_attempt(
        &self,
        organization_id: u64,
        run_id: u64,
        request_key: &str,
    ) -> Result<Option<ProviderAttempt>> {
        SpendReader::new(self.reader)
            .provider_attempt(organization_id, run_id, request_key)
            .await
    }

    async fn accept_attempt(&self, request: &AcceptAttemptRequest) -> Result<()> {
        ai_spend::accept_provider_attempt(self.writer, request).await
    }

    async fn mark_attempt_dispatched(&self, organization_id: u64, attempt_id: u64) -> Result<()> {
        ai_spend::mark_provider_attempt_dispatched(self.writer, organization_id, attempt_id).await
    }

    async fn record_attempt_result(
        &self,
        organization_id: u64,
        result: &AttemptResult,
    ) -> Result<()> {
        ai_spend::record_provider_attempt_result(self.writer, organization_id, result).await
    }

    async fn reconcile_attempt(
        &self,
        organization_id: u64,
        attempt_id: u64,
        outcome: ReconciledOutcome,
        input_tokens: u32,
        output_tokens: u32,
        resolution: &str,
        actor_identity: &str,
        approval_id: &str,
    ) -> Result<()> {
        ai_spend::reconcile_provider_attempt(
            self.writer,
            &ReconcileAttemptRequest {
                organization_id,
                attempt_id,
                status: outcome.status(),
                input_tokens,
                output_tokens,
                attribution: RecoveryAttribution {
                    actor_identity: actor_identity.into(),
                    approval_id: approval_id.into(),
                    resolution: resolution.into(),
                },
            },
        )
        .await
    }

    async fn recover_attempt(
        &self,
        organization_id: u64,
        attempt_id: u64,
        action: ProviderRecoveryAction,
        resolution: &str,
        actor_identity: &str,
        approval_id: &str,
    ) -> Result<()> {
        ai_spend::recover_provider_attempt(
            self.writer,
            &RecoverAttemptRequest {
                organization_id,
                attempt_id,
                action,
                attribution: RecoveryAttribution {
                    actor_identity: actor_identity.into(),
                    approval_id: approval_id.into(),
                    resolution: resolution.into(),
                },
            },
        )
        .await
    }

    async fn settle(
        &self,
        organization_id: u64,
        reservation_id: u64,
        input_tokens: u32,
        output_tokens: u32,
    ) -> Result<()> {
        ai_spend::settle(
            self.writer,
            organization_id,
            reservation_id,
            input_tokens,
            output_tokens,
        )
        .await
    }
}
