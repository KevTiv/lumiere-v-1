//! Mobile-money provider integration adapter layer and background worker.
//!
//! SpacetimeDB (`spacetimedb/src/integrations/payment_provider.rs`) is the single
//! source of truth for connections, principals, collection intents, and verified
//! event receipts. Private PostgreSQL (`lumiere_payments`) stores only encrypted
//! secrets and ephemeral webhook/polling queues.

pub mod airtel_money;
pub mod crypto;
pub mod mpesa;
pub mod msisdn;
pub mod mtn_momo;
pub mod payouts;
pub mod providers;
pub mod reconciliation;
pub mod store;
pub mod token_cache;
pub mod worker;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::cold_tier::pg_pool;
use crate::commands::{dispatch_internal_reducer, InternalRouteAuthority};
use crate::config::Config;
use crate::error::ApiError;
use crate::mobile_money::crypto::{
    decrypt_secrets, new_uuid_v4, require_encryption_key, sha256_hex,
};
use crate::mobile_money::mtn_momo::{
    extract_webhook_reference_hint, MtnMomoClient, MtnMomoContext,
};
use crate::mobile_money::store::{InboxOutcome, PollLease, WebhookLease};
use crate::mobile_money::worker::{
    bounded_poll_backoff_secs, parse_worker_args, spawn_probe_server, PaymentWorkerCommand,
    PaymentWorkerConfig, WorkerReadinessTracker, PAYMENT_WORKER_TOKEN_ENV,
};
use crate::sats::{sats_option, to_unit_enum};
use crate::state::AppState;

#[derive(Debug, thiserror::Error)]
pub enum MobileMoneyError {
    #[error("provider authentication failed: {0}")]
    AuthFailed(String),
    #[error("provider reference not found: {0}")]
    NotFound(String),
    #[error("provider transport error: {0}")]
    Transport(String),
    #[error("provider upstream error: {0}")]
    Upstream(String),
    #[error("invalid provider response: {0}")]
    InvalidResponse(String),
    #[error("unsupported provider operation or market/currency: {0}")]
    UnsupportedOperation(String),
    #[error("live provider execution blocked: {0}")]
    LiveExecutionBlocked(String),
    #[error("callback verification failed: {0}")]
    CallbackVerificationFailed(String),
}

#[derive(Clone, Debug)]
pub struct CollectionRequest<'a> {
    pub reference_id: &'a str,
    pub external_id: &'a str,
    pub amount_text: &'a str,
    pub currency_code: &'a str,
    pub payer_msisdn: &'a str,
    pub payer_message: &'a str,
    pub payee_note: &'a str,
    pub callback_url: Option<&'a str>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CollectionSubmission {
    Accepted,
    AlreadyExists,
    Rejected { reason: String },
    Unknown { reason: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VerifiedState {
    Pending,
    Confirmed,
    Failed,
    Expired,
    Unknown,
}

impl VerifiedState {
    #[must_use]
    pub const fn stdb_variant(self) -> &'static str {
        match self {
            Self::Pending => "Pending",
            Self::Confirmed => "Confirmed",
            Self::Failed => "Failed",
            Self::Expired => "Expired",
            Self::Unknown => "Unknown",
        }
    }

    #[must_use]
    pub const fn is_terminal(self) -> bool {
        matches!(self, Self::Confirmed | Self::Failed | Self::Expired)
    }
}

#[derive(Clone, Debug)]
pub struct VerifiedCollectionStatus {
    pub state: VerifiedState,
    pub raw_status: String,
    pub financial_transaction_id: Option<String>,
    pub external_id: Option<String>,
    pub amount_text: String,
    pub currency_code: String,
    pub failure_reason: Option<String>,
    pub raw_body: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthCheckResult {
    pub target_environment: String,
    pub currency: Option<String>,
    pub available_balance: Option<String>,
}

/// Normalize a strictly positive unsigned decimal string for exact comparison.
pub fn normalize_amount_text(raw: &str) -> Result<String, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 32 {
        return Err(ApiError::BadRequest(
            "amount must be a positive number".into(),
        ));
    }
    let mut parts = trimmed.split('.');
    let int_part = parts.next().unwrap_or("");
    let frac_part = parts.next();
    if parts.next().is_some()
        || int_part.is_empty()
        || !int_part.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(ApiError::BadRequest(
            "amount must contain only digits and at most one decimal point".into(),
        ));
    }
    let clean_int = int_part.trim_start_matches('0');
    let clean_int = if clean_int.is_empty() { "0" } else { clean_int };
    let clean_frac = match frac_part {
        Some(f) if !f.is_empty() && f.bytes().all(|b| b.is_ascii_digit()) => {
            f.trim_end_matches('0')
        }
        Some(_) => {
            return Err(ApiError::BadRequest(
                "amount fractional part must contain only digits".into(),
            ));
        }
        None => "",
    };
    if clean_int == "0" && clean_frac.is_empty() {
        return Err(ApiError::BadRequest(
            "amount must be strictly positive".into(),
        ));
    }
    if clean_frac.is_empty() {
        Ok(clean_int.to_string())
    } else {
        Ok(format!("{clean_int}.{clean_frac}"))
    }
}

