//! Payment integration worker release readiness, opt-in migration, explicit worker
//! identity, HTTP/probe readiness reporting, bounded polling backoff, and signed
//! callback verification + recovery engine (PAY-02).
//!
//! Manual payment entry remains 100% usable even when this worker is disabled or
//! external payment providers are unreachable.

use std::collections::{BTreeMap, BTreeSet};
use std::net::SocketAddr;
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::{http::StatusCode, routing::get, Json, Router};
use serde::{Deserialize, Serialize};

use crate::mobile_money::crypto::{
    is_momo_enabled, is_payment_worker_enabled, is_payment_worker_opt_in_migration_enabled,
    parse_env_flag, sha256_hex, PAYMENT_WORKER_ENABLED_ENV, PAYMENT_WORKER_OPT_IN_MIGRATION_ENV,
};
use crate::mobile_money::providers::{
    CallbackHeaders, MobileMoneyCollectionAdapter, ProviderExecutionContext,
    DEFAULT_CALLBACK_MAX_SKEW_SECS,
};
use crate::mobile_money::{
    normalize_amount_text, MobileMoneyError, VerifiedCollectionStatus, VerifiedState,
};

pub const PAYMENT_WORKER_IDENTITY_ENV: &str = "LUMIERE_PAYMENT_WORKER_IDENTITY";
pub const PAYMENT_WORKER_PORT_ENV: &str = "LUMIERE_PAYMENT_WORKER_PORT";
pub const PAYMENT_WORKER_POLL_INTERVAL_MS_ENV: &str = "LUMIERE_PAYMENT_WORKER_POLL_INTERVAL_MS";
pub const PAYMENT_WORKER_MAX_BACKOFF_SECS_ENV: &str = "LUMIERE_PAYMENT_WORKER_MAX_BACKOFF_SECS";
pub const PAYMENT_WORKER_JOB_TIMEOUT_SECS_ENV: &str = "LUMIERE_PAYMENT_WORKER_JOB_TIMEOUT_SECS";
pub const PAYMENT_WORKER_CALLBACK_SKEW_SECS_ENV: &str = "LUMIERE_PAYMENT_CALLBACK_MAX_SKEW_SECS";
pub const PAYMENT_WORKER_TOKEN_ENV: &str = "STDB_PAYMENT_WORKER_TOKEN";

pub const DEFAULT_WORKER_IDENTITY: &str = "payment-integration-worker";
pub const PAYMENT_WORKER_SERVICE_NAME: &str = "payment_integration_worker";
pub const DEFAULT_PROBE_PORT: u16 = 8096;
pub const DEFAULT_POLL_INTERVAL_MS: u64 = 2_000;
pub const MIN_POLL_INTERVAL_MS: u64 = 250;
pub const MAX_POLL_INTERVAL_MS: u64 = 60_000;
pub const DEFAULT_MAX_BACKOFF_SECS: u64 = 1_800;
pub const MIN_MAX_BACKOFF_SECS: u64 = 30;
pub const MAX_BACKOFF_SECS_CAP: u64 = 3_600;
pub const DEFAULT_JOB_TIMEOUT_SECS: u64 = 45;
pub const DEFAULT_MAX_CONSECUTIVE_ERRORS: u32 = 5;

/// CLI command parsed for `payment-integration-worker`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PaymentWorkerCommand {
    Run,
    Migrate,
    CheckReadiness,
}

pub fn parse_worker_args(args: &[String]) -> anyhow::Result<PaymentWorkerCommand> {
    match args {
        [] => Ok(PaymentWorkerCommand::Run),
        [flag] if flag == "--migrate" => Ok(PaymentWorkerCommand::Migrate),
        [flag] if flag == "--check-readiness" => Ok(PaymentWorkerCommand::CheckReadiness),
        _ => anyhow::bail!("usage: payment-integration-worker [--migrate | --check-readiness]"),
    }
}

/// Explicit, validated worker identity (never contains raw credentials).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerIdentity {
    pub worker_id: String,
    pub service_name: String,
    pub dedicated_token_configured: bool,
}

impl WorkerIdentity {
    pub fn parse(raw: Option<&str>, dedicated_token_configured: bool) -> anyhow::Result<Self> {
        let candidate = raw
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_WORKER_IDENTITY);
        if candidate.len() > 96
            || !candidate
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'@'))
        {
            anyhow::bail!(
                "{PAYMENT_WORKER_IDENTITY_ENV} must be 1..=96 safe ASCII characters (a-z, 0-9, '-', '_', '.', '@')"
            );
        }
        Ok(Self {
            worker_id: candidate.to_string(),
            service_name: PAYMENT_WORKER_SERVICE_NAME.to_string(),
            dedicated_token_configured,
        })
    }
}

/// Safe, off-by-default configuration for `payment-integration-worker`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PaymentWorkerConfig {
    pub worker_enabled: bool,
    pub opt_in_migration_enabled: bool,
    pub momo_transport_enabled: bool,
    pub identity: WorkerIdentity,
    pub probe_port: u16,
    pub poll_interval: Duration,
    pub max_backoff_secs: u64,
    pub job_timeout: Duration,
    pub callback_max_skew_secs: i64,
    pub max_consecutive_errors: u32,
}

impl PaymentWorkerConfig {
    /// Load configuration from environment variables with safe off-by-default flags.
    pub fn from_env() -> anyhow::Result<Self> {
        Self::from_lookup(|k| std::env::var(k).ok())
    }

