//! Durable cost admission for non-generative Mistral token/page usage.
//!
//! The native metered reducers use the same monetary budget/reservation rows as
//! chat, while retaining truthful usage units. A provider call happens only
//! after the existing provider-attempt owner atomically claims dispatch. Unknown
//! outcomes retain their hold; successful private outputs survive a lost reply.

use std::{
    future::Future,
    sync::atomic::{AtomicU64, Ordering},
};

#[derive(Debug)]
pub(crate) struct MeteredRecoveryRequired;
impl std::fmt::Display for MeteredRecoveryRequired {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(
            "metered operation needs explicit recovery; automatic paid retries are forbidden",
        )
    }
}
impl std::error::Error for MeteredRecoveryRequired {}

use anyhow::{bail, Context, Result};
use async_trait::async_trait;
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Value};
use stdb_client::{ReducerCall, StdbClient};

use crate::ai_spend::{self, AcceptAttemptRequest, AttemptResult, ProviderAttempt, SpendReader};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MeteredUnit {
    Tokens,
    Pages,
}

impl MeteredUnit {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Tokens => "tokens",
            Self::Pages => "pages",
        }
    }
}

#[derive(Clone, Debug)]
pub(crate) struct MeteredScope {
    pub organization_id: u64,
    pub company_id: u64,
    pub agent_id: u64,
    /// Zero requests a narrow native infrastructure accounting run.
    pub run_id: u64,
    /// Trusted actor identity, or empty for a server-owned queue operation.
    pub actor_identity: String,
    pub request_key: String,
    pub model: String,
    pub unit: MeteredUnit,
    pub allowance: u32,
}

pub(crate) struct MeteredResult<T> {
    pub value: T,
    pub units: u32,
}

#[derive(Debug, thiserror::Error)]
#[error("reindex spend cap reached")]
pub(crate) struct SpendCapReached;

/// Sanitized, non-PII diagnostic summary for metered spend failures.
///
/// All string fields are static allowlisted descriptions so prompts, document
/// text, tokens, credentials, and arbitrary upstream bodies can never leak
/// into operator logs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct MeteredErrorDiagnostic {
    pub reason: &'static str,
    pub stdb_status: Option<u16>,
    pub detail: &'static str,
}

impl MeteredErrorDiagnostic {
    #[must_use]
    pub(crate) const fn new(
        reason: &'static str,
        stdb_status: Option<u16>,
        detail: &'static str,
    ) -> Self {
        Self {
            reason,
            stdb_status,
            detail,
        }
    }
}

fn classify_stdb_http_domain(status: Option<u16>, body: &str) -> Option<MeteredErrorDiagnostic> {
    let lower = body.to_ascii_lowercase();
    let (reason, detail) = if lower.contains("current period allowance has not been provisioned") {
        (
            "budget_period_missing",
            "current utc month spend budget row has not been provisioned",
        )
    } else if lower.contains("reservation period is not current utc month") {
        (
            "budget_period_mismatch",
            "reservation billing period does not match current utc month",
        )
    } else if lower.contains("current period budget differs from managed allowance")
        || lower.contains("managed ai allowance differs from approved platform funding")
        || lower.contains("owner configuration and current budget differ")
    {
        (
            "budget_policy_mismatch",
            "current period budget differs from managed allowance configuration",
        )
    } else if lower.contains("current period budget identity is not unique") {
        (
            "budget_not_unique",
            "multiple spend budget rows exist for agent and billing period",
        )
    } else if lower.contains("managed ai allowance missing")
        || lower.contains("managed template missing")
    {
        (
            "managed_allowance_missing",
            "managed ai allowance or platform template is missing",
        )
    } else if lower.contains("budget exhausted") {
        (
            "budget_exhausted",
            "current period ai spend budget is exhausted",
        )
    } else if lower.contains("metered price is not configured")
        || lower.contains("metered price not found")
    {
        (
            "metered_price_missing",
            "metered price snapshot is not configured for agent model currency and unit",
        )
    } else if lower.contains("ai_spend_writer") {
        (
            "spend_writer_unregistered",
            "gateway principal is not registered as active ai_spend_writer",
        )
    } else if lower.contains("metered model is not allowed")
        || lower.contains("metered model is no longer admitted for dispatch")
    {
        (
            "model_not_allowed",
            "metered model is not allowed by active company agent",
        )
    } else if lower.contains("model does not support the requested usage meter")
        || lower.contains("an exact model and supported usage meter are required")
    {
        (
            "invalid_metered_model",
            "metered model or usage unit is unsupported",
        )
    } else if lower.contains("prepaid credit is insufficient")
        || lower.contains("prepaid credit has a deficit")
    {
        (
            "prepaid_credit_insufficient",
            "prepaid credit balance is insufficient for reservation",
        )
    } else if lower.contains("prepaid currency differs from reservation")
        || lower.contains("organization uses another prepaid agent")
        || lower.contains("organization prepaid pool is not unique")
        || lower.contains("prepaid opening usage changed")
    {
        (
            "prepaid_pool_misconfigured",
            "organization prepaid pool configuration does not match reservation",
        )
    } else if lower.contains("organization uses another managed ai pool") {
        (
            "managed_pool_mismatch",
            "organization uses a different managed ai agent pool",
        )
    } else if lower.contains("agent not found")
        || lower.contains("metered agent is outside this company")
        || lower.contains("managed agent is unavailable")
    {
        (
            "agent_unavailable",
            "metered agent is missing inactive or outside company scope",
        )
    } else if lower.contains("company not found")
        || lower.contains("company does not belong")
        || lower.contains("company is not in organization")
    {
        (
            "company_scope_invalid",
            "company is missing or does not belong to organization",
        )
    } else if lower.contains("organization not found") || lower.contains("organization is inactive")
    {
        (
            "organization_unavailable",
            "organization is missing or inactive",
        )
    } else if lower.contains("reconstruction") && lower.contains("fenc") {
        (
            "org_write_fenced",
            "organization writes are fenced during reconstruction",
        )
    } else if lower.contains("metered request key was reused with different bindings")
        || lower.contains("request key belongs to another spend kind")
    {
        (
            "request_key_conflict",
            "metered request key conflicts with an existing reservation",
        )
    } else if lower.contains("invalid metered scope")
        || lower.contains("metered actor identity is invalid")
    {
        (
            "invalid_metered_scope",
            "metered reservation scope allowance actor or unit is invalid",
        )
    } else if lower.contains("metered cost overflow")
        || lower.contains("outstanding spend overflow")
        || lower.contains("budget total overflow")
    {
        ("spend_overflow", "metered spend calculation overflowed")
    } else if lower.contains("no such table")
        || lower.contains("unknown table")
        || lower.contains("table does not exist")
    {
        (
            "stdb_schema_missing",
            "spacetimedb table or view is missing in published module",
        )
    } else if lower.contains("no such reducer") || lower.contains("unknown reducer") {
        (
            "stdb_reducer_missing",
            "spacetimedb reducer is missing in published module",
        )
    } else if lower.contains("permission denied")
        || lower.contains("user not found")
        || lower.contains("user account is inactive")
        || lower.contains("missing permission")
        || lower.contains("does not have permission")
    {
        (
            "spend_permission_denied",
            "gateway principal lacks organization membership or required ai_spend permission",
        )
    } else {
        return None;
    };
    Some(MeteredErrorDiagnostic::new(reason, status, detail))
}