/// Dispatch verified status into SpacetimeDB (`record_payment_provider_verification`)
/// under the registered `PaymentProviderPrincipal` (`InternalRouteAuthority::PaymentProviderWebhook`).
pub async fn record_verification_in_stdb(
    state: &AppState,
    organization_id: u64,
    connection_id: u64,
    intent_id: u64,
    intent_key: &str,
    verified: &VerifiedCollectionStatus,
    event_key: &str,
) -> Result<(), ApiError> {
    let fingerprint = sha256_hex(verified.raw_body.as_bytes());
    let amount = normalize_amount_text(&verified.amount_text).unwrap_or_else(|_| "0".into());
    let currency = if verified.currency_code.len() == 3 {
        verified.currency_code.to_ascii_uppercase()
    } else {
        "XXX".to_string()
    };
    let params = json!({
        "connection_id": connection_id,
        "intent_id": intent_id,
        "event_key": event_key,
        "event_fingerprint": fingerprint,
        "provider_reference": intent_key,
        "verified_status": if verified.raw_status.is_empty() { "UNKNOWN" } else { &verified.raw_status },
        "target_state": to_unit_enum(&json!(verified.state.stdb_variant()))?,
        "financial_transaction_id": sats_option(verified.financial_transaction_id.as_deref()),
        "amount_text": amount,
        "currency_code": currency,
        "failure_reason": sats_option(verified.failure_reason.as_deref()),
    });
    dispatch_internal_reducer(
        state,
        InternalRouteAuthority::PaymentProviderWebhook,
        Some(organization_id),
        "record_payment_provider_verification",
        json!([organization_id, params]),
    )
    .await
}

pub(crate) async fn verify_and_apply_poll(
    state: &AppState,
    pool: &deadpool_postgres::Pool,
    enc_key: &[u8; 32],
    lease: &PollLease,
    source_event_key: Option<&str>,
) -> Result<VerifiedState, ApiError> {
    let Some(secret_row) = store::get_secret(pool, &lease.credentials_reference)
        .await
        .map_err(ApiError::unavailable)?
    else {
        return Err(ApiError::NotFound(
            "provider credentials secret is missing".into(),
        ));
    };
    let Some(enc_creds) = secret_row.encrypted_credentials.as_deref() else {
        return Err(ApiError::BadRequest(
            "connection is in manual mode (no credentials)".into(),
        ));
    };
    let secrets = decrypt_secrets(enc_key, enc_creds)?;
    let sandbox = lease.environment == "sandbox";
    let client = MtnMomoClient::for_environment(sandbox).map_err(ApiError::internal)?;
    let cache_key = format!("conn-{}", lease.connection_id);
    let ctx = MtnMomoContext {
        cache_key: &cache_key,
        target_environment: &lease.target_environment,
        secrets: &secrets,
    };

    let mut verified = client
        .query_status(&ctx, &lease.intent_key)
        .await
        .map_err(|e| match e {
            MobileMoneyError::AuthFailed(m) => ApiError::Forbidden(m),
            MobileMoneyError::NotFound(m) => ApiError::NotFound(m),
            other => ApiError::unavailable(other),
        })?;

    if verified.state == VerifiedState::Pending && lease.expired {
        verified.state = VerifiedState::Expired;
        verified.raw_status = "EXPIRED_LOCAL_TTL".to_string();
        verified.failure_reason = Some("collection prompt timed out before confirmation".into());
    }

    // Strict amount/currency verification before confirming in SpacetimeDB.
    // On mismatch, record an `Unknown` reconciliation-queue state and fail closed
    // so mismatched provider settlements never auto-confirm or auto-post.
    if verified.state == VerifiedState::Confirmed {
        let got_amt = normalize_amount_text(&verified.amount_text)?;
        let exp_amt = normalize_amount_text(&lease.expected_amount_text)?;
        if got_amt != exp_amt
            || !verified
                .currency_code
                .eq_ignore_ascii_case(&lease.expected_currency_code)
        {
            let mismatch_reason = format!(
                "settlement difference routed to reconciliation queue: provider returned {} {} vs expected {} {}",
                got_amt, verified.currency_code, exp_amt, lease.expected_currency_code
            );
            let mut quarantined = verified.clone();
            quarantined.state = VerifiedState::Unknown;
            quarantined.raw_status = "AMOUNT_OR_CURRENCY_MISMATCH".to_string();
            quarantined.failure_reason = Some(mismatch_reason.clone());
            let mismatch_key = sha256_hex(
                format!(
                    "mismatch:{}:{}:{}:{}",
                    lease.intent_id, got_amt, verified.currency_code, lease.expected_amount_text
                )
                .as_bytes(),
            );
            let _ = record_verification_in_stdb(
                state,
                lease.organization_id,
                lease.connection_id,
                lease.intent_id,
                &lease.intent_key,
                &quarantined,
                &mismatch_key,
            )
            .await;
            return Err(ApiError::Unprocessable(mismatch_reason));
        }
    }

    let event_key = match source_event_key {
        Some(k) => k.to_string(),
        None => sha256_hex(
            format!(
                "poll:{}:{}:{}:{}",
                lease.intent_id,
                verified.raw_status,
                verified.financial_transaction_id.as_deref().unwrap_or(""),
                verified.amount_text
            )
            .as_bytes(),
        ),
    };

    record_verification_in_stdb(
        state,
        lease.organization_id,
        lease.connection_id,
        lease.intent_id,
        &lease.intent_key,
        &verified,
        &event_key,
    )
    .await?;

    if verified.state.is_terminal() {
        let _ = store::complete_poll(pool, lease.intent_id).await;
    } else {
        let _ = store::reschedule_poll(
            pool,
            lease.intent_id,
            store::poll_backoff_secs(lease.attempts),
        )
        .await;
    }
    Ok(verified.state)
}