    pub fn from_lookup<F>(lookup: F) -> anyhow::Result<Self>
    where
        F: Fn(&str) -> Option<String>,
    {
        let worker_enabled = parse_env_flag(lookup(PAYMENT_WORKER_ENABLED_ENV).as_deref());
        let opt_in_migration_enabled =
            parse_env_flag(lookup(PAYMENT_WORKER_OPT_IN_MIGRATION_ENV).as_deref());
        let momo_transport_enabled = parse_env_flag(lookup("LUMIERE_MOMO_ENABLED").as_deref());
        let dedicated_token_configured = lookup(PAYMENT_WORKER_TOKEN_ENV)
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty());
        let identity = WorkerIdentity::parse(
            lookup(PAYMENT_WORKER_IDENTITY_ENV).as_deref(),
            dedicated_token_configured,
        )?;
        let probe_port = lookup(PAYMENT_WORKER_PORT_ENV)
            .and_then(|v| v.trim().parse::<u16>().ok())
            .unwrap_or(DEFAULT_PROBE_PORT);
        let poll_interval_ms = lookup(PAYMENT_WORKER_POLL_INTERVAL_MS_ENV)
            .and_then(|v| v.trim().parse::<u64>().ok())
            .unwrap_or(DEFAULT_POLL_INTERVAL_MS)
            .clamp(MIN_POLL_INTERVAL_MS, MAX_POLL_INTERVAL_MS);
        let max_backoff_secs = lookup(PAYMENT_WORKER_MAX_BACKOFF_SECS_ENV)
            .and_then(|v| v.trim().parse::<u64>().ok())
            .unwrap_or(DEFAULT_MAX_BACKOFF_SECS)
            .clamp(MIN_MAX_BACKOFF_SECS, MAX_BACKOFF_SECS_CAP);
        let job_timeout_secs = lookup(PAYMENT_WORKER_JOB_TIMEOUT_SECS_ENV)
            .and_then(|v| v.trim().parse::<u64>().ok())
            .unwrap_or(DEFAULT_JOB_TIMEOUT_SECS)
            .clamp(5, 120);
        let callback_max_skew_secs = lookup(PAYMENT_WORKER_CALLBACK_SKEW_SECS_ENV)
            .and_then(|v| v.trim().parse::<i64>().ok())
            .unwrap_or(DEFAULT_CALLBACK_MAX_SKEW_SECS)
            .clamp(30, 3_600);

        Ok(Self {
            worker_enabled,
            opt_in_migration_enabled,
            momo_transport_enabled,
            identity,
            probe_port,
            poll_interval: Duration::from_millis(poll_interval_ms),
            max_backoff_secs,
            job_timeout: Duration::from_secs(job_timeout_secs),
            callback_max_skew_secs,
            max_consecutive_errors: DEFAULT_MAX_CONSECUTIVE_ERRORS,
        })
    }

    /// Fail-closed check for opt-in schema migration (`--migrate`).
    pub fn require_opt_in_migration(&self) -> anyhow::Result<()> {
        if !self.opt_in_migration_enabled {
            anyhow::bail!(
                "{PAYMENT_WORKER_OPT_IN_MIGRATION_ENV}=1 is required to run payment-integration-worker --migrate (safe off-by-default)"
            );
        }
        Ok(())
    }

    /// Fail-closed check before starting the live polling & callback loop.
    pub fn require_runtime_enabled(&self) -> anyhow::Result<()> {
        if !self.worker_enabled {
            anyhow::bail!(
                "{PAYMENT_WORKER_ENABLED_ENV}=1 is required to run payment-integration-worker (safe off-by-default; manual payment entry remains available)"
            );
        }
        if !self.momo_transport_enabled {
            anyhow::bail!(
                "LUMIERE_MOMO_ENABLED=1 is required for payment-integration-worker (manual payment entry remains available)"
            );
        }
        Ok(())
    }
}

/// Bounded monotonic backoff sequence in seconds: `10, 30, 60, 180, 600, 1800`
/// capped at `max_backoff_secs`.
#[must_use]
pub fn bounded_poll_backoff_secs(attempts: i32, max_backoff_secs: u64) -> f64 {
    let base: f64 = match attempts {
        ..=1 => 10.0,
        2 => 30.0,
        3 => 60.0,
        4 => 180.0,
        5 => 600.0,
        _ => 1800.0,
    };
    let cap = (max_backoff_secs.clamp(MIN_MAX_BACKOFF_SECS, MAX_BACKOFF_SECS_CAP)) as f64;
    base.min(cap)
}

/// Manual payment entry is ALWAYS independent of external payment worker availability.
#[must_use]
pub const fn manual_payment_entry_available() -> bool {
    true
}

/// Snapshot exposed by `/health/ready` and `/v1/payments/mobile-money/capabilities`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerReadinessSnapshot {
    pub ready: bool,
    pub worker_enabled: bool,
    pub opt_in_migration_enabled: bool,
    pub momo_transport_enabled: bool,
    pub manual_payment_entry_available: bool,
    pub schema_verified: bool,
    pub encryption_key_configured: bool,
    pub provider_reachable: bool,
    pub worker_id: String,
    pub service_name: String,
    pub dedicated_token_configured: bool,
    pub last_successful_tick_unix_ms: Option<u64>,
    pub consecutive_errors: u32,
    pub processed_webhooks: u64,
    pub processed_polls: u64,
    pub verified_transactions: u64,
    pub duplicate_callbacks_ignored: u64,
    pub last_error: Option<String>,
}

/// Thread-safe readiness tracker for `/health` and `/health/ready` probes.
#[derive(Clone)]
pub struct WorkerReadinessTracker {
    inner: Arc<RwLock<WorkerReadinessSnapshot>>,
    max_consecutive_errors: u32,
}