fn classify_stdb_client_fallback(error: &stdb_client::StdbClientError) -> MeteredErrorDiagnostic {
    match error {
        stdb_client::StdbClientError::QueryByteLimit => MeteredErrorDiagnostic::new(
            "stdb_query_byte_limit",
            None,
            "spacetimedb sql response exceeded byte bound",
        ),
        stdb_client::StdbClientError::Parse(_) => MeteredErrorDiagnostic::new(
            "stdb_parse_error",
            None,
            "spacetimedb sql response could not be parsed",
        ),
        stdb_client::StdbClientError::Http(_, _) => {
            let status = error.status_code();
            match status {
                Some(401 | 403) => MeteredErrorDiagnostic::new(
                    "stdb_auth_rejected",
                    status,
                    "spacetimedb rejected authentication or authorization",
                ),
                Some(500..=599) => MeteredErrorDiagnostic::new(
                    "stdb_server_error",
                    status,
                    "spacetimedb returned a server error",
                ),
                _ => MeteredErrorDiagnostic::new(
                    "stdb_error",
                    status,
                    "spacetimedb rejected metered spend request",
                ),
            }
        }
    }
}

fn classify_provider_call_error(error: &anyhow::Error) -> (&'static str, &'static str) {
    for cause in error.chain() {
        if let Some(reqwest_err) = cause.downcast_ref::<reqwest::Error>() {
            if reqwest_err.is_timeout() {
                return ("provider_timeout", "metered provider request timed out");
            }
            if reqwest_err.is_connect() {
                return (
                    "provider_connect_error",
                    "metered provider connection failed",
                );
            }
            return (
                "provider_transport_error",
                "metered provider transport request failed",
            );
        }
        let message = cause.to_string();
        if message.contains("Mistral embedding request failed") {
            return (
                "provider_transport_error",
                "mistral embedding transport request failed",
            );
        }
        if message.contains("Mistral embedding provider rejected request") {
            return (
                "provider_rejected",
                "mistral embedding provider returned non-success status",
            );
        }
        if message.contains("Mistral embedding response unavailable") {
            return (
                "provider_response_unavailable",
                "mistral embedding response body could not be read",
            );
        }
        if message.contains("embedding response exceeds limit") {
            return (
                "provider_response_too_large",
                "mistral embedding response exceeded byte bound",
            );
        }
        if message.contains("invalid Mistral embedding response") {
            return (
                "provider_response_invalid",
                "mistral embedding response could not be decoded",
            );
        }
        if message.contains("omitted actual token usage")
            || message.contains("missing embedding usage")
            || message.contains("Mistral embedding usage is required")
        {
            return (
                "provider_usage_missing",
                "embedding provider omitted actual token usage",
            );
        }
        if message.contains("unexpected vector count")
            || message.contains("unexpected embedding count")
            || message.contains("embedding response count mismatch")
        {
            return (
                "provider_vector_count_mismatch",
                "embedding provider returned unexpected vector count",
            );
        }
    }
    ("provider_error", "metered provider call failed")
}