async fn process_webhook(
    state: &AppState,
    pool: &deadpool_postgres::Pool,
    enc_key: &[u8; 32],
    lease: &WebhookLease,
) -> (InboxOutcome, &'static str) {
    let payload: Value = match serde_json::from_str(&lease.payload_json) {
        Ok(v) => v,
        Err(_) => return (InboxOutcome::Quarantined, "invalid_webhook_json"),
    };
    let Some(ref_hint) = extract_webhook_reference_hint(&payload) else {
        return (InboxOutcome::Quarantined, "missing_reference_hint");
    };
    let poll = match store::find_poll_by_intent_key(pool, lease.connection_id, &ref_hint).await {
        Ok(Some(p)) => p,
        Ok(None) => return (InboxOutcome::Processed, "intent_not_active_or_unknown"),
        Err(_) => return (InboxOutcome::Retry, "poll_lookup_failed"),
    };
    match verify_and_apply_poll(state, pool, enc_key, &poll, Some(&lease.event_key)).await {
        Ok(_) => (InboxOutcome::Processed, "verified_and_recorded"),
        Err(ApiError::Unprocessable(_)) => {
            (InboxOutcome::Quarantined, "amount_or_currency_mismatch")
        }
        Err(ApiError::Forbidden(_) | ApiError::Unauthorized) => (
            InboxOutcome::Quarantined,
            "provider_auth_or_principal_denied",
        ),
        Err(_) => (InboxOutcome::Retry, "verification_unconfirmed"),
    }
}