impl WorkerReadinessTracker {
    #[must_use]
    pub fn new(config: &PaymentWorkerConfig) -> Self {
        let initial = WorkerReadinessSnapshot {
            ready: false,
            worker_enabled: config.worker_enabled,
            opt_in_migration_enabled: config.opt_in_migration_enabled,
            momo_transport_enabled: config.momo_transport_enabled,
            manual_payment_entry_available: manual_payment_entry_available(),
            schema_verified: false,
            encryption_key_configured: false,
            provider_reachable: true,
            worker_id: config.identity.worker_id.clone(),
            service_name: config.identity.service_name.clone(),
            dedicated_token_configured: config.identity.dedicated_token_configured,
            last_successful_tick_unix_ms: None,
            consecutive_errors: 0,
            processed_webhooks: 0,
            processed_polls: 0,
            verified_transactions: 0,
            duplicate_callbacks_ignored: 0,
            last_error: None,
        };
        Self {
            inner: Arc::new(RwLock::new(initial)),
            max_consecutive_errors: config.max_consecutive_errors,
        }
    }

    #[must_use]
    pub fn snapshot(&self) -> WorkerReadinessSnapshot {
        match self.inner.read() {
            Ok(guard) => guard.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    pub fn mark_bootstrapped(&self, schema_verified: bool, encryption_key_configured: bool) {
        let mut guard = match self.inner.write() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        guard.schema_verified = schema_verified;
        guard.encryption_key_configured = encryption_key_configured;
        recompute_ready(&mut guard, self.max_consecutive_errors);
    }

    pub fn record_tick_success(
        &self,
        webhooks: u64,
        polls: u64,
        verified_txs: u64,
        dup_callbacks: u64,
    ) {
        let mut guard = match self.inner.write() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        guard.consecutive_errors = 0;
        guard.provider_reachable = true;
        guard.last_error = None;
        guard.processed_webhooks = guard.processed_webhooks.saturating_add(webhooks);
        guard.processed_polls = guard.processed_polls.saturating_add(polls);
        guard.verified_transactions = guard.verified_transactions.saturating_add(verified_txs);
        guard.duplicate_callbacks_ignored = guard
            .duplicate_callbacks_ignored
            .saturating_add(dup_callbacks);
        guard.last_successful_tick_unix_ms = Some(now_unix_ms());
        recompute_ready(&mut guard, self.max_consecutive_errors);
    }

    pub fn record_tick_error(&self, err: impl Into<String>, provider_reachable: bool) {
        let mut guard = match self.inner.write() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        guard.consecutive_errors = guard.consecutive_errors.saturating_add(1);
        guard.provider_reachable = provider_reachable;
        guard.last_error = Some(err.into());
        recompute_ready(&mut guard, self.max_consecutive_errors);
    }
}

fn recompute_ready(snap: &mut WorkerReadinessSnapshot, max_errors: u32) {
    snap.ready = snap.worker_enabled
        && snap.momo_transport_enabled
        && snap.schema_verified
        && snap.encryption_key_configured
        && snap.consecutive_errors < max_errors;
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Build the HTTP health and readiness probe router (`/health` and `/health/ready`).
pub fn build_probe_router(tracker: WorkerReadinessTracker) -> Router {
    let health_tracker = tracker.clone();
    Router::new()
        .route(
            "/health",
            get(move || {
                let snap = health_tracker.snapshot();
                async move {
                    (
                        StatusCode::OK,
                        Json(serde_json::json!({
                            "status": "ok",
                            "workerId": snap.worker_id,
                            "service": snap.service_name,
                            "manualPaymentEntryAvailable": snap.manual_payment_entry_available,
                        })),
                    )
                }
            }),
        )
        .route(
            "/health/ready",
            get(move || {
                let snap = tracker.snapshot();
                async move {
                    let status = if snap.ready {
                        StatusCode::OK
                    } else {
                        StatusCode::SERVICE_UNAVAILABLE
                    };
                    (status, Json(snap))
                }
            }),
        )
}

/// Spawn the background HTTP probe server on `0.0.0.0:<port>`.
pub async fn spawn_probe_server(
    port: u16,
    tracker: WorkerReadinessTracker,
) -> anyhow::Result<SocketAddr> {
    let app = build_probe_router(tracker);
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port))).await?;
    let addr = listener.local_addr()?;
    tokio::spawn(async move {
        if let Err(error) = axum::serve(listener, app).await {
            tracing::error!(%error, "payment-integration-worker probe server stopped");
        }
    });
    Ok(addr)
}

/// Return current environment readiness summary for API diagnostics (safe when worker is off).
#[must_use]
pub fn current_env_worker_readiness() -> WorkerReadinessSnapshot {
    let cfg = PaymentWorkerConfig::from_env().unwrap_or_else(|_| PaymentWorkerConfig {
        worker_enabled: is_payment_worker_enabled(),
        opt_in_migration_enabled: is_payment_worker_opt_in_migration_enabled(),
        momo_transport_enabled: is_momo_enabled(),
        identity: WorkerIdentity {
            worker_id: DEFAULT_WORKER_IDENTITY.to_string(),
            service_name: PAYMENT_WORKER_SERVICE_NAME.to_string(),
            dedicated_token_configured: false,
        },
        probe_port: DEFAULT_PROBE_PORT,
        poll_interval: Duration::from_millis(DEFAULT_POLL_INTERVAL_MS),
        max_backoff_secs: DEFAULT_MAX_BACKOFF_SECS,
        job_timeout: Duration::from_secs(DEFAULT_JOB_TIMEOUT_SECS),
        callback_max_skew_secs: DEFAULT_CALLBACK_MAX_SKEW_SECS,
        max_consecutive_errors: DEFAULT_MAX_CONSECUTIVE_ERRORS,
    });
    let tracker = WorkerReadinessTracker::new(&cfg);
    tracker.snapshot()
}

