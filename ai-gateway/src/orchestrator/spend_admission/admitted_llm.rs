use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU32, Ordering},
        Arc, Mutex, OnceLock, Weak,
    },
    time::Duration,
};

use anyhow::{bail, Context, Result};
use async_trait::async_trait;
use chrono::{DateTime, Utc};

use super::super::budget_park::{
    next_window_start, required_units, AdmittedBinding, BudgetBlocked,
};
use super::super::model_configuration::ModelProfile;
use super::{SpendBinding, SpendLedger};
use crate::ai_spend::{
    allowance, billing_period, request_key, AcceptAttemptRequest, Allowance, AttemptResult,
    ProviderAttempt, RequestKind, Reservation, ReserveRequest, ATTEMPT_ACCEPTED, STATUS_RESERVED,
};
use crate::providers::llm::{
    CompletionTermination, LlmCompletion, LlmMessage, LlmRequest, LlmResponse, ProviderRejection,
};

pub(in crate::orchestrator) struct SpendAdmittedLlm<'a> {
    inner: &'a dyn LlmCompletion,
    ledger: &'a dyn SpendLedger,
    binding: SpendBinding,
    clock: fn() -> DateTime<Utc>,
    call_scope: u32,
    next_call: AtomicU32,
    pub(super) profile_limits: Option<(Arc<tokio::sync::Semaphore>, Duration)>,
}