/// Standalone restart-safe worker for mobile-money webhooks and status polling.
///
/// - `--migrate`: installs/verifies the private `lumiere_payments` schema and exits
///   (requires `LUMIERE_PAYMENT_WORKER_OPT_IN_MIGRATION=1`).
/// - `--check-readiness`: prints JSON release-readiness diagnostics and exits.
/// - default: requires `LUMIERE_PAYMENT_WORKER_ENABLED=1` and `LUMIERE_MOMO_ENABLED=1`,
///   serves `/health` and `/health/ready` probes, and processes webhooks + polls with
///   bounded backoff. Manual payment entry remains usable even when this worker is disabled.
pub async fn run_worker() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let command = parse_worker_args(&args)?;
    let worker_cfg = PaymentWorkerConfig::from_env()?;
    let readiness = WorkerReadinessTracker::new(&worker_cfg);

    match command {
        PaymentWorkerCommand::Migrate => {
            worker_cfg.require_opt_in_migration()?;
            let pool = pg_pool::required_pool()?;
            store::migrate(pool).await?;
            tracing::info!(
                worker_id = %worker_cfg.identity.worker_id,
                "payment-integration-worker opt-in migration completed"
            );
            return Ok(());
        }
        PaymentWorkerCommand::CheckReadiness => {
            let schema_ok = match pg_pool::required_pool() {
                Ok(pool) => store::verify(pool).await.is_ok(),
                Err(_) => false,
            };
            let enc_ok = require_encryption_key().is_ok();
            readiness.mark_bootstrapped(schema_ok, enc_ok);
            let snap = readiness.snapshot();
            println!("{}", serde_json::to_string_pretty(&snap)?);
            if snap.ready {
                return Ok(());
            }
            anyhow::bail!("payment-integration-worker is not ready (see JSON report above)");
        }
        PaymentWorkerCommand::Run => {}
    }

    worker_cfg.require_runtime_enabled()?;
    let pool = pg_pool::required_pool()?;
    store::verify(pool).await?;
    let enc_key = require_encryption_key().map_err(|e| anyhow::anyhow!("{e}"))?;
    let mut config = Config::from_nonreporting_worker_env()?;
    let dedicated_token = std::env::var(PAYMENT_WORKER_TOKEN_ENV)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty());
    if let Some(tok) = dedicated_token {
        config.stdb_server_token = Some(tok);
    }
    if config.stdb_server_token.is_none() {
        anyhow::bail!(
            "{PAYMENT_WORKER_TOKEN_ENV} or STDB_SERVER_TOKEN is required to record verified payment facts"
        );
    }
    let state = AppState::new(config);
    readiness.mark_bootstrapped(true, true);

    let probe_addr = spawn_probe_server(worker_cfg.probe_port, readiness.clone()).await?;
    tracing::info!(
        worker_id = %worker_cfg.identity.worker_id,
        service = %worker_cfg.identity.service_name,
        %probe_addr,
        poll_interval_ms = worker_cfg.poll_interval.as_millis() as u64,
        max_backoff_secs = worker_cfg.max_backoff_secs,
        "payment-integration-worker started"
    );

    loop {
        let mut did_work = false;
        let mut webhooks_handled: u64 = 0;
        let mut polls_handled: u64 = 0;
        let mut verified_txs: u64 = 0;
        let mut tick_error: Option<String> = None;

        let lease_token = format!("{}:{}", worker_cfg.identity.worker_id, new_uuid_v4());
        match store::claim_webhook(pool, &lease_token).await {
            Ok(Some(lease)) => {
                did_work = true;
                webhooks_handled += 1;
                let (outcome, reason) = match tokio::time::timeout(
                    worker_cfg.job_timeout,
                    process_webhook(&state, pool, &enc_key, &lease),
                )
                .await
                {
                    Ok(pair) => {
                        if pair.0 == InboxOutcome::Processed && pair.1 == "verified_and_recorded" {
                            verified_txs += 1;
                        }
                        pair
                    }
                    Err(_) => (InboxOutcome::Retry, "webhook_processing_timeout"),
                };
                if store::finish_webhook(pool, &lease, outcome, reason)
                    .await
                    .is_err()
                {
                    tracing::warn!(
                        worker_id = %worker_cfg.identity.worker_id,
                        inbox_id = lease.id,
                        "failed to finalize webhook lease"
                    );
                }
            }
            Ok(None) => {}
            Err(error) => {
                tick_error = Some(format!("webhook claim failed: {error}"));
                tracing::error!(worker_id = %worker_cfg.identity.worker_id, ?error, "webhook claim failed");
            }
        }

        let poll_token = format!("{}:{}", worker_cfg.identity.worker_id, new_uuid_v4());
        match store::claim_poll(pool, &poll_token).await {
            Ok(Some(lease)) => {
                did_work = true;
                polls_handled += 1;
                let res = tokio::time::timeout(
                    worker_cfg.job_timeout,
                    verify_and_apply_poll(&state, pool, &enc_key, &lease, None),
                )
                .await;
                match res {
                    Ok(Ok(VerifiedState::Confirmed)) => {
                        verified_txs += 1;
                    }
                    Ok(Ok(_)) => {}
                    _ => {
                        let delay =
                            bounded_poll_backoff_secs(lease.attempts, worker_cfg.max_backoff_secs);
                        let _ = store::reschedule_poll(pool, lease.intent_id, delay).await;
                        tracing::warn!(
                            worker_id = %worker_cfg.identity.worker_id,
                            intent_id = lease.intent_id,
                            attempt = lease.attempts,
                            delay_secs = delay,
                            "mobile-money poll attempt unconfirmed; rescheduled with bounded backoff"
                        );
                    }
                }
            }
            Ok(None) => {}
            Err(error) => {
                tick_error = Some(format!("poll schedule claim failed: {error}"));
                tracing::error!(worker_id = %worker_cfg.identity.worker_id, ?error, "poll schedule claim failed");
            }
        }

        if let Some(err) = tick_error {
            readiness.record_tick_error(err, false);
        } else {
            readiness.record_tick_success(webhooks_handled, polls_handled, verified_txs, 0);
        }

        if !did_work {
            tokio::time::sleep(worker_cfg.poll_interval).await;
        }
    }
}