// ── Restart-safe, exact-once verification engine (used by worker & acceptance tests) ──

/// Tracked collection intent inside the deterministic worker state machine.
#[derive(Clone, Debug)]
pub struct TrackedCollectionIntent {
    pub intent_id: u64,
    pub provider_reference: String,
    pub expected_amount_text: String,
    pub expected_currency_code: String,
    pub created_at_secs: i64,
    pub expires_at_secs: i64,
    pub attempts: i32,
    pub next_poll_at_secs: i64,
    pub lease_owner: Option<String>,
    pub lease_until_secs: Option<i64>,
    pub terminal_state: Option<VerifiedState>,
}

/// Verified transaction materialized exactly once per `(provider_reference)`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VerifiedTransactionRecord {
    pub intent_id: u64,
    pub provider_reference: String,
    pub financial_transaction_id: Option<String>,
    pub amount_text: String,
    pub currency_code: String,
    pub confirmed_by_worker_id: String,
    pub event_key: String,
}

/// Terminal or intermediate verification receipt recorded in replay ledger.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VerificationReceiptRecord {
    pub intent_id: u64,
    pub provider_reference: String,
    pub state: VerifiedState,
    pub raw_status: String,
    pub event_key: String,
    pub worker_id: String,
}

/// Queued webhook envelope awaiting signed verification + active provider status check.
#[derive(Clone, Debug)]
pub struct QueuedCallbackJob {
    pub id: u64,
    pub headers: CallbackHeaders,
    pub raw_body: Vec<u8>,
    pub received_at_secs: i64,
    pub lease_owner: Option<String>,
    pub lease_until_secs: Option<i64>,
    pub completed: bool,
    pub quarantined_reason: Option<String>,
}

/// Deterministic, restart-safe in-memory worker state used to prove exact-once
/// transaction materialization across callbacks, polling, timeouts, and worker restarts.
#[derive(Default)]
pub struct DeterministicPaymentQueue {
    pub intents: BTreeMap<String, TrackedCollectionIntent>,
    pub callbacks: Vec<QueuedCallbackJob>,
    pub seen_event_keys: BTreeSet<String>,
    pub receipts: Vec<VerificationReceiptRecord>,
    /// Keyed by canonical provider_reference -> enforces at most one verified transaction.
    pub verified_transactions: BTreeMap<String, VerifiedTransactionRecord>,
    pub confirmed_write_attempts: u64,
    pub duplicate_callbacks_ignored: u64,
}

impl DeterministicPaymentQueue {
    pub fn register_intent(&mut self, intent: TrackedCollectionIntent) {
        self.intents
            .insert(intent.provider_reference.clone(), intent);
    }

    pub fn enqueue_callback(
        &mut self,
        headers: CallbackHeaders,
        raw_body: Vec<u8>,
        received_at_secs: i64,
    ) -> u64 {
        let id = (self.callbacks.len() as u64) + 1;
        self.callbacks.push(QueuedCallbackJob {
            id,
            headers,
            raw_body,
            received_at_secs,
            lease_owner: None,
            lease_until_secs: None,
            completed: false,
            quarantined_reason: None,
        });
        id
    }

    /// Simulate worker #1 claiming a poll lease and crashing before finalizing it.
    pub fn claim_poll_and_simulate_crash(
        &mut self,
        worker_id: &str,
        now_secs: i64,
        lease_secs: i64,
    ) -> Option<String> {
        let candidate_key = self
            .intents
            .values()
            .find(|i| {
                i.terminal_state.is_none()
                    && i.next_poll_at_secs <= now_secs
                    && i.lease_until_secs.map_or(true, |until| until < now_secs)
            })
            .map(|i| i.provider_reference.clone())?;
        if let Some(intent) = self.intents.get_mut(&candidate_key) {
            intent.attempts += 1;
            intent.lease_owner = Some(worker_id.to_string());
            intent.lease_until_secs = Some(now_secs + lease_secs);
        }
        Some(candidate_key)
    }