/// Classify a metered spend / embedding error chain into a safe, static
/// operator diagnostic without exposing prompts, text, tokens, or credentials.
#[must_use]
pub(crate) fn classify_metered_error(error: &anyhow::Error) -> MeteredErrorDiagnostic {
    if error.chain().any(|cause| cause.is::<SpendCapReached>()) {
        return MeteredErrorDiagnostic::new(
            "spend_cap_reached",
            None,
            "per-invocation spend cap reached",
        );
    }

    let stdb_error = error
        .chain()
        .find_map(|cause| cause.downcast_ref::<stdb_client::StdbClientError>());
    let stdb_status = stdb_error.and_then(stdb_client::StdbClientError::status_code);

    if let Some(stdb_client::StdbClientError::Http(_, body)) = stdb_error {
        if let Some(domain) = classify_stdb_http_domain(stdb_status, body) {
            return domain;
        }
    }

    for cause in error.chain() {
        let message = cause.to_string();
        if message.contains("the metered-spend contract release is required before activation") {
            return MeteredErrorDiagnostic::new(
                "contract_release_missing",
                stdb_status,
                "metered spend reducer missing from pinned stdb contract",
            );
        }
        if message.contains("current reindex budget unavailable") {
            return MeteredErrorDiagnostic::new(
                "budget_period_missing",
                stdb_status,
                "current utc month spend budget row is unavailable",
            );
        }
        if message.contains("reindex cap currency differs from budget") {
            return MeteredErrorDiagnostic::new(
                "budget_currency_mismatch",
                stdb_status,
                "spend cap currency differs from current spend budget",
            );
        }
        if message.contains("current reindex price unavailable") {
            return MeteredErrorDiagnostic::new(
                "metered_price_missing",
                stdb_status,
                "metered price snapshot is unavailable for spend cap preflight",
            );
        }
        if message.contains("metered provider outcome is uncertain") {
            return MeteredErrorDiagnostic::new(
                "provider_error",
                stdb_status,
                "embedding or metered provider call failed after dispatch claim",
            );
        }
        if message.contains("metered usage exceeds its allowance") {
            return MeteredErrorDiagnostic::new(
                "allowance_exceeded",
                stdb_status,
                "actual provider usage exceeded reserved metered allowance",
            );
        }
        if message.contains("provider completed but metered settlement requires recovery")
            || message.contains("metered settlement readback")
        {
            return MeteredErrorDiagnostic::new(
                "settlement_recovery_required",
                stdb_status,
                "provider completed but metered settlement or readback failed",
            );
        }
        if message.contains("metered provider request is already claimed")
            || message.contains("metered provider attempt already dispatched")
            || message.contains("metered dispatch belongs to another invocation")
        {
            return MeteredErrorDiagnostic::new(
                "metered_recovery_required",
                stdb_status,
                "existing metered request is already claimed or dispatched and requires reconciliation",
            );
        }
        if message.contains("metered reservation readback is unavailable")
            || message.contains("metered attempt readback is unavailable")
            || message.contains("metered dispatch claim is unavailable")
        {
            return MeteredErrorDiagnostic::new(
                "stdb_readback_unavailable",
                stdb_status,
                "metered spend row was not visible on spend reader after write",
            );
        }
        if message.contains("metered provider call requires a complete trusted scope") {
            return MeteredErrorDiagnostic::new(
                "invalid_metered_scope",
                stdb_status,
                "metered scope validation failed before ledger lookup",
            );
        }
        if message.contains("request key contains unsupported characters")
            || message.contains("request key must be")
        {
            return MeteredErrorDiagnostic::new(
                "invalid_request_key",
                stdb_status,
                "metered request key failed format validation",
            );
        }
        if message.contains("metered spend has ambiguous request identity")
            || message.contains("metered result does not match")
            || message.contains("metered provider attempt does not match")
        {
            return MeteredErrorDiagnostic::new(
                "metered_binding_mismatch",
                stdb_status,
                "stored metered spend row did not match trusted request scope",
            );
        }
    }

    if let Some(stdb_err) = stdb_error {
        return classify_stdb_client_fallback(stdb_err);
    }

    if let Some(reqwest_err) = error
        .chain()
        .find_map(|cause| cause.downcast_ref::<reqwest::Error>())
    {
        if reqwest_err.is_timeout() {
            return MeteredErrorDiagnostic::new(
                "upstream_timeout",
                None,
                "upstream http request timed out",
            );
        }
        if reqwest_err.is_connect() {
            return MeteredErrorDiagnostic::new(
                "upstream_connect_error",
                None,
                "upstream http connection failed",
            );
        }
        return MeteredErrorDiagnostic::new(
            "upstream_transport_error",
            None,
            "upstream http transport failed",
        );
    }

    for cause in error.chain() {
        let message = cause.to_string();
        if message.contains("ensure managed allowance for metered preflight") {
            return MeteredErrorDiagnostic::new(
                "managed_allowance_renewal_failed",
                None,
                "ensure_ai_managed_allowance reducer failed during preflight",
            );
        }
        if message.contains("read private metered spend") {
            return MeteredErrorDiagnostic::new(
                "spend_read_failed",
                None,
                "failed to query ai_metered_usage_read via spend reader",
            );
        }
        if message.contains("metered spend native operation failed") {
            return MeteredErrorDiagnostic::new(
                "stdb_error",
                None,
                "metered spend native reducer call failed",
            );
        }
    }

    if error
        .chain()
        .any(|cause| cause.is::<MeteredRecoveryRequired>())
    {
        return MeteredErrorDiagnostic::new(
            "metered_recovery_required",
            None,
            "metered operation requires explicit recovery before retry",
        );
    }

    MeteredErrorDiagnostic::new("unknown", None, "unclassified metered execution failure")
}

/// Per-invocation ceiling in the named billing currency's microunits. Charge
/// the entire native reservation before dispatch; never credit back savings or
/// assume an uncertain provider outcome is free.
pub(crate) struct SpendCap {
    pub currency: String,
    remaining: AtomicU64,
}

impl SpendCap {
    pub(crate) fn new(currency: String, limit: u64) -> Self {
        Self {
            currency,
            remaining: AtomicU64::new(limit),
        }
    }

    pub(crate) fn remaining(&self) -> u64 {
        self.remaining.load(Ordering::Relaxed)
    }

    fn debit(&self, units: u64) -> Result<()> {
        self.remaining
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |remaining| {
                remaining.checked_sub(units)
            })
            .map(|_| ())
            .map_err(|_| SpendCapReached.into())
    }
}

struct StoredMeter {
    reservation_id: u64,
    run_id: u64,
    actual_units: Option<u32>,
    result_json: Option<String>,
    dispatch_claim: Option<String>,
}

#[async_trait]
trait MeteredLedger: Send + Sync {
    async fn read(&self, scope: &MeteredScope) -> Result<Option<StoredMeter>>;
    async fn preflight(&self, _scope: &MeteredScope) -> Result<()> {
        Ok(())
    }
    async fn reserve(&self, scope: &MeteredScope) -> Result<()>;
    async fn authorize_dispatch(&self, _scope: &MeteredScope, _row: &StoredMeter) -> Result<()> {
        Ok(())
    }
    async fn attempt(
        &self,
        scope: &MeteredScope,
        row: &StoredMeter,
    ) -> Result<Option<ProviderAttempt>>;
    async fn accept(&self, scope: &MeteredScope, row: &StoredMeter) -> Result<()>;
    async fn claim(
        &self,
        scope: &MeteredScope,
        row: &StoredMeter,
        attempt_id: u64,
        claim_id: &str,
    ) -> Result<()>;
    async fn unknown(&self, scope: &MeteredScope, attempt_id: u64) -> Result<()>;
    async fn settle(
        &self,
        scope: &MeteredScope,
        row: &StoredMeter,
        attempt_id: u64,
        units: u32,
        result_json: &str,
    ) -> Result<()>;
}

struct StdbMeteredLedger<'a> {
    writer: &'a StdbClient,
    reader: &'a StdbClient,
    cap: Option<&'a SpendCap>,
}

fn optional_u32(value: &Value) -> Result<Option<u32>> {
    if value.is_null() {
        return Ok(None);
    }
    if let Some(object) = value.as_object() {
        if object.contains_key("none") {
            return Ok(None);
        }
        if let Some(inner) = object.get("some") {
            let inner = inner.as_array().and_then(|v| v.first()).unwrap_or(inner);
            return optional_u32(inner);
        }
    }
    value
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .map(Some)
        .context("invalid metered usage result")
}

fn optional_string(value: &Value) -> Result<Option<String>> {
    if value.is_null() {
        return Ok(None);
    }
    if let Some(object) = value.as_object() {
        if object.contains_key("none") {
            return Ok(None);
        }
        if let Some(inner) = object.get("some") {
            let inner = inner.as_array().and_then(|v| v.first()).unwrap_or(inner);
            return optional_string(inner);
        }
    }
    value
        .as_str()
        .map(|s| Some(s.to_owned()))
        .context("invalid metered stored result")
}

fn integer(row: &Value, name: &str) -> Result<u64> {
    let value = row
        .get(name)
        .context("metered result is missing an identity")?;
    value
        .as_u64()
        .or_else(|| value.as_str()?.parse().ok())
        .context("invalid metered identity")
}

