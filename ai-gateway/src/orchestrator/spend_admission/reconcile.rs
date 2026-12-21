use anyhow::{bail, Context, Result};

use super::super::model_configuration::ModelProfile;
use super::SpendLedger;
use crate::ai_spend::{
    ProviderAttempt, ProviderRecoveryAction, Reservation, ATTEMPT_ABANDONED, ATTEMPT_ACCEPTED,
    ATTEMPT_DISPATCHED, ATTEMPT_FAILED, ATTEMPT_NOTE_MAX_LEN, ATTEMPT_OUTCOME_UNKNOWN,
    ATTEMPT_SUCCEEDED, STATUS_RELEASED, STATUS_RESERVED, STATUS_SETTLED,
};

/// Trusted run and agent facts the reservation is bound to.
#[derive(Clone, Debug)]
pub(in crate::orchestrator) struct SpendBinding {
    pub organization_id: u64,
    pub company_id: u64,
    pub agent_id: u64,
    pub run_id: u64,
    pub provider: String,
    pub model: String,
    pub agent_max_tokens: u32,
    pub context_window: u32,
}

/// Operator-supplied, exact identity and known usage for resolving one
/// ambiguous provider effect. Reconciliation never authorizes provider I/O.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::orchestrator) struct ProviderAttemptReconciliation {
    pub request_key: String,
    pub reservation_id: u64,
    pub attempt_id: u64,
    pub outcome: ReconciledOutcome,
    pub input_tokens: u32,
    pub output_tokens: u32,
    pub resolution: String,
    pub actor_identity: String,
    pub approval_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::orchestrator) struct AcceptedAttemptAbandonment {
    pub request_key: String,
    pub reservation_id: u64,
    pub attempt_id: u64,
    pub resolution: String,
    pub actor_identity: String,
    pub approval_id: String,
}

/// A provider outcome established outside the request transport, for example
/// from a provider usage log or support response.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ReconciledOutcome {
    Succeeded,
    Failed,
}

impl ReconciledOutcome {
    pub(super) fn status(self) -> &'static str {
        match self {
            Self::Succeeded => ATTEMPT_SUCCEEDED,
            Self::Failed => ATTEMPT_FAILED,
        }
    }
}

/// Resolve an ambiguous provider attempt and settle its reservation.
///
/// The SpacetimeDB reducers remain the transition and spend authorities. This
/// function adds gateway-side exact-binding checks, verifies the committed
/// result before settlement, and deliberately contains no dispatch path.
/// Retrying the same request is safe when reconciliation committed but
/// settlement or its response was lost.
pub(in crate::orchestrator) async fn reconcile_provider_spend(
    ledger: &dyn SpendLedger,
    binding: &SpendBinding,
    request: &ProviderAttemptReconciliation,
) -> Result<()> {
    if binding.organization_id == 0
        || binding.company_id == 0
        || binding.agent_id == 0
        || binding.run_id == 0
    {
        bail!("spend reconciliation requires organization, company, agent and durable run ids");
    }
    if request.reservation_id == 0 || request.attempt_id == 0 {
        bail!("spend reconciliation requires exact reservation and attempt ids");
    }
    let resolution = request.resolution.trim();
    for (label, value, max) in [
        ("operator resolution", resolution, ATTEMPT_NOTE_MAX_LEN),
        ("actor identity", request.actor_identity.trim(), 160),
        ("approval id", request.approval_id.trim(), 160),
    ] {
        if value.is_empty() || value.len() > max || value.chars().any(char::is_control) {
            bail!("spend reconciliation requires a valid {label}");
        }
    }

    let reservation = ledger
        .reservation(
            binding.organization_id,
            binding.run_id,
            &request.request_key,
        )
        .await?
        .context("spend reconciliation reservation was not found")?;
    ensure_reconciliation_reservation(&reservation, binding, request)?;

    let mut attempt = ledger
        .provider_attempt(
            binding.organization_id,
            binding.run_id,
            &request.request_key,
        )
        .await?
        .context("spend reconciliation provider attempt was not found")?;
    ensure_reconciliation_attempt_binding(&attempt, binding, request)?;
    if attempt.status == ATTEMPT_DISPATCHED {
        ledger
            .recover_attempt(
                binding.organization_id,
                request.attempt_id,
                ProviderRecoveryAction::MarkOutcomeUnknown,
                resolution,
                request.actor_identity.trim(),
                request.approval_id.trim(),
            )
            .await?;
        attempt = ledger
            .provider_attempt(
                binding.organization_id,
                binding.run_id,
                &request.request_key,
            )
            .await?
            .context("recovered provider attempt is not visible")?;
        ensure_reconciliation_attempt_binding(&attempt, binding, request)?;
    }
    ensure_reconciliation_attempt_state(&attempt, request)?;
    if reservation.status == STATUS_SETTLED && attempt.status == ATTEMPT_OUTCOME_UNKNOWN {
        bail!("an unknown provider attempt cannot be reconciled against already settled spend");
    }

    ledger
        .reconcile_attempt(
            binding.organization_id,
            request.attempt_id,
            request.outcome,
            request.input_tokens,
            request.output_tokens,
            resolution,
            request.actor_identity.trim(),
            request.approval_id.trim(),
        )
        .await?;

    // Never settle merely because the reconciliation call returned. Confirm
    // the exact durable attempt transition and usage first.
    let committed = ledger
        .provider_attempt(
            binding.organization_id,
            binding.run_id,
            &request.request_key,
        )
        .await?
        .context("reconciled provider attempt is not visible")?;
    if committed.id != request.attempt_id
        || committed.reservation_id != request.reservation_id
        || committed.status != request.outcome.status()
        || committed.input_tokens != request.input_tokens
        || committed.output_tokens != request.output_tokens
        || committed.resolution.as_deref() != Some(resolution)
        || committed.reconciliation_actor.as_deref() != Some(request.actor_identity.trim())
        || committed.reconciliation_approval_id.as_deref() != Some(request.approval_id.trim())
    {
        bail!("reconciled provider attempt does not match the requested outcome");
    }

    ledger
        .settle(
            binding.organization_id,
            request.reservation_id,
            request.input_tokens,
            request.output_tokens,
        )
        .await
        .context("provider attempt reconciled but spend settlement remains incomplete")
}