    /// Process one due callback with HMAC verification + active provider status check.
    pub async fn process_next_callback(
        &mut self,
        worker_id: &str,
        webhook_secret: &str,
        adapter: &dyn MobileMoneyCollectionAdapter,
        ctx: &ProviderExecutionContext<'_>,
        now_secs: i64,
        max_skew_secs: i64,
    ) -> Result<bool, MobileMoneyError> {
        let Some(idx) = self.callbacks.iter().position(|cb| {
            !cb.completed
                && cb.quarantined_reason.is_none()
                && cb.lease_until_secs.map_or(true, |until| until < now_secs)
        }) else {
            return Ok(false);
        };
        let (headers, raw_body) = {
            let job = &mut self.callbacks[idx];
            job.lease_owner = Some(worker_id.to_string());
            job.lease_until_secs = Some(now_secs + 60);
            (job.headers.clone(), job.raw_body.clone())
        };

        let verified_cb = match adapter.verify_callback(
            webhook_secret,
            &headers,
            &raw_body,
            now_secs,
            max_skew_secs,
        ) {
            Ok(v) => v,
            Err(err) => {
                self.callbacks[idx].quarantined_reason = Some(err.to_string());
                self.callbacks[idx].lease_owner = None;
                self.callbacks[idx].lease_until_secs = None;
                return Err(err);
            }
        };

        // Deduplicate exact callback event replay before doing redundant work.
        if !self.seen_event_keys.insert(verified_cb.event_key.clone()) {
            self.duplicate_callbacks_ignored += 1;
            self.callbacks[idx].completed = true;
            self.callbacks[idx].lease_owner = None;
            self.callbacks[idx].lease_until_secs = None;
            return Ok(true);
        }

        let Some(intent_snapshot) = self.intents.get(&verified_cb.reference_hint).cloned() else {
            self.callbacks[idx].completed = true;
            return Ok(true);
        };

        // Delayed callback arriving after polling already finalized this reference: idempotent no-op!
        if intent_snapshot.terminal_state.is_some()
            || self
                .verified_transactions
                .contains_key(&intent_snapshot.provider_reference)
        {
            self.duplicate_callbacks_ignored += 1;
            self.callbacks[idx].completed = true;
            self.callbacks[idx].lease_owner = None;
            self.callbacks[idx].lease_until_secs = None;
            return Ok(true);
        }

        let status = adapter
            .query_status(ctx, &intent_snapshot.provider_reference)
            .await?;
        self.apply_verified_status(
            worker_id,
            &intent_snapshot.provider_reference,
            status,
            verified_cb.event_key,
            now_secs,
            DEFAULT_MAX_BACKOFF_SECS,
        )?;
        self.callbacks[idx].completed = true;
        self.callbacks[idx].lease_owner = None;
        self.callbacks[idx].lease_until_secs = None;
        Ok(true)
    }

    /// Process one due poll schedule item with bounded backoff and local TTL expiry.
    pub async fn process_next_poll(
        &mut self,
        worker_id: &str,
        adapter: &dyn MobileMoneyCollectionAdapter,
        ctx: &ProviderExecutionContext<'_>,
        now_secs: i64,
        max_backoff_secs: u64,
    ) -> Result<bool, MobileMoneyError> {
        let Some(ref_key) = self
            .intents
            .values()
            .find(|i| {
                i.terminal_state.is_none()
                    && i.next_poll_at_secs <= now_secs
                    && i.lease_until_secs.map_or(true, |until| until < now_secs)
            })
            .map(|i| i.provider_reference.clone())
        else {
            return Ok(false);
        };

        if let Some(intent) = self.intents.get_mut(&ref_key) {
            intent.attempts += 1;
            intent.lease_owner = Some(worker_id.to_string());
            intent.lease_until_secs = Some(now_secs + 60);
        }

        let status = adapter.query_status(ctx, &ref_key).await?;
        let event_key = sha256_hex(
            format!(
                "poll:{ref_key}:{}:{}",
                status.raw_status,
                status.financial_transaction_id.as_deref().unwrap_or("")
            )
            .as_bytes(),
        );
        self.apply_verified_status(
            worker_id,
            &ref_key,
            status,
            event_key,
            now_secs,
            max_backoff_secs,
        )?;
        Ok(true)
    }