fn decode_meter(row: &Value, scope: &MeteredScope) -> Result<StoredMeter> {
    if integer(row, "organization_id")? != scope.organization_id
        || integer(row, "company_id")? != scope.company_id
        || integer(row, "agent_id")? != scope.agent_id
        || row.get("request_key").and_then(Value::as_str) != Some(scope.request_key.as_str())
        || row.get("model").and_then(Value::as_str) != Some(scope.model.as_str())
        || row.get("unit").and_then(Value::as_str) != Some(scope.unit.as_str())
        || integer(row, "allowance")? != u64::from(scope.allowance)
        || (!scope.actor_identity.is_empty()
            && row.get("actor_identity").and_then(Value::as_str)
                != Some(scope.actor_identity.as_str()))
    {
        bail!("metered result does not match the trusted operation");
    }
    let run_id = integer(row, "run_id")?;
    if run_id == 0 || (scope.run_id != 0 && scope.run_id != run_id) {
        bail!("metered result has a different run binding");
    }
    Ok(StoredMeter {
        reservation_id: integer(row, "reservation_id")?,
        run_id,
        actual_units: optional_u32(
            row.get("actual_units")
                .context("metered result has no usage")?,
        )?,
        result_json: optional_string(
            row.get("result_json")
                .context("metered result has no recovery state")?,
        )?,
        dispatch_claim: optional_string(
            row.get("dispatch_claim")
                .context("metered result has no dispatch state")?,
        )?,
    })
}

async fn native_call(writer: &StdbClient, name: &str, args: Value) -> Result<()> {
    // Unknown names fail before I/O until canonical contracts are generated,
    // released and pinned. There is deliberately no unchecked HTTP fallback.
    let call = ReducerCall::from_name(name, args)
        .context("the metered-spend contract release is required before activation")?;
    writer
        .call_reducer(call)
        .await
        .context("metered spend native operation failed")
}

#[async_trait]
impl MeteredLedger for StdbMeteredLedger<'_> {
    async fn read(&self, scope: &MeteredScope) -> Result<Option<StoredMeter>> {
        ai_spend::validate_request_key(&scope.request_key)?;
        let key = scope.request_key.replace('\'', "''");
        let sql = format!("SELECT reservation_id, organization_id, company_id, agent_id, run_id, request_key, actor_identity, model, dispatch_claim, unit, allowance, actual_units, result_json FROM ai_metered_usage_read WHERE organization_id = {} AND company_id = {} AND agent_id = {} AND request_key = '{}' LIMIT 2",
            scope.organization_id, scope.company_id, scope.agent_id, key);
        let rows = self
            .reader
            .query_sql_sats(&sql)
            .await
            .context("read private metered spend")?;
        let matches = rows
            .iter()
            .filter(|r| {
                r.get("request_key").and_then(Value::as_str) == Some(scope.request_key.as_str())
            })
            .collect::<Vec<_>>();
        if matches.len() > 1 {
            bail!("metered spend has ambiguous request identity");
        }
        matches
            .first()
            .map(|row| decode_meter(row, scope))
            .transpose()
    }

    async fn preflight(&self, scope: &MeteredScope) -> Result<()> {
        let Some(cap) = self.cap else {
            return Ok(());
        };
        let period = ai_spend::billing_period(chrono::Utc::now());
        let reader = SpendReader::new(self.reader);
        let budget = match reader
            .budget(scope.organization_id, scope.agent_id, &period)
            .await?
        {
            Some(budget) => budget,
            None => {
                // Only the approved managed enrollment can renew its pinned allowance.
                // This reducer never grants actions, creates agents or resets settled spend.
                self.writer
                    .call_reducer(stdb_client::reducer_call!(
                        "ensure_ai_managed_allowance",
                        json!([scope.organization_id, scope.agent_id]),
                    ))
                    .await
                    .context("ensure managed allowance for metered preflight")?;
                reader
                    .budget(scope.organization_id, scope.agent_id, &period)
                    .await?
                    .context("current reindex budget unavailable")?
            }
        };
        anyhow::ensure!(
            budget.currency == cap.currency,
            "reindex cap currency differs from budget"
        );
        let rows = self
            .reader
            .with_query_limits(100, 64 * 1024)?
            .query_sql_sats(&format!(
                "SELECT units_per_1k, version, currency, model, unit FROM ai_metered_price_read \
                 WHERE organization_id = {} AND agent_id = {}",
                scope.organization_id, scope.agent_id,
            ))
            .await?;
        let price = rows
            .iter()
            .filter(|row| {
                row.get("currency").and_then(Value::as_str) == Some(cap.currency.as_str())
                    && row.get("model").and_then(Value::as_str) == Some(scope.model.as_str())
                    && row.get("unit").and_then(Value::as_str) == Some(scope.unit.as_str())
            })
            .map(|row| {
                Ok::<_, anyhow::Error>((integer(row, "version")?, integer(row, "units_per_1k")?))
            })
            .collect::<Result<Vec<_>>>()?
            .into_iter()
            .max_by_key(|(version, _)| *version)
            .context("current reindex price unavailable")?
            .1;
        let quoted = (u128::from(price) * u128::from(scope.allowance)).div_ceil(1000);
        if quoted > u128::from(cap.remaining()) {
            return Err(SpendCapReached.into());
        }
        Ok(())
    }

    async fn reserve(&self, scope: &MeteredScope) -> Result<()> {
        native_call(self.writer, "reserve_ai_metered_spend", json!([scope.organization_id, {
            "company_id":scope.company_id,"agent_id":scope.agent_id,"run_id":scope.run_id,
            "actor_identity":scope.actor_identity,"request_key":scope.request_key,"model":scope.model,
            "unit":scope.unit.as_str(),"allowance":scope.allowance }])).await
    }

    async fn authorize_dispatch(&self, scope: &MeteredScope, row: &StoredMeter) -> Result<()> {
        let Some(cap) = self.cap else {
            return Ok(());
        };
        let reservation = self.reader.with_query_limits(1, 8 * 1024)?
            .query_sql_sats(&format!(
                "SELECT id, company_id, currency, status, reserved_units FROM ai_spend_reservation_read \
                 WHERE organization_id = {} AND run_id = {} AND id = {}",
                 scope.organization_id, row.run_id, row.reservation_id
            )).await?;
        let [reservation] = reservation.as_slice() else {
            bail!("reindex reservation unavailable");
        };
        anyhow::ensure!(
            integer(reservation, "id")? == row.reservation_id
                && integer(reservation, "company_id")? == scope.company_id
                && reservation.get("currency").and_then(Value::as_str)
                    == Some(cap.currency.as_str())
                && reservation.get("status").and_then(Value::as_str) == Some("reserved"),
            "reindex reservation does not match its spend cap"
        );
        // The hold is authoritative, unlike a preflight quote. If it changed,
        // stop without claiming or dispatching and leave the hold for review.
        cap.debit(integer(reservation, "reserved_units")?)
    }

    async fn attempt(
        &self,
        scope: &MeteredScope,
        row: &StoredMeter,
    ) -> Result<Option<ProviderAttempt>> {
        SpendReader::new(self.reader)
            .provider_attempt(scope.organization_id, row.run_id, &scope.request_key)
            .await
    }

    async fn accept(&self, scope: &MeteredScope, row: &StoredMeter) -> Result<()> {
        ai_spend::accept_provider_attempt(
            self.writer,
            &AcceptAttemptRequest {
                organization_id: scope.organization_id,
                company_id: scope.company_id,
                agent_id: scope.agent_id,
                run_id: row.run_id,
                reservation_id: row.reservation_id,
                request_key: scope.request_key.clone(),
                provider: "mistral".into(),
                model: scope.model.clone(),
            },
        )
        .await
    }

    async fn claim(
        &self,
        scope: &MeteredScope,
        row: &StoredMeter,
        attempt_id: u64,
        claim_id: &str,
    ) -> Result<()> {
        native_call(
            self.writer,
            "claim_ai_metered_dispatch",
            json!([
                scope.organization_id,
                row.reservation_id,
                attempt_id,
                claim_id
            ]),
        )
        .await
    }

    async fn unknown(&self, scope: &MeteredScope, attempt_id: u64) -> Result<()> {
        ai_spend::record_provider_attempt_result(
            self.writer,
            scope.organization_id,
            &AttemptResult::outcome_unknown(
                attempt_id,
                "metered provider result requires reconciliation",
            ),
        )
        .await
    }

    async fn settle(
        &self,
        scope: &MeteredScope,
        row: &StoredMeter,
        attempt_id: u64,
        units: u32,
        result_json: &str,
    ) -> Result<()> {
        native_call(
            self.writer,
            "settle_ai_metered_spend",
            json!([scope.organization_id, {
            "reservation_id":row.reservation_id,"attempt_id":attempt_id,
            "actual_units":units,"result_json":result_json }]),
        )
        .await
    }
}