/// A dispatched attempt needs reconciliation before any retry or fallback.
/// Retain the typed marker through anyhow contexts, including persistence errors.
#[derive(Debug, thiserror::Error)]
#[error("provider attempt requires reconciliation: {0}")]
pub(in crate::orchestrator) struct UnresolvedProviderAttempt(#[source] pub(super) anyhow::Error);

type ProfilePermits = HashMap<(u64, String), (u32, Weak<tokio::sync::Semaphore>)>;
static PROFILE_PERMITS: OnceLock<Mutex<ProfilePermits>> = OnceLock::new();

impl<'a> SpendAdmittedLlm<'a> {
    pub fn new(
        inner: &'a dyn LlmCompletion,
        ledger: &'a dyn SpendLedger,
        binding: SpendBinding,
    ) -> Result<Self> {
        Self::with_clock_and_scope(inner, ledger, binding, Utc::now, 0)
    }

    pub fn new_scoped(
        inner: &'a dyn LlmCompletion,
        ledger: &'a dyn SpendLedger,
        binding: SpendBinding,
        call_scope: u32,
    ) -> Result<Self> {
        Self::with_clock_and_scope(inner, ledger, binding, Utc::now, call_scope)
    }

    /// Enforce immutable profile limits across concurrent runs in this gateway.
    /// Each replica has its own permits; durable spend admission remains global.
    pub fn with_profile_limits(mut self, profile: &ModelProfile) -> Result<Self> {
        if profile.timeout_ms == 0
            || profile.max_concurrency == 0
            || profile.max_concurrency as usize > tokio::sync::Semaphore::MAX_PERMITS
        {
            bail!("profile timeout and concurrency limits must be positive");
        }
        let mut permits = PROFILE_PERMITS
            .get_or_init(Mutex::default)
            .lock()
            .map_err(|_| anyhow::anyhow!("profile concurrency registry unavailable"))?;
        permits.retain(|_, (_, value)| value.strong_count() > 0);
        let key = (self.binding.organization_id, profile.reference.stable_ref());
        let limit = if profile.supports_parallel_requests {
            profile.max_concurrency
        } else {
            1
        };
        let semaphore = match permits
            .get(&key)
            .and_then(|(prior, weak)| weak.upgrade().map(|value| (*prior, value)))
        {
            Some((prior, semaphore)) => {
                anyhow::ensure!(
                    prior == limit,
                    "immutable profile concurrency limit changed"
                );
                semaphore
            }
            None => {
                let semaphore = Arc::new(tokio::sync::Semaphore::new(limit as usize));
                permits.insert(key, (limit, Arc::downgrade(&semaphore)));
                semaphore
            }
        };
        self.profile_limits = Some((
            semaphore,
            Duration::from_millis(u64::from(profile.timeout_ms)),
        ));
        Ok(self)
    }

    #[cfg(test)]
    pub(super) fn with_clock(
        inner: &'a dyn LlmCompletion,
        ledger: &'a dyn SpendLedger,
        binding: SpendBinding,
        clock: fn() -> DateTime<Utc>,
    ) -> Result<Self> {
        Self::with_clock_and_scope(inner, ledger, binding, clock, 0)
    }

    pub(super) fn with_clock_and_scope(
        inner: &'a dyn LlmCompletion,
        ledger: &'a dyn SpendLedger,
        binding: SpendBinding,
        clock: fn() -> DateTime<Utc>,
        call_scope: u32,
    ) -> Result<Self> {
        if binding.organization_id == 0
            || binding.company_id == 0
            || binding.agent_id == 0
            || binding.run_id == 0
        {
            bail!("spend admission requires organization, company, agent and durable run ids");
        }
        if call_scope > 9_999 {
            bail!("spend call scope must be <= 9999");
        }
        Ok(Self {
            inner,
            ledger,
            binding,
            clock,
            call_scope,
            next_call: AtomicU32::new(1),
            profile_limits: None,
        })
    }

    fn admitted_binding(&self) -> AdmittedBinding {
        AdmittedBinding {
            agent_id: self.binding.agent_id,
            provider: self.binding.provider.clone(),
            model: self.binding.model.clone(),
        }
    }

    async fn admit(&self, req: &LlmRequest, key: &str) -> Result<Reservation> {
        let b = &self.binding;
        if req.provider != b.provider || req.model != b.model {
            bail!("provider request does not match the admitted provider and model");
        }
        if let Some(existing) = self
            .ledger
            .reservation(b.organization_id, b.run_id, key)
            .await?
        {
            return Err(UnresolvedProviderAttempt(anyhow::anyhow!(
                "spend attempt {key} already has a {} reservation; not redispatching",
                existing.status
            ))
            .into());
        }
        let period = billing_period((self.clock)());
        let budget = self
            .ledger
            .budget(b.organization_id, b.agent_id, &period)
            .await?
            .with_context(|| format!("no AI spend budget configured for {period}"))?;
        let snapshot = self
            .ledger
            .latest_price_snapshot(
                b.organization_id,
                b.agent_id,
                &b.provider,
                &b.model,
                &budget.currency,
            )
            .await?
            .context("no price snapshot for the admitted provider, model and currency")?;
        let allowance = allowance(
            prompt_bytes(req)?,
            req.max_tokens,
            b.agent_max_tokens,
            b.context_window,
        )?;
        // A denial caused by the budget window is typed so the run can park
        // until the window resets instead of ending. Nothing is reserved or
        // dispatched at this point.
        let needed = required_units(&snapshot, &allowance)?;
        let blocked = || {
            anyhow::Error::new(BudgetBlocked {
                window_resets_at: next_window_start((self.clock)()),
                required_units: needed,
                allowance,
            })
            .context(self.admitted_binding())
        };
        if budget
            .settled_units
            .saturating_add(budget.outstanding_units)
            .saturating_add(needed)
            > budget.limit_units
        {
            return Err(blocked());
        }
        let request = ReserveRequest {
            organization_id: b.organization_id,
            company_id: b.company_id,
            agent_id: b.agent_id,
            run_id: b.run_id,
            request_key: key.to_string(),
            provider: b.provider.clone(),
            model: b.model.clone(),
            billing_period: period,
            currency: budget.currency,
            price_snapshot_id: snapshot.id,
            allowance,
        };
        if let Err(error) = self.ledger.reserve(&request).await {
            // Lost a race for the last headroom: same typed denial.
            return Err(if format!("{error:#}").contains("budget exhausted") {
                blocked()
            } else {
                error
            });
        }
        let reservation = self
            .ledger
            .reservation(b.organization_id, b.run_id, key)
            .await?
            .context("reservation is not visible after reserve")?;
        ensure_binding(&reservation, &request)?;
        Ok(reservation)
    }

    /// Commit attempt intent for an admitted reservation and read the row back,
    /// because the reducer cannot return the inserted id.
    async fn accept(&self, reservation: &Reservation, key: &str) -> Result<ProviderAttempt> {
        let b = &self.binding;
        let request = AcceptAttemptRequest {
            organization_id: b.organization_id,
            company_id: b.company_id,
            agent_id: b.agent_id,
            run_id: b.run_id,
            reservation_id: reservation.id,
            request_key: key.to_string(),
            provider: b.provider.clone(),
            model: b.model.clone(),
        };
        self.ledger.accept_attempt(&request).await?;
        let attempt = self
            .ledger
            .provider_attempt(b.organization_id, b.run_id, key)
            .await?
            .context("provider attempt is not visible after accept")?;
        if attempt.reservation_id != reservation.id
            || attempt.company_id != b.company_id
            || attempt.agent_id != b.agent_id
            || attempt.provider != b.provider
            || attempt.model != b.model
        {
            bail!("provider attempt does not match the admitted binding");
        }
        // Only a freshly accepted attempt may be dispatched; recovering a
        // dispatched or finished row never authorizes calling the provider again.
        if attempt.status != ATTEMPT_ACCEPTED {
            return Err(UnresolvedProviderAttempt(anyhow::anyhow!(
                "provider attempt {key} is already {}; not redispatching",
                attempt.status
            ))
            .into());
        }
        Ok(attempt)
    }
}

#[async_trait]
impl LlmCompletion for SpendAdmittedLlm<'_> {
    fn validate_request(&self, req: &LlmRequest) -> Result<()> {
        self.inner.validate_request(req)
    }

    async fn complete(&self, req: LlmRequest) -> Result<LlmResponse> {
        // Deterministic transport rejection (including foreign native replay)
        // must not create a reservation or an apparently dispatched attempt.
        self.validate_request(&req)?;
        // Queue before reserving spend. Timing out here cannot have a provider
        // effect and must not leave a reservation or an accepted attempt.
        let _permit = match &self.profile_limits {
            Some((semaphore, timeout)) => Some(
                tokio::time::timeout(*timeout, semaphore.acquire())
                    .await
                    .context("profile concurrency wait timed out before spend admission")?
                    .context("profile concurrency limiter closed")?,
            ),
            None => None,
        };
        let organization_id = self.binding.organization_id;
        let call = self.next_call.fetch_add(1, Ordering::SeqCst);
        let step = self
            .call_scope
            .checked_mul(100_000)
            .and_then(|base| base.checked_add(call))
            .context("spend request key call scope overflow")?;
        let key = request_key(RequestKind::Spend, self.binding.run_id, step, 0)?;
        let reservation = self.admit(&req, &key).await?;
        let attempt = self.accept(&reservation, &key).await?;
        self.ledger
            .mark_attempt_dispatched(organization_id, attempt.id)
            .await
            .with_context(|| format!("dispatch was not claimed for {key}; provider not called"))?;
        let completion = async {
            match &self.profile_limits {
                Some((_, timeout)) => tokio::time::timeout(*timeout, self.inner.complete(req))
                    .await
                    .context("profile provider deadline exceeded")?,
                None => self.inner.complete(req).await,
            }
        };
        let response = match completion.await {
            Ok(response) => response,
            Err(error) => {
                if error.is::<ProviderRejection>()
                    || error.is::<crate::providers::privacy::DisclosureDenied>()
                {
                    self.ledger
                        .record_attempt_result(
                            organization_id,
                            &AttemptResult::failed(attempt.id, 0, 0, &error.to_string()),
                        )
                        .await
                        .context("could not record definite provider rejection; retry denied")
                        .map_err(UnresolvedProviderAttempt)?;
                    self.ledger
                        .settle(organization_id, reservation.id, 0, 0)
                        .await
                        .context("could not settle definite provider rejection; retry denied")
                        .map_err(UnresolvedProviderAttempt)?;
                    return Err(error
                        .context("provider rejection recorded and zero usage settled")
                        .context(self.admitted_binding()));
                }
                // The provider may have run, so the outcome is unknown rather
                // than failed, and the reservation stays reserved.
                self.ledger
                    .record_attempt_result(
                        organization_id,
                        &AttemptResult::outcome_unknown(attempt.id, &error.to_string()),
                    )
                    .await
                    .with_context(|| {
                        format!("could not record the unknown outcome of {key}: {error}")
                    })
                    .map_err(UnresolvedProviderAttempt)?;
                return Err(UnresolvedProviderAttempt(error.context(format!(
                    "provider dispatch failed for {key}; attempt left for reconciliation"
                )))
                .into());
            }
        };
        let result = match definite_completion_failure(&response) {
            Some(reason) => AttemptResult::failed(
                attempt.id,
                response.input_tokens,
                response.output_tokens,
                &reason,
            ),
            None => {
                AttemptResult::succeeded(attempt.id, response.input_tokens, response.output_tokens)
            }
        };
        self.ledger
            .record_attempt_result(organization_id, &result)
            .await
            .with_context(|| {
                format!("recording the result of {key} failed; attempt and reservation left for reconciliation")
            }).map_err(UnresolvedProviderAttempt)?;
        self.ledger
            .settle(
                organization_id,
                reservation.id,
                response.input_tokens,
                response.output_tokens,
            )
            .await
            .with_context(|| {
                format!("settlement failed for {key}; reservation left for reconciliation")
            })
            .map_err(UnresolvedProviderAttempt)?;
        Ok(response)
    }
}