    fn apply_verified_status(
        &mut self,
        worker_id: &str,
        provider_reference: &str,
        mut verified: VerifiedCollectionStatus,
        event_key: String,
        now_secs: i64,
        max_backoff_secs: u64,
    ) -> Result<(), MobileMoneyError> {
        let Some(intent) = self.intents.get_mut(provider_reference) else {
            return Ok(());
        };
        if verified.state == VerifiedState::Pending && now_secs > intent.expires_at_secs {
            verified.state = VerifiedState::Expired;
            verified.raw_status = "EXPIRED_LOCAL_TTL".to_string();
            verified.failure_reason =
                Some("collection prompt timed out before confirmation".into());
        }

        // Strict amount & currency check before confirming.
        if verified.state == VerifiedState::Confirmed {
            let got_amt = normalize_amount_text(&verified.amount_text)
                .map_err(|e| MobileMoneyError::InvalidResponse(e.to_string()))?;
            let exp_amt = normalize_amount_text(&intent.expected_amount_text)
                .map_err(|e| MobileMoneyError::InvalidResponse(e.to_string()))?;
            if got_amt != exp_amt
                || !verified
                    .currency_code
                    .eq_ignore_ascii_case(&intent.expected_currency_code)
            {
                return Err(MobileMoneyError::InvalidResponse(format!(
                    "amount/currency mismatch: provider returned {} {} vs expected {} {}",
                    got_amt, verified.currency_code, exp_amt, intent.expected_currency_code
                )));
            }
        }

        let intent_id = intent.intent_id;
        let attempts = intent.attempts;
        intent.lease_owner = None;
        intent.lease_until_secs = None;

        if verified.state.is_terminal() {
            intent.terminal_state = Some(verified.state);
        } else {
            let delay = bounded_poll_backoff_secs(attempts, max_backoff_secs) as i64;
            intent.next_poll_at_secs = now_secs + delay;
        }

        self.receipts.push(VerificationReceiptRecord {
            intent_id,
            provider_reference: provider_reference.to_string(),
            state: verified.state,
            raw_status: verified.raw_status.clone(),
            event_key: event_key.clone(),
            worker_id: worker_id.to_string(),
        });

        if verified.state == VerifiedState::Confirmed {
            // Exact-once materialization keyed by provider_reference.
            self.verified_transactions
                .entry(provider_reference.to_string())
                .or_insert_with(|| {
                    self.confirmed_write_attempts += 1;
                    VerifiedTransactionRecord {
                        intent_id,
                        provider_reference: provider_reference.to_string(),
                        financial_transaction_id: verified.financial_transaction_id,
                        amount_text: verified.amount_text,
                        currency_code: verified.currency_code,
                        confirmed_by_worker_id: worker_id.to_string(),
                        event_key,
                    }
                });
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mobile_money::crypto::{compute_hmac_sha256_hex, MtnMomoSecrets};
    use crate::mobile_money::mtn_momo::MtnMomoClient;
    use crate::mobile_money::providers::ProviderCredentials;
    use axum::{
        body::Body,
        extract::{Path, State},
        http::{HeaderMap, Request},
        routing::{get, post},
        Json, Router,
    };
    use serde_json::json;
    use std::path::PathBuf;
    use tokio::net::TcpListener;
    use tower::ServiceExt;

    #[test]
    fn pay02_manifest_and_runtime_contract_test() {
        // 1. Safe off-by-default flags when env is unset.
        let default_cfg = PaymentWorkerConfig::from_lookup(|_| None).expect("default config");
        assert!(!default_cfg.worker_enabled);
        assert!(!default_cfg.opt_in_migration_enabled);
        assert!(!default_cfg.momo_transport_enabled);
        assert!(default_cfg.require_opt_in_migration().is_err());
        assert!(default_cfg.require_runtime_enabled().is_err());
        assert!(manual_payment_entry_available());

        // 2. Opt-in migration & runtime enabled work explicitly.
        let enabled_cfg = PaymentWorkerConfig::from_lookup(|k| match k {
            PAYMENT_WORKER_ENABLED_ENV => Some("1".into()),
            PAYMENT_WORKER_OPT_IN_MIGRATION_ENV => Some("1".into()),
            "LUMIERE_MOMO_ENABLED" => Some("1".into()),
            PAYMENT_WORKER_IDENTITY_ENV => Some("payment-worker-eu-1".into()),
            PAYMENT_WORKER_TOKEN_ENV => Some("tok-dedicated".into()),
            PAYMENT_WORKER_MAX_BACKOFF_SECS_ENV => Some("300".into()),
            _ => None,
        })
        .expect("enabled config");
        assert!(enabled_cfg.require_opt_in_migration().is_ok());
        assert!(enabled_cfg.require_runtime_enabled().is_ok());
        assert_eq!(enabled_cfg.identity.worker_id, "payment-worker-eu-1");
        assert!(enabled_cfg.identity.dedicated_token_configured);
        assert_eq!(
            bounded_poll_backoff_secs(10, enabled_cfg.max_backoff_secs),
            300.0
        );

        // 3. Invalid worker identity is rejected fail-closed.
        assert!(WorkerIdentity::parse(Some("bad worker id! /\\"), false).is_err());

        // 4. Cargo.toml registers payment-integration-worker binary & release guide documents flags.
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let cargo_toml = std::fs::read_to_string(manifest_dir.join("Cargo.toml"))
            .expect("read api-server/Cargo.toml");
        assert!(cargo_toml.contains("name = \"payment-integration-worker\""));
        assert!(cargo_toml.contains("path = \"src/bin/payment-integration-worker.rs\""));

        let repo_root = manifest_dir.parent().expect("repo root from api-server");
        let guide_path = repo_root.join("docs/guides/payment-integration-worker-release.md");
        let guide = std::fs::read_to_string(&guide_path)
            .expect("docs/guides/payment-integration-worker-release.md must exist");
        for required_token in [
            PAYMENT_WORKER_ENABLED_ENV,
            PAYMENT_WORKER_OPT_IN_MIGRATION_ENV,
            PAYMENT_WORKER_IDENTITY_ENV,
            "/health/ready",
            "--migrate",
            "--check-readiness",
            "manual payment",
        ] {
            assert!(
                guide.contains(required_token),
                "release guide missing required token: {required_token}"
            );
        }
    }

    #[tokio::test]
    async fn pay02_probe_router_reports_readiness_and_manual_fallback() {
        let cfg = PaymentWorkerConfig::from_lookup(|k| match k {
            PAYMENT_WORKER_ENABLED_ENV => Some("1".into()),
            "LUMIERE_MOMO_ENABLED" => Some("1".into()),
            PAYMENT_WORKER_IDENTITY_ENV => Some("worker-probe-test".into()),
            _ => None,
        })
        .expect("cfg");
        let tracker = WorkerReadinessTracker::new(&cfg);
        let app = build_probe_router(tracker.clone());

        // Before bootstrap -> /health is 200, /health/ready is 503 (manual entry still true).
        let health_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(health_resp.status(), StatusCode::OK);

        let unready_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/health/ready")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unready_resp.status(), StatusCode::SERVICE_UNAVAILABLE);

        // After bootstrap -> /health/ready becomes 200.
        tracker.mark_bootstrapped(true, true);
        tracker.record_tick_success(1, 1, 1, 0);
        let ready_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/health/ready")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ready_resp.status(), StatusCode::OK);

        // After max consecutive errors -> degrades back to 503 while manual entry stays true.
        for _ in 0..DEFAULT_MAX_CONSECUTIVE_ERRORS {
            tracker.record_tick_error("mtn upstream timeout", false);
        }
        let degraded_snap = tracker.snapshot();
        assert!(!degraded_snap.ready);
        assert!(degraded_snap.manual_payment_entry_available);
        let degraded_resp = app
            .oneshot(
                Request::builder()
                    .uri("/health/ready")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(degraded_resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    }

    #[derive(Clone, Default)]
    struct MockMtnState {
        statuses: Arc<std::sync::Mutex<BTreeMap<String, (String, Option<String>, Option<String>)>>>,
    }

    async fn spawn_acceptance_mtn_server(state: MockMtnState) -> String {
        let app = Router::new()
            .route(
                "/collection/token/",
                post(|_headers: HeaderMap| async {
                    (
                        StatusCode::OK,
                        Json(json!({"access_token": "tok-accept", "expires_in": 3600})),
                    )
                }),
            )
            .route(
                "/collection/v1_0/requesttopay/:id",
                get(
                    |State(st): State<MockMtnState>, Path(id): Path<String>| async move {
                        let map = st.statuses.lock().expect("lock");
                        let (status, fin_id, reason) = map
                            .get(&id)
                            .cloned()
                            .unwrap_or_else(|| ("PENDING".to_string(), None, None));
                        (
                            StatusCode::OK,
                            Json(json!({
                                "amount": "150",
                                "currency": "EUR",
                                "financialTransactionId": fin_id,
                                "externalId": id,
                                "status": status,
                                "reason": reason
                            })),
                        )
                    },
                ),
            )
            .with_state(state);
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            axum::serve(listener, app).await.expect("serve");
        });
        format!("http://{addr}")
    }

    fn sign_callback(secret: &str, ts: i64, body: &[u8]) -> CallbackHeaders {
        let mut payload = format!("{ts}.").into_bytes();
        payload.extend_from_slice(body);
        CallbackHeaders {
            signature: Some(format!(
                "sha256={}",
                compute_hmac_sha256_hex(secret, &payload)
            )),
            timestamp_secs: Some(ts),
            nonce: None,
        }
    }

    fn mk_intent(
        id: u64,
        reference: &str,
        now_secs: i64,
        ttl_secs: i64,
    ) -> TrackedCollectionIntent {
        TrackedCollectionIntent {
            intent_id: id,
            provider_reference: reference.to_string(),
            expected_amount_text: "150".to_string(),
            expected_currency_code: "EUR".to_string(),
            created_at_secs: now_secs,
            expires_at_secs: now_secs + ttl_secs,
            attempts: 0,
            next_poll_at_secs: now_secs,
            lease_owner: None,
            lease_until_secs: None,
            terminal_state: None,
        }
    }

    /// Full PAY-02 acceptance suite against live local mock MTN server covering:
    /// success, decline, timeout, delayed callback, duplicate callback, missing callback
    /// (polling catch-up), and worker restart — proving 1 provider reference yields
    /// exactly 1 verified transaction across all permutations.
    #[tokio::test]
    async fn pay02_worker_acceptance_all_permutations_yield_exact_once_transactions() {
        let mtn_state = MockMtnState::default();
        {
            let mut map = mtn_state.statuses.lock().expect("lock");
            map.insert(
                "ref-success".into(),
                ("SUCCESSFUL".into(), Some("FIN-SUCCESS".into()), None),
            );
            map.insert(
                "ref-decline".into(),
                ("FAILED".into(), None, Some("APPROVAL_REJECTED".into())),
            );
            map.insert("ref-timeout".into(), ("PENDING".into(), None, None));
            map.insert(
                "ref-delayed-cb".into(),
                ("SUCCESSFUL".into(), Some("FIN-DELAYED".into()), None),
            );
            map.insert(
                "ref-dup-cb".into(),
                ("SUCCESSFUL".into(), Some("FIN-DUP".into()), None),
            );
            map.insert(
                "ref-missing-cb".into(),
                ("SUCCESSFUL".into(), Some("FIN-POLL-ONLY".into()), None),
            );
            map.insert(
                "ref-restart".into(),
                ("SUCCESSFUL".into(), Some("FIN-RESTART".into()), None),
            );
        }

        let base_url = spawn_acceptance_mtn_server(mtn_state).await;
        let adapter = MtnMomoClient::with_base_url(base_url);
        let creds = ProviderCredentials::Mtn(MtnMomoSecrets {
            api_user: "u".into(),
            api_key: "k".into(),
            subscription_key: "s".into(),
        });
        let ctx = ProviderExecutionContext {
            cache_key: "accept-mtn",
            market: "RW",
            currency: "EUR",
            sandbox: true,
            target_environment: "sandbox",
            live_field_test_recorded: false,
            credentials: &creds,
        };
        let secret = "accept-wh-secret";
        let t0: i64 = 1_750_000_000;
        let mut queue = DeterministicPaymentQueue::default();

        // 1. Success via signed callback.
        queue.register_intent(mk_intent(1, "ref-success", t0, 600));
        let body_ok = br#"{"referenceId":"ref-success","status":"SUCCESSFUL"}"#.to_vec();
        queue.enqueue_callback(sign_callback(secret, t0, &body_ok), body_ok, t0);
        assert!(queue
            .process_next_callback("worker-1", secret, &adapter, &ctx, t0 + 1, 300)
            .await
            .expect("success cb"));
        assert_eq!(
            queue
                .intents
                .get("ref-success")
                .and_then(|i| i.terminal_state),
            Some(VerifiedState::Confirmed)
        );

        // 2. Decline via signed callback -> Failed terminal, zero confirmed transactions.
        queue.register_intent(mk_intent(2, "ref-decline", t0, 600));
        let body_fail = br#"{"referenceId":"ref-decline","status":"FAILED"}"#.to_vec();
        queue.enqueue_callback(sign_callback(secret, t0, &body_fail), body_fail, t0);
        assert!(queue
            .process_next_callback("worker-1", secret, &adapter, &ctx, t0 + 2, 300)
            .await
            .expect("decline cb"));
        assert_eq!(
            queue
                .intents
                .get("ref-decline")
                .and_then(|i| i.terminal_state),
            Some(VerifiedState::Failed)
        );
        assert!(!queue.verified_transactions.contains_key("ref-decline"));

        // 3. Timeout: remains PENDING past TTL -> local expiry marks Expired, zero confirmed tx.
        queue.register_intent(mk_intent(3, "ref-timeout", t0, 60));
        // Poll before expiry -> stays pending and reschedules with backoff.
        assert!(queue
            .process_next_poll("worker-1", &adapter, &ctx, t0 + 5, 1800)
            .await
            .expect("pending poll"));
        assert_eq!(
            queue
                .intents
                .get("ref-timeout")
                .and_then(|i| i.terminal_state),
            None
        );
        // Poll after TTL expiry -> transitions to Expired.
        assert!(queue
            .process_next_poll("worker-1", &adapter, &ctx, t0 + 120, 1800)
            .await
            .expect("expired poll"));
        assert_eq!(
            queue
                .intents
                .get("ref-timeout")
                .and_then(|i| i.terminal_state),
            Some(VerifiedState::Expired)
        );
        assert!(!queue.verified_transactions.contains_key("ref-timeout"));

        // 4. Delayed callback: polling confirms first, then delayed callback arrives later.
        queue.register_intent(mk_intent(4, "ref-delayed-cb", t0, 600));
        assert!(queue
            .process_next_poll("worker-1", &adapter, &ctx, t0 + 10, 1800)
            .await
            .expect("poll before delayed cb"));
        let body_delayed = br#"{"referenceId":"ref-delayed-cb","status":"SUCCESSFUL"}"#.to_vec();
        queue.enqueue_callback(
            sign_callback(secret, t0 + 50, &body_delayed),
            body_delayed,
            t0 + 50,
        );
        assert!(queue
            .process_next_callback("worker-1", secret, &adapter, &ctx, t0 + 55, 300)
            .await
            .expect("delayed cb ignored idempotently"));
        assert_eq!(
            queue
                .verified_transactions
                .get("ref-delayed-cb")
                .map(|t| t.financial_transaction_id.as_deref()),
            Some(Some("FIN-DELAYED"))
        );

        // 5. Duplicate callback (3 deliveries + 1 tampered signature rejected).
        queue.register_intent(mk_intent(5, "ref-dup-cb", t0, 600));
        let body_dup = br#"{"referenceId":"ref-dup-cb","status":"SUCCESSFUL"}"#.to_vec();
        for _ in 0..3 {
            queue.enqueue_callback(
                sign_callback(secret, t0 + 5, &body_dup),
                body_dup.clone(),
                t0 + 5,
            );
        }
        // Plus one tampered callback that must be quarantined.
        queue.enqueue_callback(
            CallbackHeaders {
                signature: Some(
                    "sha256=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef"
                        .into(),
                ),
                timestamp_secs: Some(t0 + 5),
                nonce: None,
            },
            body_dup.clone(),
            t0 + 5,
        );
        for _ in 0..3 {
            assert!(queue
                .process_next_callback("worker-1", secret, &adapter, &ctx, t0 + 10, 300)
                .await
                .expect("dup cb"));
        }
        assert!(matches!(
            queue
                .process_next_callback("worker-1", secret, &adapter, &ctx, t0 + 10, 300)
                .await,
            Err(MobileMoneyError::CallbackVerificationFailed(_))
        ));
        assert!(queue.duplicate_callbacks_ignored >= 2);

        // 6. Missing callback: zero webhooks ever arrive; polling loop catches up cleanly.
        queue.register_intent(mk_intent(6, "ref-missing-cb", t0, 600));
        assert!(queue
            .process_next_poll("worker-1", &adapter, &ctx, t0 + 15, 1800)
            .await
            .expect("missing cb polling catchup"));
        assert_eq!(
            queue
                .verified_transactions
                .get("ref-missing-cb")
                .and_then(|t| t.financial_transaction_id.as_deref()),
            Some("FIN-POLL-ONLY")
        );

        // 7. Worker restart: worker-1 claims lease and crashes; after lease expires,
        //    worker-2 starts up, reclaims lease, and confirms exactly once.
        queue.register_intent(mk_intent(7, "ref-restart", t0, 600));
        let claimed = queue.claim_poll_and_simulate_crash("worker-1", t0 + 20, 60);
        assert_eq!(claimed.as_deref(), Some("ref-restart"));
        // Before lease expires, worker-2 cannot double-claim it.
        assert!(!queue
            .process_next_poll("worker-2", &adapter, &ctx, t0 + 50, 1800)
            .await
            .expect("lease still active"));
        // After lease expires, worker-2 reclaims and completes cleanly.
        assert!(queue
            .process_next_poll("worker-2", &adapter, &ctx, t0 + 95, 1800)
            .await
            .expect("worker-2 recovery after restart"));
        assert_eq!(
            queue
                .verified_transactions
                .get("ref-restart")
                .map(|t| t.confirmed_by_worker_id.as_str()),
            Some("worker-2")
        );

        // Global exact-once invariant across ALL 5 confirmed references (and 0 for decline/timeout):
        let expected_confirmed = [
            "ref-success",
            "ref-delayed-cb",
            "ref-dup-cb",
            "ref-missing-cb",
            "ref-restart",
        ];
        assert_eq!(queue.verified_transactions.len(), expected_confirmed.len());
        assert_eq!(
            queue.confirmed_write_attempts,
            expected_confirmed.len() as u64,
            "every confirmed provider reference must yield exactly one verified transaction"
        );
        for reference in expected_confirmed {
            assert!(queue.verified_transactions.contains_key(reference));
        }
    }
}