/// Return the exact completed output on replay; otherwise dispatch at most once.
pub(crate) async fn execute_metered<T, F, Fut>(
    writer: &StdbClient,
    reader: &StdbClient,
    scope: MeteredScope,
    call: F,
) -> Result<T>
where
    T: Serialize + DeserializeOwned,
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<MeteredResult<T>>>,
{
    execute_with_ledger(
        &StdbMeteredLedger {
            writer,
            reader,
            cap: None,
        },
        scope,
        call,
    )
    .await
}

pub(crate) async fn execute_metered_capped<T, F, Fut>(
    writer: &StdbClient,
    reader: &StdbClient,
    scope: MeteredScope,
    cap: &SpendCap,
    call: F,
) -> Result<T>
where
    T: Serialize + DeserializeOwned,
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<MeteredResult<T>>>,
{
    execute_with_ledger(
        &StdbMeteredLedger {
            writer,
            reader,
            cap: Some(cap),
        },
        scope,
        call,
    )
    .await
}

async fn execute_with_ledger<T, F, Fut>(
    ledger: &dyn MeteredLedger,
    scope: MeteredScope,
    call: F,
) -> Result<T>
where
    T: Serialize + DeserializeOwned,
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<MeteredResult<T>>>,
{
    if scope.organization_id == 0
        || scope.company_id == 0
        || scope.agent_id == 0
        || scope.allowance == 0
        || scope.allowance > 10_000_000
        || scope.model.is_empty()
        || scope.model.ends_with("-latest")
    {
        bail!("metered provider call requires a complete trusted scope and exact model");
    }
    ai_spend::validate_request_key(&scope.request_key)?;
    let existing = ledger.read(&scope).await?;
    if let Some(existing) = &existing {
        if existing.actual_units.is_some() {
            return recover_output(existing).context(MeteredRecoveryRequired);
        }
        if existing.dispatch_claim.is_some() {
            return Err(anyhow::anyhow!(
                "metered provider request is already claimed; reconcile its outcome"
            ))
            .context(MeteredRecoveryRequired);
        }
    }
    // A reserved request without a dispatch owner can resume safely. A unique
    // native invocation claim still decides the single eventual provider call.
    if existing.is_none() {
        ledger.preflight(&scope).await?;
    }
    ledger.reserve(&scope).await?;
    let row = ledger
        .read(&scope)
        .await?
        .context("metered reservation readback is unavailable")?;
    if row.actual_units.is_some() {
        return recover_output(&row).context(MeteredRecoveryRequired);
    }
    ledger.authorize_dispatch(&scope, &row).await?;
    if let Some(attempt) = ledger.attempt(&scope, &row).await? {
        if attempt.status != "accepted" {
            return Err(anyhow::anyhow!(
                "metered provider attempt already dispatched; no automatic redispatch"
            ))
            .context(MeteredRecoveryRequired);
        }
    } else {
        ledger.accept(&scope, &row).await?;
    }
    let attempt = ledger
        .attempt(&scope, &row)
        .await?
        .context("metered attempt readback is unavailable")?;
    if attempt.reservation_id != row.reservation_id
        || attempt.company_id != scope.company_id
        || attempt.agent_id != scope.agent_id
        || attempt.model != scope.model
        || attempt.provider != "mistral"
        || attempt.status != "accepted"
    {
        return Err(anyhow::anyhow!(
            "metered provider attempt does not match the dispatch binding"
        ))
        .context(MeteredRecoveryRequired);
    }
    let claim_id = uuid::Uuid::new_v4().simple().to_string();
    ledger
        .claim(&scope, &row, attempt.id, &claim_id)
        .await
        .context(MeteredRecoveryRequired)?;
    async {
        let claimed = ledger
            .read(&scope)
            .await?
            .context("metered dispatch claim is unavailable")?;
        if claimed.dispatch_claim.as_deref() != Some(claim_id.as_str()) {
            bail!("metered dispatch belongs to another invocation");
        }
        let output = match call().await {
            Ok(output) => output,
            Err(provider_error) => {
                let (reason, detail) = classify_provider_call_error(&provider_error);
                tracing::warn!(
                    org_id = scope.organization_id,
                    company_id = scope.company_id,
                    agent_id = scope.agent_id,
                    model = %scope.model,
                    unit = scope.unit.as_str(),
                    reason,
                    detail,
                    "Metered provider call failed; retaining reservation hold for reconciliation"
                );
                // Suppress provider payload/transport details; preserve the durable hold.
                let _ = ledger.unknown(&scope, attempt.id).await;
                bail!("metered provider outcome is uncertain; reconcile the existing request");
            }
        };
        if output.units > scope.allowance {
            let _ = ledger.unknown(&scope, attempt.id).await;
            bail!("metered usage exceeds its allowance; reserved spend requires reconciliation");
        }
        let result =
            serde_json::to_string(&output.value).context("serialize private metered result")?;
        if result.len() > 1_048_576 {
            let _ = ledger.unknown(&scope, attempt.id).await;
            bail!("metered output exceeds its durable recovery bound");
        }
        ledger
            .settle(&scope, &row, attempt.id, output.units, &result)
            .await
            .context(
                "provider completed but metered settlement requires recovery; do not redispatch",
            )?;
        let settled = ledger
            .read(&scope)
            .await?
            .context("metered settlement readback is unavailable")?;
        if settled.actual_units != Some(output.units)
            || settled.result_json.as_deref() != Some(result.as_str())
        {
            bail!("metered settlement readback does not match the exact provider result");
        }
        Ok(output.value)
    }
    .await
    .context(MeteredRecoveryRequired)
}