/// Abandon a durable intent that never claimed dispatch. This is the only
/// recovery for `accepted`: the request is not resumed because its provider
/// payload was not durably hashed, and the reservation is released atomically
/// by the authoritative recovery reducer.
pub(in crate::orchestrator) async fn abandon_accepted_provider_spend(
    ledger: &dyn SpendLedger,
    binding: &SpendBinding,
    request: &AcceptedAttemptAbandonment,
) -> Result<()> {
    let resolution = request.resolution.trim();
    if binding.organization_id == 0
        || binding.company_id == 0
        || binding.agent_id == 0
        || binding.run_id == 0
        || request.reservation_id == 0
        || request.attempt_id == 0
        || resolution.is_empty()
        || resolution.len() > ATTEMPT_NOTE_MAX_LEN
        || resolution.chars().any(char::is_control)
        || request.actor_identity.trim().is_empty()
        || request.actor_identity.trim().len() > 160
        || request.approval_id.trim().is_empty()
        || request.approval_id.trim().len() > 160
    {
        bail!("accepted attempt abandonment requires exact binding and attribution");
    }
    let reservation = ledger
        .reservation(
            binding.organization_id,
            binding.run_id,
            &request.request_key,
        )
        .await?
        .context("abandonment reservation was not found")?;
    if reservation.id != request.reservation_id
        || reservation.company_id != binding.company_id
        || reservation.agent_id != binding.agent_id
        || reservation.provider != binding.provider
        || reservation.model != binding.model
        || !matches!(
            reservation.status.as_str(),
            STATUS_RESERVED | STATUS_RELEASED
        )
    {
        bail!("abandonment reservation does not match the trusted binding");
    }
    let attempt = ledger
        .provider_attempt(
            binding.organization_id,
            binding.run_id,
            &request.request_key,
        )
        .await?
        .context("abandonment provider attempt was not found")?;
    if attempt.id != request.attempt_id
        || attempt.reservation_id != request.reservation_id
        || attempt.company_id != binding.company_id
        || attempt.agent_id != binding.agent_id
        || attempt.provider != binding.provider
        || attempt.model != binding.model
        || !matches!(
            attempt.status.as_str(),
            ATTEMPT_ACCEPTED | ATTEMPT_ABANDONED
        )
    {
        bail!("only the exact accepted pre-dispatch attempt can be abandoned");
    }
    ledger
        .recover_attempt(
            binding.organization_id,
            request.attempt_id,
            ProviderRecoveryAction::AbandonAccepted,
            resolution,
            request.actor_identity.trim(),
            request.approval_id.trim(),
        )
        .await
}