pub(super) fn definite_completion_failure(response: &LlmResponse) -> Option<String> {
    let content_present = !response.text.trim().is_empty()
        || response
            .tool_calls
            .iter()
            .any(|call| call.arguments_error.is_none());
    match response.termination {
        CompletionTermination::Length => Some(format!(
            "completion_termination=length; thinking_observed={}; content_present={content_present}",
            response.thinking_observed
        )),
        CompletionTermination::Filtered => Some(format!(
            "completion_termination=filtered; provider_reason={}",
            response.provider_done_reason.as_deref().unwrap_or("filtered")
        )),
        CompletionTermination::Complete
        | CompletionTermination::ToolCall
        | CompletionTermination::Unknown => {
            if response
                .tool_calls
                .iter()
                .any(|call| call.arguments_error.is_some())
            {
                Some("completion_termination=malformed_structured_output".to_string())
            } else if !content_present {
                Some(format!(
                    "completion_termination={}; content_present=false",
                    match response.termination {
                        CompletionTermination::Complete => "complete",
                        CompletionTermination::ToolCall => "tool_call",
                        CompletionTermination::Unknown => "unknown",
                        CompletionTermination::Length => "length",
                        CompletionTermination::Filtered => "filtered",
                    }
                ))
            } else {
                None
            }
        }
    }
}