fn recover_output<T: DeserializeOwned>(row: &StoredMeter) -> Result<T> {
    serde_json::from_str(
        row.result_json
            .as_deref()
            .context("metered output needs explicit recovery")?,
    )
    .context("stored metered output is incompatible")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex,
    };

    #[derive(Default)]
    struct State {
        reserved: bool,
        status: String,
        result: Option<(u32, String)>,
        claim: Option<String>,
        admission_blocked: bool,
        cap_blocked: bool,
    }
    #[derive(Default)]
    struct TestLedger {
        state: Mutex<State>,
    }
    fn scope() -> MeteredScope {
        MeteredScope {
            organization_id: 1,
            company_id: 2,
            agent_id: 3,
            run_id: 0,
            actor_identity: "a".repeat(64),
            request_key: "ocr:document:hash".into(),
            model: "mistral-ocr-2603".into(),
            unit: MeteredUnit::Pages,
            allowance: 5,
        }
    }
    #[async_trait]
    impl MeteredLedger for TestLedger {
        async fn read(&self, _: &MeteredScope) -> Result<Option<StoredMeter>> {
            let s = self.state.lock().map_err(|_| anyhow::anyhow!("poisoned"))?;
            Ok(s.reserved.then(|| StoredMeter {
                reservation_id: 4,
                run_id: 5,
                actual_units: s.result.as_ref().map(|r| r.0),
                result_json: s.result.as_ref().map(|r| r.1.clone()),
                dispatch_claim: s.claim.clone(),
            }))
        }
        async fn reserve(&self, _: &MeteredScope) -> Result<()> {
            let mut state = self.state.lock().map_err(|_| anyhow::anyhow!("poisoned"))?;
            if state.admission_blocked {
                bail!("meter price not provisioned");
            }
            state.reserved = true;
            Ok(())
        }
        async fn authorize_dispatch(&self, _: &MeteredScope, _: &StoredMeter) -> Result<()> {
            if self.state.lock().unwrap().cap_blocked {
                return Err(SpendCapReached.into());
            }
            Ok(())
        }
        async fn attempt(
            &self,
            scope: &MeteredScope,
            _: &StoredMeter,
        ) -> Result<Option<ProviderAttempt>> {
            let s = self.state.lock().map_err(|_| anyhow::anyhow!("poisoned"))?;
            Ok((!s.status.is_empty()).then(|| ProviderAttempt {
                id: 6,
                company_id: 2,
                agent_id: 3,
                reservation_id: 4,
                request_key: scope.request_key.clone(),
                provider: "mistral".into(),
                model: scope.model.clone(),
                status: s.status.clone(),
                input_tokens: 0,
                output_tokens: 0,
                failure_reason: None,
                resolution: None,
                recovery_actor: None,
                recovery_approval_id: None,
                reconciliation_actor: None,
                reconciliation_approval_id: None,
            }))
        }
        async fn accept(&self, _: &MeteredScope, _: &StoredMeter) -> Result<()> {
            let mut s = self.state.lock().map_err(|_| anyhow::anyhow!("poisoned"))?;
            if s.status.is_empty() {
                s.status = "accepted".into();
            }
            Ok(())
        }
        async fn claim(
            &self,
            _: &MeteredScope,
            _: &StoredMeter,
            _: u64,
            claim: &str,
        ) -> Result<()> {
            let mut s = self.state.lock().map_err(|_| anyhow::anyhow!("poisoned"))?;
            if s.status != "accepted" {
                bail!("already claimed");
            }
            s.status = "dispatched".into();
            s.claim = Some(claim.to_owned());
            Ok(())
        }
        async fn unknown(&self, _: &MeteredScope, _: u64) -> Result<()> {
            self.state
                .lock()
                .map_err(|_| anyhow::anyhow!("poisoned"))?
                .status = "outcome_unknown".into();
            Ok(())
        }
        async fn settle(
            &self,
            _: &MeteredScope,
            _: &StoredMeter,
            _: u64,
            units: u32,
            result: &str,
        ) -> Result<()> {
            let mut s = self.state.lock().map_err(|_| anyhow::anyhow!("poisoned"))?;
            s.status = "succeeded".into();
            s.result = Some((units, result.into()));
            Ok(())
        }
    }
    #[test]
    fn run_cap_debits_gross_reservations_without_wrapping() {
        let cap = SpendCap::new("USD".into(), 10);
        cap.debit(6).unwrap();
        assert!(cap.debit(5).unwrap_err().is::<SpendCapReached>());
        assert_eq!(cap.remaining(), 4);
        cap.debit(4).unwrap();
        assert!(cap.debit(1).unwrap_err().is::<SpendCapReached>());
        assert_eq!(cap.remaining(), 0);
    }

    #[tokio::test]
    async fn reservation_over_cap_never_accepts_claims_or_calls_provider() {
        let ledger = TestLedger::default();
        ledger.state.lock().unwrap().cap_blocked = true;
        let result: Result<String> = execute_with_ledger(&ledger, scope(), || async {
            panic!("cap rejection must happen before dispatch");
        })
        .await;
        assert!(result.unwrap_err().is::<SpendCapReached>());
        let state = ledger.state.lock().unwrap();
        assert!(state.reserved);
        assert!(state.status.is_empty());
        assert!(state.claim.is_none());
    }

    #[tokio::test]
    async fn setup_blocker_does_not_classify_as_uncertain_paid_dispatch() {
        let ledger = TestLedger::default();
        ledger.state.lock().unwrap().admission_blocked = true;
        let calls = AtomicUsize::new(0);
        let result: Result<String> = execute_with_ledger(&ledger, scope(), || async {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(MeteredResult {
                value: "never".into(),
                units: 1,
            })
        })
        .await;
        let error = result.unwrap_err();
        assert!(error.downcast_ref::<MeteredRecoveryRequired>().is_none());
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        assert!(!ledger.state.lock().unwrap().reserved);
    }

    #[tokio::test]
    async fn unclaimed_reservation_resumes_without_a_second_hold() {
        let ledger = TestLedger::default();
        ledger.state.lock().unwrap().reserved = true;
        let result: String = execute_with_ledger(&ledger, scope(), || async {
            Ok(MeteredResult {
                value: "resumed".into(),
                units: 1,
            })
        })
        .await
        .unwrap();
        assert_eq!(result, "resumed");
        assert_eq!(ledger.state.lock().unwrap().status, "succeeded");
    }

    #[tokio::test]
    async fn settled_retry_recovers_exact_text_without_a_second_provider_call() {
        let ledger = TestLedger::default();
        let calls = AtomicUsize::new(0);
        let first = execute_with_ledger(&ledger, scope(), || async {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(MeteredResult {
                value: "receipt text".to_owned(),
                units: 2,
            })
        })
        .await
        .unwrap();
        let retry: String = execute_with_ledger(&ledger, scope(), || async {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(MeteredResult {
                value: "different text".to_owned(),
                units: 2,
            })
        })
        .await
        .unwrap();
        assert_eq!(first, retry);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }
    #[tokio::test]
    async fn lost_provider_reply_retains_hold_and_blocks_repeat_dispatch() {
        let ledger = TestLedger::default();
        let calls = AtomicUsize::new(0);
        let first: Result<String> = execute_with_ledger(&ledger, scope(), || async {
            calls.fetch_add(1, Ordering::SeqCst);
            bail!("timeout")
        })
        .await;
        assert!(first.is_err());
        let retry: Result<String> = execute_with_ledger(&ledger, scope(), || async {
            calls.fetch_add(1, Ordering::SeqCst);
            bail!("must not dispatch")
        })
        .await;
        assert!(retry.is_err());
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(ledger.state.lock().unwrap().status, "outcome_unknown");
        assert!(ledger.state.lock().unwrap().reserved);
    }
    #[tokio::test]
    async fn over_allowance_never_settles_and_cannot_be_retried() {
        let ledger = TestLedger::default();
        let result: Result<String> = execute_with_ledger(&ledger, scope(), || async {
            Ok(MeteredResult {
                value: "text".into(),
                units: 6,
            })
        })
        .await;
        assert!(result.is_err());
        assert!(ledger.state.lock().unwrap().result.is_none());
    }
    #[test]
    fn exact_meter_readback_rejects_foreign_actor() {
        let row = json!({"organization_id":1,"company_id":2,"agent_id":3,"request_key":"ocr:document:hash",
            "model":"mistral-ocr-2603","dispatch_claim":null,"unit":"pages","allowance":5,"actor_identity":"b".repeat(64),"run_id":5,
            "reservation_id":4,"actual_units":{"none":[]},"result_json":{"none":[]}});
        assert!(decode_meter(&row, &scope()).is_err());
    }

    #[tokio::test]
    async fn real_sql_transport_preserves_meter_scope_and_optional_result() {
        let option = |kind: Value| {
            json!({"Sum":{"variants":[
                {"name":{"some":"some"},"algebraic_type":kind},
                {"name":{"some":"none"},"algebraic_type":{"Product":{"elements":[]}}}
            ]}})
        };
        let columns = vec![
            ("reservation_id", json!({"U64":[]})),
            ("organization_id", json!({"U64":[]})),
            ("company_id", json!({"U64":[]})),
            ("agent_id", json!({"U64":[]})),
            ("run_id", json!({"U64":[]})),
            ("request_key", json!({"String":[]})),
            ("actor_identity", json!({"String":[]})),
            ("model", json!({"String":[]})),
            ("dispatch_claim", option(json!({"String":[]}))),
            ("unit", json!({"String":[]})),
            ("allowance", json!({"U32":[]})),
            ("actual_units", option(json!({"U32":[]}))),
            ("result_json", option(json!({"String":[]}))),
        ];
        let elements: Vec<_> = columns
            .into_iter()
            .map(|(name, kind)| {
                json!({
            "name":{"some":name},"algebraic_type":kind})
            })
            .collect();
        let response = json!([{"schema":{"elements":elements},"rows":[[
            4,1,2,3,5,"ocr:document:hash","a".repeat(64),"mistral-ocr-2603",
            [0,"c".repeat(32)],"pages",5,[0,2],[0,"\"receipt text\""]
        ]]}]);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = axum::Router::new().fallback(move |sql: String| {
            let body = response.clone();
            async move {
                assert!(sql.contains("request_key = 'ocr:document:hash' LIMIT 2"));
                axum::Json(body)
            }
        });
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = StdbClient::new(
            format!("http://{address}"),
            "test".into(),
            "test-token".into(),
        );
        let ledger = StdbMeteredLedger {
            writer: &client,
            reader: &client,
            cap: None,
        };
        let row = ledger.read(&scope()).await.unwrap().unwrap();
        assert_eq!(row.reservation_id, 4);
        assert_eq!(row.actual_units, Some(2));
        assert_eq!(recover_output::<String>(&row).unwrap(), "receipt text");
        assert_eq!(row.dispatch_claim, Some("c".repeat(32)));
        server.abort();
    }

    #[test]
    fn classify_metered_error_pinpoints_root_causes_without_leaking_secrets() {
        use stdb_client::StdbClientError;

        let cases = [
            (
                anyhow::Error::new(StdbClientError::Http(
                    "400 Bad Request".into(),
                    "Reducer error: current period allowance has not been provisioned; bearer secret-token-123".into(),
                ))
                .context("metered spend native operation failed"),
                "budget_period_missing",
                Some(400),
            ),
            (
                anyhow::Error::new(StdbClientError::Http(
                    "400 Bad Request".into(),
                    "budget exhausted".into(),
                )),
                "budget_exhausted",
                Some(400),
            ),
            (
                anyhow::Error::new(StdbClientError::Http(
                    "400 Bad Request".into(),
                    "metered price is not configured".into(),
                )),
                "metered_price_missing",
                Some(400),
            ),
            (
                anyhow::Error::new(StdbClientError::Http(
                    "400 Bad Request".into(),
                    "metered provider operations require the registered ai_spend_writer identity".into(),
                )),
                "spend_writer_unregistered",
                Some(400),
            ),
            (
                anyhow::Error::new(StdbClientError::Http(
                    "400 Bad Request".into(),
                    "metered model is not allowed in this company".into(),
                )),
                "model_not_allowed",
                Some(400),
            ),
            (
                anyhow::Error::new(StdbClientError::Http(
                    "400 Bad Request".into(),
                    "prepaid credit is insufficient".into(),
                )),
                "prepaid_credit_insufficient",
                Some(400),
            ),
            (
                anyhow::Error::new(StdbClientError::Http(
                    "400 Bad Request".into(),
                    "Permission denied: reserve on ai_spend".into(),
                )),
                "spend_permission_denied",
                Some(400),
            ),
            (
                anyhow::Error::new(StdbClientError::Http(
                    "401 Unauthorized".into(),
                    "invalid bearer secret-token-123".into(),
                ))
                .context("read private metered spend"),
                "stdb_auth_rejected",
                Some(401),
            ),
            (
                anyhow::Error::new(StdbClientError::Http(
                    "500 Internal Server Error".into(),
                    "internal secret-prompt-text".into(),
                ))
                .context("metered spend native operation failed")
                .context("provider completed but metered settlement requires recovery; do not redispatch")
                .context(MeteredRecoveryRequired),
                "settlement_recovery_required",
                Some(500),
            ),
            (
                anyhow::anyhow!("metered provider outcome is uncertain; reconcile the existing request")
                    .context(MeteredRecoveryRequired),
                "provider_error",
                None,
            ),
            (
                anyhow::Error::new(SpendCapReached),
                "spend_cap_reached",
                None,
            ),
            (
                anyhow::Error::new(StdbClientError::QueryByteLimit),
                "stdb_query_byte_limit",
                None,
            ),
            (
                anyhow::Error::new(StdbClientError::Parse("raw secret-prompt-text".into())),
                "stdb_parse_error",
                None,
            ),
            (
                anyhow::anyhow!("secret-prompt-text")
                    .context("the metered-spend contract release is required before activation"),
                "contract_release_missing",
                None,
            ),
            (
                anyhow::anyhow!("current reindex budget unavailable"),
                "budget_period_missing",
                None,
            ),
        ];

        for (error, expected_reason, expected_status) in cases {
            let diagnostic = classify_metered_error(&error);
            assert_eq!(diagnostic.reason, expected_reason);
            assert_eq!(diagnostic.stdb_status, expected_status);
            assert!(!diagnostic.detail.contains("secret-token-123"));
            assert!(!diagnostic.detail.contains("secret-prompt-text"));
        }
    }

    #[tokio::test]
    async fn preflight_renews_managed_allowance_once_on_month_rollover() {
        use axum::{extract::State, http::HeaderMap, routing::post, Json, Router};
        use std::sync::Arc;

        #[derive(Clone)]
        struct Fixture {
            writes: Arc<AtomicUsize>,
            materialize_on_renew: bool,
        }

        async fn sql(
            State(fixture): State<Fixture>,
            headers: HeaderMap,
            statement: String,
        ) -> Json<Value> {
            assert_eq!(headers["authorization"], "Bearer reader");
            if statement.contains("FROM ai_spend_budget_read") {
                let names = [
                    "id",
                    "organization_id",
                    "agent_id",
                    "billing_period",
                    "currency",
                    "limit_units",
                    "settled_units",
                    "outstanding_units",
                ];
                let period = ai_spend::billing_period(chrono::Utc::now());
                let rows =
                    if fixture.materialize_on_renew && fixture.writes.load(Ordering::SeqCst) > 0 {
                        vec![json!([1, 1, 3, period, "USD", 10_000, 0, 0])]
                    } else {
                        vec![]
                    };
                return Json(json!([{
                    "schema": {"elements": names.map(|name| json!({"name": {"some": name}}))},
                    "rows": rows
                }]));
            }
            if statement.contains("FROM ai_metered_price_read") {
                let columns = [
                    ("units_per_1k", json!({"U64": []})),
                    ("version", json!({"U64": []})),
                    ("currency", json!({"String": []})),
                    ("model", json!({"String": []})),
                    ("unit", json!({"String": []})),
                ];
                let elements: Vec<_> = columns
                    .into_iter()
                    .map(|(name, kind)| json!({"name": {"some": name}, "algebraic_type": kind}))
                    .collect();
                return Json(json!([{
                    "schema": {"elements": elements},
                    "rows": [[1_000, 1, "USD", "mistral-ocr-2603", "pages"]]
                }]));
            }
            panic!("unexpected SQL during preflight: {statement}");
        }

        async fn renew(
            State(fixture): State<Fixture>,
            headers: HeaderMap,
            Json(args): Json<Value>,
        ) {
            assert_eq!(headers["authorization"], "Bearer writer");
            assert_eq!(args, json!([1, 3]));
            fixture.writes.fetch_add(1, Ordering::SeqCst);
        }

        for materialize_on_renew in [true, false] {
            let writes = Arc::new(AtomicUsize::new(0));
            let fixture = Fixture {
                writes: writes.clone(),
                materialize_on_renew,
            };
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let app = Router::new()
                .route("/v1/database/fixture/sql", post(sql))
                .route(
                    "/v1/database/fixture/call/ensure_ai_managed_allowance",
                    post(renew),
                )
                .with_state(fixture);
            let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let reader = StdbClient::new(base.clone(), "fixture".into(), "reader".into());
            let writer = StdbClient::new(base, "fixture".into(), "writer".into());
            let cap = SpendCap::new("USD".into(), 500);
            let ledger = StdbMeteredLedger {
                writer: &writer,
                reader: &reader,
                cap: Some(&cap),
            };

            if materialize_on_renew {
                ledger.preflight(&scope()).await.unwrap();
                ledger.preflight(&scope()).await.unwrap();
                assert_eq!(writes.load(Ordering::SeqCst), 1);
            } else {
                let error = ledger.preflight(&scope()).await.unwrap_err();
                assert_eq!(writes.load(Ordering::SeqCst), 1);
                assert_eq!(
                    classify_metered_error(&error).reason,
                    "budget_period_missing"
                );
            }
            server.abort();
        }
    }
}