fn ensure_reconciliation_reservation(
    reservation: &Reservation,
    binding: &SpendBinding,
    request: &ProviderAttemptReconciliation,
) -> Result<()> {
    if reservation.id != request.reservation_id
        || reservation.company_id != binding.company_id
        || reservation.agent_id != binding.agent_id
        || reservation.provider != binding.provider
        || reservation.model != binding.model
        || !matches!(
            reservation.status.as_str(),
            STATUS_RESERVED | STATUS_SETTLED
        )
    {
        bail!("spend reconciliation reservation does not match the trusted binding");
    }
    if request.input_tokens > reservation.input_token_allowance
        || request.output_tokens > reservation.output_token_allowance
    {
        bail!("reconciled usage exceeds the reservation allowance");
    }
    Ok(())
}

fn ensure_reconciliation_attempt_binding(
    attempt: &ProviderAttempt,
    binding: &SpendBinding,
    request: &ProviderAttemptReconciliation,
) -> Result<()> {
    if attempt.id != request.attempt_id
        || attempt.reservation_id != request.reservation_id
        || attempt.company_id != binding.company_id
        || attempt.agent_id != binding.agent_id
        || attempt.provider != binding.provider
        || attempt.model != binding.model
    {
        bail!("spend reconciliation attempt does not match the trusted binding");
    }
    Ok(())
}

fn ensure_reconciliation_attempt_state(
    attempt: &ProviderAttempt,
    request: &ProviderAttemptReconciliation,
) -> Result<()> {
    if attempt.status == ATTEMPT_OUTCOME_UNKNOWN {
        return Ok(());
    }
    // This exact terminal state may be a replay after the reconciliation
    // committed and settlement failed. The reducer checks the resolution too.
    if attempt.status == request.outcome.status()
        && attempt.input_tokens == request.input_tokens
        && attempt.output_tokens == request.output_tokens
    {
        return Ok(());
    }
    bail!(
        "provider attempt is {}; accepted attempts must be abandoned and only dispatched attempts may recover to outcome_unknown",
        attempt.status
    )
}

/// Build a [`SpendBinding`] from a resolved agent and durable run context.
///
/// Returns an error if `context_window` is zero (spend admission requires it
/// for allowance calculation) or if `organization_id` / `company_id` are zero.
/// The `run_id` may be zero here; [`super::SpendAdmittedLlm`] will reject it at
/// construction time if it is still zero when the binding is consumed.
pub(in crate::orchestrator) fn spend_binding_from_agent(
    agent: &crate::ai_agent::ResolvedAgentConfig,
    organization_id: u64,
    company_id: u64,
    run_id: u64,
) -> anyhow::Result<SpendBinding> {
    if organization_id == 0 || company_id == 0 {
        bail!("organization and company are required for spend admission");
    }
    if agent.context_window == 0 {
        bail!(
            "agent {} has no context_window configured; spend admission requires it",
            agent.agent_id
        );
    }
    Ok(SpendBinding {
        organization_id,
        company_id,
        agent_id: agent.agent_id,
        run_id,
        provider: agent.provider.clone(),
        model: agent.model.clone(),
        agent_max_tokens: agent.max_tokens,
        context_window: agent.context_window,
    })
}

/// Build a spend binding for a resolved intelligence model profile.
///
/// The agent remains the budget/rate-limit owner; provider/model/context are
/// selected by versioned intelligence policy rather than by workflow code.
pub(in crate::orchestrator) fn spend_binding_for_profile(
    agent: &crate::ai_agent::ResolvedAgentConfig,
    profile: &ModelProfile,
    organization_id: u64,
    company_id: u64,
    run_id: u64,
) -> anyhow::Result<SpendBinding> {
    if organization_id == 0 || company_id == 0 {
        bail!("organization and company are required for spend admission");
    }
    if !agent.allowed_models.is_empty()
        && !agent
            .allowed_models
            .iter()
            .any(|model| model.eq_ignore_ascii_case(&profile.model))
    {
        bail!(
            "configured model profile '{}' selects model '{}' outside agent allowed_models",
            profile.reference.stable_ref(),
            profile.model
        );
    }
    if profile.context_window == 0 || profile.max_tokens == 0 {
        bail!("configured model profile requires positive token limits");
    }
    Ok(SpendBinding {
        organization_id,
        company_id,
        agent_id: agent.agent_id,
        run_id,
        provider: profile.provider.clone(),
        model: profile.model.clone(),
        agent_max_tokens: profile.max_tokens.min(agent.max_tokens),
        context_window: profile.context_window,
    })
}