fn ensure_binding(reservation: &Reservation, request: &ReserveRequest) -> Result<()> {
    let expected = Allowance {
        input_tokens: reservation.input_token_allowance,
        output_tokens: reservation.output_token_allowance,
    };
    if reservation.status != STATUS_RESERVED
        || reservation.company_id != request.company_id
        || reservation.agent_id != request.agent_id
        || reservation.provider != request.provider
        || reservation.model != request.model
        || reservation.price_snapshot_id != request.price_snapshot_id
        || expected != request.allowance
    {
        bail!("reservation does not match the requested binding");
    }
    Ok(())
}

/// UTF-8 bytes the provider will receive for this attempt.
pub(super) fn prompt_bytes(req: &LlmRequest) -> Result<usize> {
    let messages = req.messages.iter().try_fold(0_usize, |total, message| {
        let bytes = match message {
            LlmMessage::Text { role, content } => role.len() + content.len(),
            LlmMessage::AssistantToolCalls {
                content,
                tool_calls,
            } => {
                content.as_deref().map_or(0, str::len)
                    + tool_calls
                        .iter()
                        .map(|call| {
                            call.name.len()
                                + call.id.as_deref().map_or(0, str::len)
                                + call.arguments.to_string().len()
                        })
                        .sum::<usize>()
            }
            LlmMessage::ToolResult {
                tool_call_id,
                name,
                content,
            } => tool_call_id.as_deref().map_or(0, str::len) + name.len() + content.len(),
            // This is the full native assistant message, including its visible
            // content and tool calls. Count it once, not again as normalized text.
            LlmMessage::MistralAssistant(_) => {
                message.mistral_replay_bytes(&req.provider, &req.model)?
            }
        };
        total
            .checked_add(bytes)
            .context("provider prompt size overflow")
    })?;
    let tools: usize = req
        .tools
        .iter()
        .map(|tool| serde_json::to_string(tool).map_or(0, |json| json.len()))
        .sum();
    req.system
        .len()
        .checked_add(messages)
        .and_then(|bytes| bytes.checked_add(tools))
        .context("provider prompt size overflow")
}
