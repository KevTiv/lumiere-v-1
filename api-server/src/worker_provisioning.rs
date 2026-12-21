//! Per-company provisioning, non-statutory HR boundary enforcement, access-removal
//! denial, downtime recovery, and deterministic single-receipt guarantees for the
//! four company-scoped background workers:
//!
//! - `owner_reports` (`owner-report-worker`)
//! - `expense_integration` (`expense-integration-worker`)
//! - `hr_payroll_handoff` (`hr-integration-worker`, strictly non-statutory internal
//!   payroll journal handoffs only)
//! - `project_integration` (`project-integration-worker`)
//!
//! All four workers default to **disabled** for every company until explicitly
//! provisioned for a participating `(organization_id, company_id)` pair.

use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    fmt, fs,
    future::Future,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::{bail, ensure, Context, Result};
use ring::hmac;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use thiserror::Error;

use crate::service_identity::{
    EXPENSE_WORKER_SERVICE, HR_WORKER_SERVICE, OWNER_REPORT_WORKER_SERVICE, PROJECT_WORKER_SERVICE,
};

/// JSON environment variable for full per-company worker provisioning grants.
pub const PROVISIONING_CONFIG_ENV: &str = "LUMIERE_COMPANY_WORKER_PROVISIONING";

/// Optional persistent state file for receipts, watermarks, and denial audits.
pub const PROVISIONING_STATE_PATH_ENV: &str = "LUMIERE_WORKER_PROVISIONING_STATE_PATH";

/// Maximum missed scheduled slots caught up in one recovery pass.
pub const MAX_CATCHUP_SLOTS: usize = 96;

/// Maximum audit entries retained per `(organization_id, company_id, worker)`.
const MAX_AUDIT_ENTRIES_PER_SCOPE: usize = 200;

/// Maximum valid callback payload size in bytes.
const MAX_CALLBACK_PAYLOAD_BYTES: usize = 32 * 1024;

/// Default schedule interval (15 minutes) when shorthand env provisioning is used.
const DEFAULT_SCHEDULE_INTERVAL_SECS: u64 = 900;

/// Canonical set of provisioned company worker kinds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkerKind {
    /// Scheduled owner report generation (`owner-report-worker`).
    OwnerReports,
    /// Expense OCR/email/card intent processing (`expense-integration-worker`).
    ExpenseIntegration,
    /// Strictly non-statutory internal payroll journal handoffs (`hr-integration-worker`).
    HrPayrollHandoff,
    /// Project integration and export deliveries (`project-integration-worker`).
    ProjectIntegration,
}

impl WorkerKind {
    /// All four provisioned company worker kinds in deterministic display order.
    pub const ALL: [Self; 4] = [
        Self::OwnerReports,
        Self::ExpenseIntegration,
        Self::HrPayrollHandoff,
        Self::ProjectIntegration,
    ];

    /// Canonical snake_case identifier.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::OwnerReports => "owner_reports",
            Self::ExpenseIntegration => "expense_integration",
            Self::HrPayrollHandoff => "hr_payroll_handoff",
            Self::ProjectIntegration => "project_integration",
        }
    }

    /// Parse a worker kind from its canonical key or binary/service alias.
    pub fn parse(raw: &str) -> std::result::Result<Self, ProvisioningError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "owner_reports" | "owner_report_worker" | "owner-report-worker" => {
                Ok(Self::OwnerReports)
            }
            "expense_integration" | "expense_integration_worker" | "expense-integration-worker" => {
                Ok(Self::ExpenseIntegration)
            }
            "hr_payroll_handoff" | "hr_integration_worker" | "hr-integration-worker" => {
                Ok(Self::HrPayrollHandoff)
            }
            "project_integration" | "project_integration_worker" | "project-integration-worker" => {
                Ok(Self::ProjectIntegration)
            }
            other => Err(ProvisioningError::InvalidConfiguration(format!(
                "unsupported worker kind '{other}'"
            ))),
        }
    }

    /// SpacetimeDB registered service identity name for this worker.
    #[must_use]
    pub const fn service_name(self) -> &'static str {
        match self {
            Self::OwnerReports => OWNER_REPORT_WORKER_SERVICE,
            Self::ExpenseIntegration => EXPENSE_WORKER_SERVICE,
            Self::HrPayrollHandoff => HR_WORKER_SERVICE,
            Self::ProjectIntegration => PROJECT_WORKER_SERVICE,
        }
    }

    /// Standalone binary name for this worker.
    #[must_use]
    pub const fn binary_name(self) -> &'static str {
        match self {
            Self::OwnerReports => "owner-report-worker",
            Self::ExpenseIntegration => "expense-integration-worker",
            Self::HrPayrollHandoff => "hr-integration-worker",
            Self::ProjectIntegration => "project-integration-worker",
        }
    }

    /// Environment variable prefix for shorthand company provisioning (`LUMIERE_{PREFIX}_WORKER_COMPANIES`).
    #[must_use]
    pub const fn env_prefix(self) -> &'static str {
        match self {
            Self::OwnerReports => "OWNER_REPORT",
            Self::ExpenseIntegration => "EXPENSE",
            Self::HrPayrollHandoff => "HR",
            Self::ProjectIntegration => "PROJECT",
        }
    }

    /// Human-readable label shown in operator setup panels.
    #[must_use]
    pub const fn display_name(self) -> &'static str {
        match self {
            Self::OwnerReports => "Owner reports worker",
            Self::ExpenseIntegration => "Expense integration worker",
            Self::HrPayrollHandoff => "HR payroll journal handoff worker",
            Self::ProjectIntegration => "Project integration worker",
        }
    }

    /// Default domain permission required for the configured operator/service role.
    #[must_use]
    pub const fn default_required_permission(self) -> &'static str {
        match self {
            Self::OwnerReports => "report:generate",
            Self::ExpenseIntegration => "hr_expense:create",
            Self::HrPayrollHandoff => "hr_payroll:journal_handoff",
            Self::ProjectIntegration => "project_integration:deliver",
        }
    }

    /// Explicit scope boundary description surfaced in UI setup panels.
    #[must_use]
    pub const fn scope_note(self) -> &'static str {
        match self {
            Self::OwnerReports => {
                "Generates scheduled company owner reports with immutable artifact receipts."
            }
            Self::ExpenseIntegration => {
                "Flushes verified company expense capture intents (OCR, inbox, card feed) idempotently."
            }
            Self::HrPayrollHandoff => {
                "Strictly non-statutory internal payroll journal handoffs only. Statutory payroll filings, tax rules, and RRA/VSDC submissions are rejected."
            }
            Self::ProjectIntegration => {
                "Dispatches provisioned company project deliveries with single-receipt recovery."
            }
        }
    }

    /// Whether this worker enforces the strict non-statutory payroll handoff boundary.
    #[must_use]
    pub const fn is_non_statutory_only(self) -> bool {
        matches!(self, Self::HrPayrollHandoff)
    }

    /// Worker-specific prerequisite metadata for operator setup checklists.
    #[must_use]
    const fn domain_prerequisite(self) -> (&'static str, &'static str) {
        match self {
            Self::OwnerReports => (
                "artifact_store",
                "Configure owner report artifact store and active company schedule",
            ),
            Self::ExpenseIntegration => (
                "expense_intent_queue",
                "Configure company expense capture source and receipt storage",
            ),
            Self::HrPayrollHandoff => (
                "non_statutory_handoff_policy",
                "Enforce non-statutory internal payroll journal handoff scope (statutory filings blocked)",
            ),
            Self::ProjectIntegration => (
                "project_delivery_binding",
                "Bind company project delivery destination and callback verification",
            ),
        }
    }
}

/// Canonical `(organization_id, company_id, worker)` provisioning scope key.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct CompanyWorkerKey {
    pub organization_id: u64,
    pub company_id: u64,
    pub worker: WorkerKind,
}

impl CompanyWorkerKey {
    /// Construct a validated scope key with non-zero organization and company IDs.
    pub fn new(
        organization_id: u64,
        company_id: u64,
        worker: WorkerKind,
    ) -> std::result::Result<Self, ProvisioningError> {
        if organization_id == 0 || company_id == 0 {
            return Err(ProvisioningError::InvalidScope {
                organization_id,
                company_id,
            });
        }
        Ok(Self {
            organization_id,
            company_id,
            worker,
        })
    }
}

/// Trigger source for an attempted worker execution.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionTrigger {
    Scheduled,
    DowntimeRecovery,
    ProviderCallback,
}

/// Fail-closed denial reasons recorded whenever execution or callback is blocked.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DenialReason {
    NotProvisioned,
    ProvisioningRevoked,
    ServiceIdentityRevoked,
    ActorPermissionRevoked,
    StatutoryOperationForbidden,
    InvalidProviderCallback,
    CompanyScopeMismatch,
}

impl DenialReason {
    /// Stable snake_case identifier for status payloads and logs.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NotProvisioned => "not_provisioned",
            Self::ProvisioningRevoked => "provisioning_revoked",
            Self::ServiceIdentityRevoked => "service_identity_revoked",
            Self::ActorPermissionRevoked => "actor_permission_revoked",
            Self::StatutoryOperationForbidden => "statutory_operation_forbidden",
            Self::InvalidProviderCallback => "invalid_provider_callback",
            Self::CompanyScopeMismatch => "company_scope_mismatch",
        }
    }
}

/// Structured error type for company worker provisioning and execution guards.
#[derive(Debug, Error)]
pub enum ProvisioningError {
    #[error(
        "invalid company worker scope (organization_id={organization_id}, company_id={company_id})"
    )]
    InvalidScope {
        organization_id: u64,
        company_id: u64,
    },
    #[error("invalid worker provisioning configuration: {0}")]
    InvalidConfiguration(String),
    #[error("worker execution denied ({reason:?}): {detail}")]
    Denied {
        reason: DenialReason,
        detail: String,
    },
    #[error("worker job '{job_key}' is already in flight")]
    AlreadyInFlight { job_key: String },
    #[error("worker execution failed: {0}")]
    ExecutionFailed(String),
    #[error("worker provisioning state store error: {0}")]
    StateStore(String),
}

impl ProvisioningError {
    /// Extract the denial reason when this error represents a fail-closed denial.
    #[must_use]
    pub const fn denial_reason(&self) -> Option<DenialReason> {
        match self {
            Self::Denied { reason, .. } => Some(*reason),
            _ => None,
        }
    }
}

/// Explicit per-company, per-worker provisioning policy grant.
#[derive(Clone, Serialize, Deserialize)]
pub struct CompanyWorkerGrant {
    pub organization_id: u64,
    pub company_id: u64,
    pub worker: WorkerKind,
    pub enabled: bool,
    pub service_identity_active: bool,
    pub actor_role_permitted: bool,
    pub required_permission: String,
    pub schedule_interval_secs: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub callback_signing_secret: Option<String>,
    #[serde(default)]
    pub allowed_handoff_kinds: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provisioned_by: Option<String>,
    pub provisioned_at_micros: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revoked_at_micros: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revocation_reason: Option<String>,
}

impl fmt::Debug for CompanyWorkerGrant {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("CompanyWorkerGrant")
            .field("organization_id", &self.organization_id)
            .field("company_id", &self.company_id)
            .field("worker", &self.worker)
            .field("enabled", &self.enabled)
            .field("service_identity_active", &self.service_identity_active)
            .field("actor_role_permitted", &self.actor_role_permitted)
            .field("required_permission", &self.required_permission)
            .field("schedule_interval_secs", &self.schedule_interval_secs)
            .field(
                "callback_signing_secret",
                &self.callback_signing_secret.as_ref().map(|_| "<redacted>"),
            )
            .field("allowed_handoff_kinds", &self.allowed_handoff_kinds)
            .field("provisioned_by", &self.provisioned_by)
            .field("provisioned_at_micros", &self.provisioned_at_micros)
            .field("revoked_at_micros", &self.revoked_at_micros)
            .field("revocation_reason", &self.revocation_reason)
            .finish()
    }
}

impl CompanyWorkerGrant {
    /// Construct an enabled grant for one participating company and worker.
    pub fn enabled_for(
        organization_id: u64,
        company_id: u64,
        worker: WorkerKind,
        schedule_interval_secs: u64,
        provisioned_at_micros: u64,
    ) -> std::result::Result<Self, ProvisioningError> {
        let _ = CompanyWorkerKey::new(organization_id, company_id, worker)?;
        if schedule_interval_secs == 0 {
            return Err(ProvisioningError::InvalidConfiguration(
                "schedule_interval_secs must be positive".into(),
            ));
        }
        let mut allowed_handoff_kinds = BTreeSet::new();
        if worker == WorkerKind::HrPayrollHandoff {
            allowed_handoff_kinds.insert("partner_payroll".into());
            allowed_handoff_kinds.insert("payroll_journal_handoff".into());
            allowed_handoff_kinds.insert("internal_payroll_journal".into());
        }
        Ok(Self {
            organization_id,
            company_id,
            worker,
            enabled: true,
            service_identity_active: true,
            actor_role_permitted: true,
            required_permission: worker.default_required_permission().into(),
            schedule_interval_secs,
            callback_signing_secret: None,
            allowed_handoff_kinds,
            provisioned_by: None,
            provisioned_at_micros,
            revoked_at_micros: None,
            revocation_reason: None,
        })
    }

    /// Attach a provider callback HMAC signing secret.
    #[must_use]
    pub fn with_callback_secret(mut self, secret: impl Into<String>) -> Self {
        self.callback_signing_secret = Some(secret.into());
        self
    }

    /// Attach an operator identifier that provisioned this grant.
    #[must_use]
    pub fn with_provisioned_by(mut self, actor: impl Into<String>) -> Self {
        self.provisioned_by = Some(actor.into());
        self
    }

    /// Validate grant invariants including the strict HR non-statutory boundary.
    pub fn validate(&self) -> std::result::Result<(), ProvisioningError> {
        let _ = CompanyWorkerKey::new(self.organization_id, self.company_id, self.worker)?;
        if self.schedule_interval_secs == 0 {
            return Err(ProvisioningError::InvalidConfiguration(
                "schedule_interval_secs must be positive".into(),
            ));
        }
        if self.required_permission.trim().is_empty() {
            return Err(ProvisioningError::InvalidConfiguration(
                "required_permission must not be empty".into(),
            ));
        }
        if self.worker == WorkerKind::HrPayrollHandoff {
            for kind in &self.allowed_handoff_kinds {
                if is_statutory_hr_kind(kind) || !is_allowed_non_statutory_hr_kind(kind) {
                    return Err(ProvisioningError::Denied {
                        reason: DenialReason::StatutoryOperationForbidden,
                        detail: format!(
                            "HR worker cannot be provisioned for statutory or unsupported handoff kind '{kind}'"
                        ),
                    });
                }
            }
        }
        Ok(())
    }

    fn key(&self) -> CompanyWorkerKey {
        CompanyWorkerKey {
            organization_id: self.organization_id,
            company_id: self.company_id,
            worker: self.worker,
        }
    }
}

/// Deterministic receipt proving one job completed once for a company worker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionReceipt {
    pub receipt_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub worker: WorkerKind,
    pub job_key: String,
    pub trigger: ExecutionTrigger,
    pub reference: String,
    pub payload_sha256: String,
    pub recorded_at_micros: u64,
    pub recovered_from_downtime: bool,
}

/// Result of attempting an idempotent execution under a company worker guard.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExecutionOutcome {
    /// Side effect ran once and produced this deterministic receipt.
    Executed(ExecutionReceipt),
    /// Job already had a deterministic receipt; zero side effects were repeated.
    ReplayedIdempotent(ExecutionReceipt),
}

impl ExecutionOutcome {
    /// Return the underlying deterministic receipt.
    #[must_use]
    pub fn receipt(&self) -> &ExecutionReceipt {
        match self {
            Self::Executed(receipt) | Self::ReplayedIdempotent(receipt) => receipt,
        }
    }

    /// True only when the side effect actually executed in this call.
    #[must_use]
    pub const fn did_execute(&self) -> bool {
        matches!(self, Self::Executed(_))
    }
}

/// Discrete missed scheduled interval planned during downtime catch-up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledSlot {
    pub slot_start_micros: u64,
    pub slot_end_micros: u64,
    pub job_key: String,
}

/// Summary of one downtime catch-up pass for a company worker.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatchupSummary {
    pub executed_receipts: Vec<ExecutionReceipt>,
    pub replayed_receipts: Vec<ExecutionReceipt>,
    pub remaining_missed_slots: usize,
}

/// Outcome captured in the worker provisioning audit trail.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AuditOutcome {
    Executed { receipt_id: String },
    ReplayedIdempotent { receipt_id: String },
    Denied { reason: DenialReason },
}

/// Immutable audit entry recording every execution, replay, or fail-closed denial.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerAuditEntry {
    pub audit_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub worker: WorkerKind,
    pub trigger: ExecutionTrigger,
    pub job_key: String,
    pub outcome: AuditOutcome,
    pub recorded_at_micros: u64,
    pub detail: String,
}

/// Actionable setup prerequisite surfaced in the operator UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupPrerequisite {
    pub key: String,
    pub label: String,
    pub satisfied: bool,
    pub required: bool,
}

/// Last denial projection returned to the operator UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastDenialSummary {
    pub reason: String,
    pub detail: String,
    pub trigger: ExecutionTrigger,
    pub recorded_at_micros: u64,
}

/// Downtime recovery status returned to the operator UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryStatusSummary {
    pub last_completed_slot_end_micros: Option<u64>,
    pub pending_catchup_slots: usize,
    pub recovered_receipt_count: usize,
}

/// Operator-facing per-company worker provisioning status (no credentials/secrets).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanyWorkerStatus {
    pub worker: WorkerKind,
    pub label: String,
    pub service_name: String,
    pub binary_name: String,
    pub organization_id: u64,
    pub company_id: u64,
    /// `"enabled" | "disabled" | "revoked" | "denied"`
    pub status: String,
    pub enabled: bool,
    pub service_identity_active: bool,
    pub actor_role_permitted: bool,
    pub required_permission: String,
    pub scope_note: String,
    pub non_statutory_only: bool,
    pub schedule_interval_secs: Option<u64>,
    pub last_receipt: Option<ExecutionReceipt>,
    pub last_denial: Option<LastDenialSummary>,
    pub recovery: RecoveryStatusSummary,
    pub prerequisites: Vec<SetupPrerequisite>,
}

/// Validated non-statutory internal payroll journal handoff payload.
#[derive(Debug, Clone, PartialEq)]
pub struct VerifiedHrPayrollHandoff {
    pub normalized_kind: String,
    pub journal_batch_ref: String,
    pub company_id: u64,
    pub payload_sha256: String,
}

/// Inbound provider callback validated before any state transition or write.
#[derive(Debug, Clone)]
pub struct ProviderCallbackRequest {
    pub organization_id: u64,
    pub company_id: u64,
    pub worker: WorkerKind,
    pub callback_id: String,
    pub job_key: String,
    pub provider_reference: String,
    pub intent_kind: Option<String>,
    pub payload_json: String,
    pub signature_hex: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct PersistedScopeState {
    #[serde(default)]
    grant: Option<CompanyWorkerGrant>,
    #[serde(default)]
    last_completed_slot_end_micros: Option<u64>,
    #[serde(default)]
    receipts: BTreeMap<String, ExecutionReceipt>,
    #[serde(default)]
    audits: Vec<WorkerAuditEntry>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PersistedRegistryFile {
    version: u32,
    entries: Vec<PersistedRegistryEntry>,
}

#[derive(Debug, Serialize, Deserialize)]
struct PersistedRegistryEntry {
    key: CompanyWorkerKey,
    state: PersistedScopeState,
}

#[derive(Debug, Default)]
struct RegistryState {
    scopes: BTreeMap<CompanyWorkerKey, PersistedScopeState>,
    in_flight: HashSet<(CompanyWorkerKey, String)>,
    audit_sequence: u64,
}

/// Thread-safe runtime managing per-company worker provisioning, denial audits,
/// downtime catch-up watermarks, and deterministic execution receipts.
///
/// The internal `Mutex` is strictly synchronous and is **never** held across `.await`.
pub struct WorkerProvisioningRuntime {
    state: Mutex<RegistryState>,
    state_path: Option<PathBuf>,
}

impl fmt::Debug for WorkerProvisioningRuntime {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("WorkerProvisioningRuntime")
            .field("state_path", &self.state_path)
            .finish()
    }
}

impl WorkerProvisioningRuntime {
    /// Construct a default-disabled in-memory registry (zero companies provisioned).
    #[must_use]
    pub fn disabled() -> Self {
        Self {
            state: Mutex::new(RegistryState::default()),
            state_path: None,
        }
    }

    /// Construct a registry backed by a persistent JSON file for restart recovery.
    pub fn with_state_path(path: impl Into<PathBuf>) -> Result<Self> {
        let path = path.into();
        let mut state = RegistryState::default();
        if path.exists() {
            let bytes = fs::read(&path)
                .with_context(|| format!("read worker provisioning state {}", path.display()))?;
            let persisted: PersistedRegistryFile = serde_json::from_slice(&bytes)
                .with_context(|| format!("parse worker provisioning state {}", path.display()))?;
            ensure!(
                persisted.version == 1,
                "unsupported worker provisioning state version {}",
                persisted.version
            );
            for entry in persisted.entries {
                if let Some(grant) = &entry.state.grant {
                    grant.validate().map_err(|error| {
                        anyhow::anyhow!("invalid persisted worker grant: {error}")
                    })?;
                }
                state.audit_sequence = state
                    .audit_sequence
                    .saturating_add(entry.state.audits.len() as u64);
                state.scopes.insert(entry.key, entry.state);
            }
        }
        Ok(Self {
            state: Mutex::new(state),
            state_path: Some(path),
        })
    }

    /// Load per-company worker provisioning grants and optional state store from env.
    ///
    /// When unset, all workers default to **disabled** for all companies.
    pub fn from_env() -> Result<Self> {
        let state_path = std::env::var(PROVISIONING_STATE_PATH_ENV)
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());
        let runtime = match state_path {
            Some(path) => Self::with_state_path(path)?,
            None => Self::disabled(),
        };

        if let Some(raw_json) = std::env::var(PROVISIONING_CONFIG_ENV)
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
        {
            let grants = parse_provisioning_grants_json(&raw_json)?;
            for grant in grants {
                runtime
                    .provision_company(grant)
                    .map_err(|error| anyhow::anyhow!("{error}"))?;
            }
        }

        for worker in WorkerKind::ALL {
            let env_name = format!("LUMIERE_{}_WORKER_COMPANIES", worker.env_prefix());
            if let Some(raw_pairs) = std::env::var(&env_name)
                .ok()
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
            {
                let pairs = parse_org_company_pairs(&raw_pairs)
                    .with_context(|| format!("parse {env_name}"))?;
                let now = now_micros();
                for (org_id, company_id) in pairs {
                    let grant = CompanyWorkerGrant::enabled_for(
                        org_id,
                        company_id,
                        worker,
                        DEFAULT_SCHEDULE_INTERVAL_SECS,
                        now,
                    )
                    .map_err(|error| anyhow::anyhow!("{error}"))?;
                    runtime
                        .provision_company(grant)
                        .map_err(|error| anyhow::anyhow!("{error}"))?;
                }
            }
        }

        Ok(runtime)
    }

    /// Explicitly provision (or update) one company for one worker kind.
    pub fn provision_company(
        &self,
        grant: CompanyWorkerGrant,
    ) -> std::result::Result<(), ProvisioningError> {
        grant.validate()?;
        let key = grant.key();
        let mut guard = self.lock_state()?;
        let scope = guard.scopes.entry(key).or_default();
        scope.grant = Some(grant);
        self.persist_locked(&guard)
    }

    /// Revoke company enablement for one worker kind. Subsequent executions and
    /// callbacks immediately fail closed with `DenialReason::ProvisioningRevoked`.
    pub fn revoke_company(
        &self,
        organization_id: u64,
        company_id: u64,
        worker: WorkerKind,
        reason: impl Into<String>,
        revoked_at_micros: u64,
    ) -> std::result::Result<(), ProvisioningError> {
        let key = CompanyWorkerKey::new(organization_id, company_id, worker)?;
        let reason_text = reason.into();
        let mut guard = self.lock_state()?;
        let scope = guard.scopes.entry(key).or_default();
        if let Some(grant) = scope.grant.as_mut() {
            grant.enabled = false;
            grant.revoked_at_micros = Some(revoked_at_micros);
            grant.revocation_reason = Some(reason_text);
        } else {
            return Err(ProvisioningError::Denied {
                reason: DenialReason::NotProvisioned,
                detail: format!(
                    "worker '{}' is not provisioned for company {company_id}",
                    worker.as_str()
                ),
            });
        }
        self.persist_locked(&guard)
    }

    /// Update whether the configured operator/service role still holds required permission.
    pub fn set_actor_permission(
        &self,
        organization_id: u64,
        company_id: u64,
        worker: WorkerKind,
        permitted: bool,
    ) -> std::result::Result<(), ProvisioningError> {
        let key = CompanyWorkerKey::new(organization_id, company_id, worker)?;
        let mut guard = self.lock_state()?;
        let scope = guard
            .scopes
            .get_mut(&key)
            .and_then(|entry| entry.grant.as_mut())
            .ok_or_else(|| ProvisioningError::Denied {
                reason: DenialReason::NotProvisioned,
                detail: format!(
                    "worker '{}' is not provisioned for company {company_id}",
                    worker.as_str()
                ),
            })?;
        scope.actor_role_permitted = permitted;
        self.persist_locked(&guard)
    }

    /// Update whether the organization's registered service identity binding is active.
    pub fn set_service_identity_active(
        &self,
        organization_id: u64,
        company_id: u64,
        worker: WorkerKind,
        active: bool,
    ) -> std::result::Result<(), ProvisioningError> {
        let key = CompanyWorkerKey::new(organization_id, company_id, worker)?;
        let mut guard = self.lock_state()?;
        let scope = guard
            .scopes
            .get_mut(&key)
            .and_then(|entry| entry.grant.as_mut())
            .ok_or_else(|| ProvisioningError::Denied {
                reason: DenialReason::NotProvisioned,
                detail: format!(
                    "worker '{}' is not provisioned for company {company_id}",
                    worker.as_str()
                ),
            })?;
        scope.service_identity_active = active;
        self.persist_locked(&guard)
    }

    /// Return all currently enabled company IDs for an organization and worker kind.
    #[must_use]
    pub fn enabled_companies_for_org(&self, organization_id: u64, worker: WorkerKind) -> Vec<u64> {
        let Ok(guard) = self.lock_state() else {
            return Vec::new();
        };
        guard
            .scopes
            .iter()
            .filter_map(|(key, entry)| {
                if key.organization_id != organization_id || key.worker != worker {
                    return None;
                }
                let grant = entry.grant.as_ref()?;
                (grant.enabled && grant.service_identity_active && grant.actor_role_permitted)
                    .then_some(key.company_id)
            })
            .collect()
    }

    /// Verify live authorization for `(organization_id, company_id, worker)`.
    /// Any failure records an explicit denial audit entry and fails closed.
    pub fn authorize_execution(
        &self,
        organization_id: u64,
        company_id: u64,
        worker: WorkerKind,
        trigger: ExecutionTrigger,
        job_key: &str,
        now_micros: u64,
    ) -> std::result::Result<CompanyWorkerGrant, ProvisioningError> {
        let key = CompanyWorkerKey::new(organization_id, company_id, worker)?;
        let mut guard = self.lock_state()?;
        match evaluate_grant_authorization(
            guard.scopes.get(&key).and_then(|s| s.grant.as_ref()),
            key,
        ) {
            Ok(grant) => Ok(grant),
            Err((reason, detail)) => {
                record_audit_locked(
                    &mut guard,
                    key,
                    trigger,
                    job_key,
                    AuditOutcome::Denied { reason },
                    now_micros,
                    detail.clone(),
                );
                let _ = self.persist_locked(&guard);
                Err(ProvisioningError::Denied { reason, detail })
            }
        }
    }

    /// Record an explicit fail-closed denial audit entry (e.g. statutory rejection
    /// or cross-company scope mismatch detected by a worker).
    pub fn record_denial(
        &self,
        organization_id: u64,
        company_id: u64,
        worker: WorkerKind,
        trigger: ExecutionTrigger,
        job_key: &str,
        reason: DenialReason,
        detail: impl Into<String>,
        now_micros: u64,
    ) -> std::result::Result<(), ProvisioningError> {
        let key = CompanyWorkerKey::new(organization_id, company_id, worker)?;
        let mut guard = self.lock_state()?;
        record_audit_locked(
            &mut guard,
            key,
            trigger,
            job_key,
            AuditOutcome::Denied { reason },
            now_micros,
            detail.into(),
        );
        self.persist_locked(&guard)
    }

    /// Execute one company-scoped job idempotently under full provisioning guards.
    ///
    /// - Fails closed with an explicit denial audit if the company is not
    ///   provisioned, enablement was revoked, service identity is inactive, or
    ///   actor role permission was revoked.
    /// - Returns `ExecutionOutcome::ReplayedIdempotent` with the original
    ///   deterministic receipt if `job_key` already completed, running zero
    ///   side effects.
    /// - Never holds the internal lock across `.await`.
    pub async fn execute_once<F, Fut>(
        &self,
        organization_id: u64,
        company_id: u64,
        worker: WorkerKind,
        trigger: ExecutionTrigger,
        job_key: &str,
        payload_sha256: &str,
        now_micros: u64,
        action: F,
    ) -> std::result::Result<ExecutionOutcome, ProvisioningError>
    where
        F: FnOnce(CompanyWorkerGrant) -> Fut,
        Fut: Future<Output = std::result::Result<String, String>>,
    {
        let key = CompanyWorkerKey::new(organization_id, company_id, worker)?;
        if job_key.trim().is_empty() {
            return Err(ProvisioningError::InvalidConfiguration(
                "job_key must not be empty".into(),
            ));
        }
        let job_key_owned = job_key.to_owned();

        // Phase 1: Authorize, check existing receipt, and claim in-flight lease synchronously.
        let grant = {
            let mut guard = self.lock_state()?;
            let grant = match evaluate_grant_authorization(
                guard.scopes.get(&key).and_then(|s| s.grant.as_ref()),
                key,
            ) {
                Ok(grant) => grant,
                Err((reason, detail)) => {
                    record_audit_locked(
                        &mut guard,
                        key,
                        trigger,
                        &job_key_owned,
                        AuditOutcome::Denied { reason },
                        now_micros,
                        detail.clone(),
                    );
                    let _ = self.persist_locked(&guard);
                    return Err(ProvisioningError::Denied { reason, detail });
                }
            };

            if let Some(existing) = guard
                .scopes
                .get(&key)
                .and_then(|scope| scope.receipts.get(&job_key_owned))
                .cloned()
            {
                record_audit_locked(
                    &mut guard,
                    key,
                    trigger,
                    &job_key_owned,
                    AuditOutcome::ReplayedIdempotent {
                        receipt_id: existing.receipt_id.clone(),
                    },
                    now_micros,
                    format!(
                        "idempotent replay returned existing receipt {}",
                        existing.receipt_id
                    ),
                );
                let _ = self.persist_locked(&guard);
                return Ok(ExecutionOutcome::ReplayedIdempotent(existing));
            }

            if !guard.in_flight.insert((key, job_key_owned.clone())) {
                return Err(ProvisioningError::AlreadyInFlight {
                    job_key: job_key_owned,
                });
            }
            grant
        };

        // Phase 2: Execute async side effect with zero locks held.
        let result = action(grant).await;

        // Phase 3: Release in-flight lease and commit deterministic receipt on success.
        let mut guard = self.lock_state()?;
        guard.in_flight.remove(&(key, job_key_owned.clone()));
        match result {
            Ok(reference) => {
                let reference = reference.trim().to_owned();
                if reference.is_empty() {
                    return Err(ProvisioningError::ExecutionFailed(
                        "worker execution returned an empty reference".into(),
                    ));
                }
                let receipt = ExecutionReceipt {
                    receipt_id: deterministic_receipt_id(
                        organization_id,
                        company_id,
                        worker,
                        &job_key_owned,
                    ),
                    organization_id,
                    company_id,
                    worker,
                    job_key: job_key_owned.clone(),
                    trigger,
                    reference,
                    payload_sha256: payload_sha256.to_owned(),
                    recorded_at_micros: now_micros,
                    recovered_from_downtime: trigger == ExecutionTrigger::DowntimeRecovery,
                };
                let scope = guard.scopes.entry(key).or_default();
                scope
                    .receipts
                    .insert(job_key_owned.clone(), receipt.clone());
                record_audit_locked(
                    &mut guard,
                    key,
                    trigger,
                    &job_key_owned,
                    AuditOutcome::Executed {
                        receipt_id: receipt.receipt_id.clone(),
                    },
                    now_micros,
                    format!(
                        "completed with deterministic receipt {}",
                        receipt.receipt_id
                    ),
                );
                self.persist_locked(&guard)?;
                Ok(ExecutionOutcome::Executed(receipt))
            }
            Err(error) => {
                let _ = self.persist_locked(&guard);
                Err(ProvisioningError::ExecutionFailed(error))
            }
        }
    }

    /// Seed or inspect the last completed scheduled watermark for a company worker.
    pub fn set_schedule_watermark(
        &self,
        organization_id: u64,
        company_id: u64,
        worker: WorkerKind,
        completed_slot_end_micros: u64,
    ) -> std::result::Result<(), ProvisioningError> {
        let key = CompanyWorkerKey::new(organization_id, company_id, worker)?;
        let mut guard = self.lock_state()?;
        let scope = guard.scopes.entry(key).or_default();
        scope.last_completed_slot_end_micros = Some(completed_slot_end_micros);
        self.persist_locked(&guard)
    }

    /// Plan discrete missed scheduled slots since the last completed watermark.
    pub fn plan_downtime_catchup(
        &self,
        organization_id: u64,
        company_id: u64,
        worker: WorkerKind,
        now_micros: u64,
    ) -> std::result::Result<(Vec<ScheduledSlot>, usize), ProvisioningError> {
        let key = CompanyWorkerKey::new(organization_id, company_id, worker)?;
        let mut guard = self.lock_state()?;
        let grant = match evaluate_grant_authorization(
            guard.scopes.get(&key).and_then(|s| s.grant.as_ref()),
            key,
        ) {
            Ok(grant) => grant,
            Err((reason, detail)) => {
                record_audit_locked(
                    &mut guard,
                    key,
                    ExecutionTrigger::DowntimeRecovery,
                    "schedule:catchup",
                    AuditOutcome::Denied { reason },
                    now_micros,
                    detail.clone(),
                );
                let _ = self.persist_locked(&guard);
                return Err(ProvisioningError::Denied { reason, detail });
            }
        };
        let scope = guard.scopes.get(&key);
        Ok(compute_missed_slots(&grant, scope, now_micros))
    }

    /// Execute all missed scheduled slots after worker downtime or restart.
    ///
    /// Every missed slot receives one deterministic `job_key` and one
    /// deterministic `receipt_id`. Re-running recovery over the same window
    /// produces zero duplicate executions or duplicate receipts.
    pub async fn catchup_missed_slots<F, Fut>(
        &self,
        organization_id: u64,
        company_id: u64,
        worker: WorkerKind,
        now_micros: u64,
        mut run_slot: F,
    ) -> std::result::Result<CatchupSummary, ProvisioningError>
    where
        F: FnMut(ScheduledSlot, CompanyWorkerGrant) -> Fut,
        Fut: Future<Output = std::result::Result<String, String>>,
    {
        let (slots, remaining_missed_slots) =
            self.plan_downtime_catchup(organization_id, company_id, worker, now_micros)?;
        let mut executed_receipts = Vec::new();
        let mut replayed_receipts = Vec::new();
        let key = CompanyWorkerKey::new(organization_id, company_id, worker)?;

        for slot in slots {
            let payload_hash = sha256_hex(slot.job_key.as_bytes());
            let slot_clone = slot.clone();
            let outcome = self
                .execute_once(
                    organization_id,
                    company_id,
                    worker,
                    ExecutionTrigger::DowntimeRecovery,
                    &slot.job_key,
                    &payload_hash,
                    now_micros,
                    |grant| run_slot(slot_clone, grant),
                )
                .await?;
            match outcome {
                ExecutionOutcome::Executed(receipt) => executed_receipts.push(receipt),
                ExecutionOutcome::ReplayedIdempotent(receipt) => replayed_receipts.push(receipt),
            }
            let mut guard = self.lock_state()?;
            let scope = guard.scopes.entry(key).or_default();
            let next_watermark = scope
                .last_completed_slot_end_micros
                .map_or(slot.slot_end_micros, |prev| prev.max(slot.slot_end_micros));
            scope.last_completed_slot_end_micros = Some(next_watermark);
            self.persist_locked(&guard)?;
        }

        Ok(CatchupSummary {
            executed_receipts,
            replayed_receipts,
            remaining_missed_slots,
        })
    }

    /// Validate and process an inbound provider callback under company provisioning,
    /// HMAC verification, non-statutory HR enforcement, and single-receipt guarantees.
    pub async fn handle_provider_callback<F, Fut>(
        &self,
        request: &ProviderCallbackRequest,
        now_micros: u64,
        on_verified: F,
    ) -> std::result::Result<ExecutionOutcome, ProvisioningError>
    where
        F: FnOnce(CompanyWorkerGrant, ProviderCallbackRequest) -> Fut,
        Fut: Future<Output = std::result::Result<String, String>>,
    {
        let key =
            CompanyWorkerKey::new(request.organization_id, request.company_id, request.worker)?;
        // Check authorization first so revoked access fails closed before payload parsing.
        let grant = self.authorize_execution(
            request.organization_id,
            request.company_id,
            request.worker,
            ExecutionTrigger::ProviderCallback,
            &request.job_key,
            now_micros,
        )?;

        if let Err((reason, detail)) = validate_provider_callback_against_grant(&grant, request) {
            self.record_denial(
                key.organization_id,
                key.company_id,
                key.worker,
                ExecutionTrigger::ProviderCallback,
                &request.job_key,
                reason,
                detail.clone(),
                now_micros,
            )?;
            return Err(ProvisioningError::Denied { reason, detail });
        }

        let payload_sha256 = sha256_hex(request.payload_json.as_bytes());
        let owned_request = request.clone();
        self.execute_once(
            request.organization_id,
            request.company_id,
            request.worker,
            ExecutionTrigger::ProviderCallback,
            &request.job_key,
            &payload_sha256,
            now_micros,
            |verified_grant| on_verified(verified_grant, owned_request),
        )
        .await
    }

    /// Produce the full 4-worker status snapshot for one `(organization_id, company_id)`.
    ///
    /// Disabled workers always render with an explicit `"disabled"` status and
    /// actionable prerequisites rather than failing or disappearing.
    #[must_use]
    pub fn company_status_snapshot(
        &self,
        organization_id: u64,
        company_id: u64,
        live_active_services: &BTreeSet<String>,
        now_micros: u64,
    ) -> Vec<CompanyWorkerStatus> {
        let guard = match self.lock_state() {
            Ok(guard) => guard,
            Err(_) => {
                return WorkerKind::ALL
                    .into_iter()
                    .map(|worker| {
                        build_worker_status(
                            organization_id,
                            company_id,
                            worker,
                            None,
                            live_active_services.contains(worker.service_name()),
                            now_micros,
                        )
                    })
                    .collect();
            }
        };

        WorkerKind::ALL
            .into_iter()
            .map(|worker| {
                let key = CompanyWorkerKey {
                    organization_id,
                    company_id,
                    worker,
                };
                let scope = guard.scopes.get(&key);
                let live_service_active = live_active_services.contains(worker.service_name());
                build_worker_status(
                    organization_id,
                    company_id,
                    worker,
                    scope,
                    live_service_active,
                    now_micros,
                )
            })
            .collect()
    }

    /// Inspect recorded receipts for one `(organization_id, company_id, worker)`.
    #[must_use]
    pub fn receipts(
        &self,
        organization_id: u64,
        company_id: u64,
        worker: WorkerKind,
    ) -> Vec<ExecutionReceipt> {
        let Ok(key) = CompanyWorkerKey::new(organization_id, company_id, worker) else {
            return Vec::new();
        };
        let Ok(guard) = self.lock_state() else {
            return Vec::new();
        };
        guard
            .scopes
            .get(&key)
            .map(|scope| scope.receipts.values().cloned().collect())
            .unwrap_or_default()
    }

    /// Inspect recorded audit entries for one `(organization_id, company_id, worker)`.
    #[must_use]
    pub fn audit_entries(
        &self,
        organization_id: u64,
        company_id: u64,
        worker: WorkerKind,
    ) -> Vec<WorkerAuditEntry> {
        let Ok(key) = CompanyWorkerKey::new(organization_id, company_id, worker) else {
            return Vec::new();
        };
        let Ok(guard) = self.lock_state() else {
            return Vec::new();
        };
        guard
            .scopes
            .get(&key)
            .map(|scope| scope.audits.clone())
            .unwrap_or_default()
    }

    fn lock_state(
        &self,
    ) -> std::result::Result<std::sync::MutexGuard<'_, RegistryState>, ProvisioningError> {
        self.state.lock().map_err(|_| {
            ProvisioningError::StateStore("provisioning registry mutex poisoned".into())
        })
    }

    fn persist_locked(&self, state: &RegistryState) -> std::result::Result<(), ProvisioningError> {
        let Some(path) = self.state_path.as_deref() else {
            return Ok(());
        };
        write_persisted_state(path, state)
    }
}

/// Strictly validate an HR payroll integration intent or callback as a
/// **non-statutory internal payroll journal handoff ONLY**.
///
/// Explicitly refuses:
/// - Statutory filing/submission kinds (`stp`, `esocial`, `cpf`, `sars`, `bank`,
///   `rra`, `vsdc`, `ebm`, `tax_filing`, `statutory_filing`, `iot`, etc.)
/// - Any JSON payload containing statutory flags, tax-authority targets,
///   government filing endpoints, country tax rule codes, RRA/VSDC fields, or
///   statutory operation names.
pub fn validate_hr_non_statutory_handoff(
    intent_kind: &str,
    expected_company_id: u64,
    payload_json: &str,
) -> std::result::Result<VerifiedHrPayrollHandoff, (DenialReason, String)> {
    let normalized_kind = intent_kind.trim().to_ascii_lowercase();
    if is_statutory_hr_kind(&normalized_kind) {
        return Err((
            DenialReason::StatutoryOperationForbidden,
            format!(
                "HR worker refuses statutory filing/submission kind '{normalized_kind}'; only non-statutory internal payroll journal handoffs are permitted"
            ),
        ));
    }
    if !is_allowed_non_statutory_hr_kind(&normalized_kind) {
        return Err((
            DenialReason::StatutoryOperationForbidden,
            format!(
                "HR worker refuses unsupported intent kind '{normalized_kind}'; only non-statutory internal payroll journal handoffs are permitted"
            ),
        ));
    }
    if payload_json.trim().is_empty() || payload_json.len() > MAX_CALLBACK_PAYLOAD_BYTES {
        return Err((
            DenialReason::InvalidProviderCallback,
            "HR payroll journal handoff payload is empty or exceeds size limit".into(),
        ));
    }
    let parsed: Value = serde_json::from_str(payload_json).map_err(|_| {
        (
            DenialReason::InvalidProviderCallback,
            "HR payroll journal handoff payload must be valid JSON".into(),
        )
    })?;
    let Some(object) = parsed.as_object() else {
        return Err((
            DenialReason::InvalidProviderCallback,
            "HR payroll journal handoff payload must be a JSON object".into(),
        ));
    };

    if let Some(violation) = detect_statutory_payload_violation(object) {
        return Err((DenialReason::StatutoryOperationForbidden, violation));
    }

    if let Some(payload_company) = object
        .get("company_id")
        .or_else(|| object.get("companyId"))
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        })
    {
        if payload_company != expected_company_id {
            return Err((
                DenialReason::CompanyScopeMismatch,
                format!(
                    "HR payroll handoff payload company_id ({payload_company}) does not match provisioned company ({expected_company_id})"
                ),
            ));
        }
    }

    // Require an internal journal/export/payslip reference proving this is an internal handoff.
    let journal_batch_ref = object
        .get("journal_batch_ref")
        .or_else(|| object.get("journalBatchRef"))
        .or_else(|| object.get("journal_entry_ref"))
        .or_else(|| object.get("journalEntryRef"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            object
                .get("export_intent_id")
                .or_else(|| object.get("exportIntentId"))
                .and_then(Value::as_u64)
                .filter(|id| *id > 0)
                .map(|id| format!("export-intent:{id}"))
        })
        .or_else(|| {
            object
                .get("payslip_id")
                .or_else(|| object.get("payslipId"))
                .and_then(Value::as_u64)
                .filter(|id| *id > 0)
                .map(|id| format!("payslip:{id}"))
        })
        .ok_or_else(|| {
            (
                DenialReason::InvalidProviderCallback,
                "HR payroll journal handoff requires journal_batch_ref, export_intent_id, or payslip_id".into(),
            )
        })?;

    // If internal journal lines are present, verify double-entry balance and valid accounts.
    if let Some(lines_value) = object
        .get("journal_lines")
        .or_else(|| object.get("journalLines"))
    {
        validate_internal_journal_lines(lines_value)?;
    }

    // If partner gross/net wage values are present, validate non-negative finite bounds.
    let gross = object.get("gross_wage").and_then(Value::as_f64);
    let net = object.get("net_wage").and_then(Value::as_f64);
    if let Some(g) = gross {
        if !g.is_finite() || g < 0.0 {
            return Err((
                DenialReason::InvalidProviderCallback,
                "HR payroll handoff gross_wage must be finite and non-negative".into(),
            ));
        }
    }
    if let Some(n) = net {
        if !n.is_finite() || n < 0.0 {
            return Err((
                DenialReason::InvalidProviderCallback,
                "HR payroll handoff net_wage must be finite and non-negative".into(),
            ));
        }
    }
    if let (Some(g), Some(n)) = (gross, net) {
        if n > g + 0.005 {
            return Err((
                DenialReason::InvalidProviderCallback,
                "HR payroll handoff net_wage cannot exceed gross_wage".into(),
            ));
        }
    }

    Ok(VerifiedHrPayrollHandoff {
        normalized_kind,
        journal_batch_ref,
        company_id: expected_company_id,
        payload_sha256: sha256_hex(payload_json.as_bytes()),
    })
}

/// Compute the canonical HMAC-SHA256 hex signature for a provider callback request.
#[must_use]
pub fn sign_provider_callback(
    secret: &str,
    organization_id: u64,
    company_id: u64,
    worker: WorkerKind,
    callback_id: &str,
    job_key: &str,
    payload_json: &str,
) -> String {
    let payload_sha256 = sha256_hex(payload_json.as_bytes());
    let message = canonical_callback_signing_message(
        organization_id,
        company_id,
        worker,
        callback_id,
        job_key,
        &payload_sha256,
    );
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    let tag = hmac::sign(&key, message.as_bytes());
    hex::encode(tag.as_ref())
}

/// Deterministic receipt identifier for a `(org, company, worker, job_key)` tuple.
#[must_use]
pub fn deterministic_receipt_id(
    organization_id: u64,
    company_id: u64,
    worker: WorkerKind,
    job_key: &str,
) -> String {
    let digest = sha256_hex(
        format!(
            "lumiere:worker-receipt:v1:{organization_id}:{company_id}:{}:{job_key}",
            worker.as_str()
        )
        .as_bytes(),
    );
    format!("rcpt:{}", &digest[..32])
}

/// Compute a lowercase SHA-256 hex digest.
#[must_use]
pub fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Current wall-clock timestamp in microseconds since the Unix epoch.
#[must_use]
pub fn now_micros() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|duration| u64::try_from(duration.as_micros()).ok())
        .unwrap_or(0)
}

fn canonical_callback_signing_message(
    organization_id: u64,
    company_id: u64,
    worker: WorkerKind,
    callback_id: &str,
    job_key: &str,
    payload_sha256: &str,
) -> String {
    format!(
        "{organization_id}:{company_id}:{}:{callback_id}:{job_key}:{payload_sha256}",
        worker.as_str()
    )
}

fn evaluate_grant_authorization(
    grant: Option<&CompanyWorkerGrant>,
    key: CompanyWorkerKey,
) -> std::result::Result<CompanyWorkerGrant, (DenialReason, String)> {
    let Some(grant) = grant else {
        return Err((
            DenialReason::NotProvisioned,
            format!(
                "worker '{}' is disabled for organization {} company {} until explicitly provisioned",
                key.worker.as_str(),
                key.organization_id,
                key.company_id
            ),
        ));
    };
    if !grant.enabled {
        let reason_note = grant
            .revocation_reason
            .as_deref()
            .unwrap_or("company enablement revoked");
        return Err((
            DenialReason::ProvisioningRevoked,
            format!(
                "worker '{}' provisioning was revoked for company {}: {reason_note}",
                key.worker.as_str(),
                key.company_id
            ),
        ));
    }
    if !grant.service_identity_active {
        return Err((
            DenialReason::ServiceIdentityRevoked,
            format!(
                "service identity '{}' is inactive for organization {} company {}",
                key.worker.service_name(),
                key.organization_id,
                key.company_id
            ),
        ));
    }
    if !grant.actor_role_permitted {
        return Err((
            DenialReason::ActorPermissionRevoked,
            format!(
                "configured operator/service role lost required permission '{}' for worker '{}' on company {}",
                grant.required_permission,
                key.worker.as_str(),
                key.company_id
            ),
        ));
    }
    Ok(grant.clone())
}

fn validate_provider_callback_against_grant(
    grant: &CompanyWorkerGrant,
    request: &ProviderCallbackRequest,
) -> std::result::Result<(), (DenialReason, String)> {
    if request.organization_id != grant.organization_id || request.company_id != grant.company_id {
        return Err((
            DenialReason::CompanyScopeMismatch,
            "provider callback scope does not match company grant".into(),
        ));
    }
    if request.callback_id.trim().is_empty()
        || request.callback_id.len() > 128
        || request.job_key.trim().is_empty()
        || request.job_key.len() > 256
    {
        return Err((
            DenialReason::InvalidProviderCallback,
            "provider callback requires bounded callback_id and job_key".into(),
        ));
    }
    if !is_valid_provider_reference(&request.provider_reference, &request.job_key) {
        return Err((
            DenialReason::InvalidProviderCallback,
            "provider callback reference is empty, malformed, or uses a placeholder token".into(),
        ));
    }
    if request.payload_json.is_empty() || request.payload_json.len() > MAX_CALLBACK_PAYLOAD_BYTES {
        return Err((
            DenialReason::InvalidProviderCallback,
            "provider callback payload is empty or exceeds maximum size".into(),
        ));
    }
    let Some(secret) = grant
        .callback_signing_secret
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    else {
        return Err((
            DenialReason::InvalidProviderCallback,
            "provider callback signing secret is not configured for this company worker".into(),
        ));
    };
    let provided_sig = hex::decode(request.signature_hex.trim()).map_err(|_| {
        (
            DenialReason::InvalidProviderCallback,
            "provider callback signature must be valid hex".into(),
        )
    })?;
    let payload_sha256 = sha256_hex(request.payload_json.as_bytes());
    let message = canonical_callback_signing_message(
        request.organization_id,
        request.company_id,
        request.worker,
        &request.callback_id,
        &request.job_key,
        &payload_sha256,
    );
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    hmac::verify(&key, message.as_bytes(), &provided_sig).map_err(|_| {
        (
            DenialReason::InvalidProviderCallback,
            "provider callback HMAC signature verification failed".into(),
        )
    })?;

    if request.worker == WorkerKind::HrPayrollHandoff {
        let intent_kind = request
            .intent_kind
            .as_deref()
            .unwrap_or("payroll_journal_handoff");
        let verified = validate_hr_non_statutory_handoff(
            intent_kind,
            request.company_id,
            &request.payload_json,
        )?;
        if !grant.allowed_handoff_kinds.is_empty()
            && !grant
                .allowed_handoff_kinds
                .contains(&verified.normalized_kind)
        {
            return Err((
                DenialReason::StatutoryOperationForbidden,
                format!(
                    "HR handoff kind '{}' is not permitted by this company's non-statutory policy",
                    verified.normalized_kind
                ),
            ));
        }
    }
    Ok(())
}

fn is_valid_provider_reference(value: &str, job_key: &str) -> bool {
    if value.is_empty()
        || value.trim() != value
        || value.chars().count() > 200
        || value.chars().any(char::is_control)
        || value.eq_ignore_ascii_case(job_key)
    {
        return false;
    }
    let lower = value.to_ascii_lowercase();
    let prefix = lower
        .split([':', '-', '_', '/', ' '])
        .next()
        .unwrap_or_default();
    !matches!(
        prefix,
        "stub"
            | "mock"
            | "fake"
            | "simulated"
            | "synthetic"
            | "placeholder"
            | "pending"
            | "queued"
            | "unknown"
            | "null"
            | "none"
            | "unavailable"
    )
}

fn is_allowed_non_statutory_hr_kind(kind: &str) -> bool {
    matches!(
        kind.trim().to_ascii_lowercase().as_str(),
        "partner_payroll" | "payroll_journal_handoff" | "internal_payroll_journal"
    )
}

/// Returns true when an HR intent kind targets statutory filings, tax rules, RRA/VSDC, or IoT.
#[must_use]
pub fn is_statutory_hr_kind(kind: &str) -> bool {
    let lower = kind.trim().to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "stp"
            | "esocial"
            | "cpf"
            | "sars"
            | "bank"
            | "rra"
            | "vsdc"
            | "ebm"
            | "rssb"
            | "paye"
            | "iot"
            | "statutory_filing"
            | "tax_filing"
            | "tax_submission"
            | "government_filing"
            | "social_security_filing"
            | "statutory_payroll"
            | "regulatory_filing"
    ) {
        return true;
    }
    [
        "statutory",
        "tax_filing",
        "tax_submission",
        "tax_rule",
        "regulatory",
        "government_filing",
        "rra",
        "vsdc",
        "ebm",
        "iot",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
}

fn detect_statutory_payload_violation(object: &serde_json::Map<String, Value>) -> Option<String> {
    for flag in [
        "is_statutory",
        "isStatutory",
        "statutory",
        "statutory_filing",
        "statutoryFiling",
    ] {
        if object.get(flag).and_then(Value::as_bool) == Some(true) {
            return Some(format!(
                "HR worker refuses statutory payload flag '{flag}=true'; only non-statutory internal payroll journal handoffs are permitted"
            ));
        }
    }
    for forbidden_key in [
        "filing_type",
        "filingType",
        "tax_authority",
        "taxAuthority",
        "statutory_authority",
        "statutoryAuthority",
        "submission_authority",
        "submissionAuthority",
        "country_tax_rule",
        "countryTaxRule",
        "tax_rule_code",
        "taxRuleCode",
        "rra_tin",
        "rraTin",
        "vsdc_mrc",
        "vsdcMrc",
        "ebm_device_id",
        "ebmDeviceId",
        "government_endpoint",
        "governmentEndpoint",
        "regulatory_regime",
        "regulatoryRegime",
        "iot_device_id",
        "iotDeviceId",
    ] {
        if let Some(value) = object.get(forbidden_key) {
            let non_empty = match value {
                Value::Null => false,
                Value::String(s) => !s.trim().is_empty(),
                Value::Bool(b) => *b,
                Value::Array(items) => !items.is_empty(),
                Value::Object(map) => !map.is_empty(),
                Value::Number(_) => true,
            };
            if non_empty {
                return Some(format!(
                    "HR worker refuses statutory/out-of-scope field '{forbidden_key}' in payroll handoff payload"
                ));
            }
        }
    }
    for op_key in [
        "operation",
        "action",
        "handoff_type",
        "handoffType",
        "submission_type",
        "submissionType",
    ] {
        if let Some(op) = object.get(op_key).and_then(Value::as_str) {
            let lower = op.trim().to_ascii_lowercase();
            if is_statutory_hr_kind(&lower)
                || lower.contains("filing")
                || lower.contains("submit_tax")
                || lower.contains("tax_return")
            {
                return Some(format!(
                    "HR worker refuses statutory operation '{op}' in field '{op_key}'"
                ));
            }
        }
    }
    None
}

fn validate_internal_journal_lines(
    lines_value: &Value,
) -> std::result::Result<(), (DenialReason, String)> {
    let Some(lines) = lines_value.as_array() else {
        return Err((
            DenialReason::InvalidProviderCallback,
            "journal_lines must be a non-empty array".into(),
        ));
    };
    if lines.is_empty() {
        return Err((
            DenialReason::InvalidProviderCallback,
            "journal_lines must contain at least one debit and credit line".into(),
        ));
    }
    let mut total_debit = 0.0_f64;
    let mut total_credit = 0.0_f64;
    for line in lines {
        let Some(obj) = line.as_object() else {
            return Err((
                DenialReason::InvalidProviderCallback,
                "each journal line must be a JSON object".into(),
            ));
        };
        let account = obj
            .get("account_code")
            .or_else(|| obj.get("accountCode"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if account.is_none() {
            return Err((
                DenialReason::InvalidProviderCallback,
                "each journal line requires a non-empty account_code".into(),
            ));
        }
        let debit = obj.get("debit").and_then(Value::as_f64).unwrap_or(0.0);
        let credit = obj.get("credit").and_then(Value::as_f64).unwrap_or(0.0);
        if !debit.is_finite() || !credit.is_finite() || debit < 0.0 || credit < 0.0 {
            return Err((
                DenialReason::InvalidProviderCallback,
                "journal line debit/credit amounts must be finite and non-negative".into(),
            ));
        }
        total_debit += debit;
        total_credit += credit;
    }
    if (total_debit - total_credit).abs() > 0.005 || total_debit <= 0.0 {
        return Err((
            DenialReason::InvalidProviderCallback,
            format!(
                "internal payroll journal handoff lines are unbalanced (debit={total_debit:.2}, credit={total_credit:.2})"
            ),
        ));
    }
    Ok(())
}

fn compute_missed_slots(
    grant: &CompanyWorkerGrant,
    scope: Option<&PersistedScopeState>,
    now_micros: u64,
) -> (Vec<ScheduledSlot>, usize) {
    let interval_micros = grant.schedule_interval_secs.saturating_mul(1_000_000);
    if interval_micros == 0 {
        return (Vec::new(), 0);
    }
    let watermark = scope
        .and_then(|s| s.last_completed_slot_end_micros)
        .unwrap_or(grant.provisioned_at_micros);
    if now_micros < watermark.saturating_add(interval_micros) {
        return (Vec::new(), 0);
    }
    let total_due = ((now_micros - watermark) / interval_micros) as usize;
    let count = total_due.min(MAX_CATCHUP_SLOTS);
    let mut slots = Vec::with_capacity(count);
    for idx in 0..count {
        let start = watermark.saturating_add((idx as u64).saturating_mul(interval_micros));
        let end = start.saturating_add(interval_micros);
        let job_key = format!(
            "schedule:{}:{}:{}:{start}:{end}",
            grant.organization_id,
            grant.company_id,
            grant.worker.as_str()
        );
        slots.push(ScheduledSlot {
            slot_start_micros: start,
            slot_end_micros: end,
            job_key,
        });
    }
    (slots, total_due.saturating_sub(count))
}

fn build_worker_status(
    organization_id: u64,
    company_id: u64,
    worker: WorkerKind,
    scope: Option<&PersistedScopeState>,
    live_service_active: bool,
    now_micros: u64,
) -> CompanyWorkerStatus {
    let grant = scope.and_then(|s| s.grant.as_ref());
    let enabled = grant.is_some_and(|g| g.enabled);
    let service_identity_active = grant
        .map(|g| g.service_identity_active && live_service_active)
        .unwrap_or(live_service_active);
    let actor_role_permitted = grant.is_some_and(|g| g.actor_role_permitted);
    let required_permission = grant
        .map(|g| g.required_permission.clone())
        .unwrap_or_else(|| worker.default_required_permission().to_owned());

    let last_receipt = scope.and_then(|s| {
        s.receipts
            .values()
            .max_by_key(|receipt| (receipt.recorded_at_micros, receipt.receipt_id.clone()))
            .cloned()
    });
    let last_denial = scope.and_then(|s| {
        s.audits.iter().rev().find_map(|entry| match entry.outcome {
            AuditOutcome::Denied { reason } => Some(LastDenialSummary {
                reason: reason.as_str().to_owned(),
                detail: entry.detail.clone(),
                trigger: entry.trigger,
                recorded_at_micros: entry.recorded_at_micros,
            }),
            AuditOutcome::Executed { .. } | AuditOutcome::ReplayedIdempotent { .. } => None,
        })
    });

    let status = match grant {
        None => "disabled",
        Some(g) if !g.enabled => "revoked",
        Some(g)
            if !g.service_identity_active || !live_service_active || !g.actor_role_permitted =>
        {
            "denied"
        }
        Some(_) => "enabled",
    };

    let (pending_catchup_slots, remaining_missed) = match grant {
        Some(g) if status == "enabled" => {
            let (planned, rem) = compute_missed_slots(g, scope, now_micros);
            (planned.len().saturating_add(rem), rem)
        }
        _ => (0, 0),
    };
    let _ = remaining_missed;

    let recovered_receipt_count = scope
        .map(|s| {
            s.receipts
                .values()
                .filter(|r| r.recovered_from_downtime)
                .count()
        })
        .unwrap_or(0);

    let (domain_key, domain_label) = worker.domain_prerequisite();
    let domain_satisfied = match worker {
        WorkerKind::HrPayrollHandoff => grant.is_none_or(|g| g.validate().is_ok()),
        _ => enabled,
    };

    let prerequisites = vec![
        SetupPrerequisite {
            key: "service_identity".into(),
            label: format!(
                "Register active organization service identity '{}'",
                worker.service_name()
            ),
            satisfied: service_identity_active,
            required: true,
        },
        SetupPrerequisite {
            key: "company_provisioning".into(),
            label: format!(
                "Provision '{}' explicitly for company #{company_id}",
                worker.as_str()
            ),
            satisfied: enabled,
            required: true,
        },
        SetupPrerequisite {
            key: "actor_permission".into(),
            label: format!("Grant operator/service role permission '{required_permission}'"),
            satisfied: actor_role_permitted,
            required: true,
        },
        SetupPrerequisite {
            key: domain_key.into(),
            label: domain_label.into(),
            satisfied: domain_satisfied,
            required: true,
        },
    ];

    CompanyWorkerStatus {
        worker,
        label: worker.display_name().into(),
        service_name: worker.service_name().into(),
        binary_name: worker.binary_name().into(),
        organization_id,
        company_id,
        status: status.into(),
        enabled: status == "enabled",
        service_identity_active,
        actor_role_permitted,
        required_permission,
        scope_note: worker.scope_note().into(),
        non_statutory_only: worker.is_non_statutory_only(),
        schedule_interval_secs: grant.map(|g| g.schedule_interval_secs),
        last_receipt,
        last_denial,
        recovery: RecoveryStatusSummary {
            last_completed_slot_end_micros: scope.and_then(|s| s.last_completed_slot_end_micros),
            pending_catchup_slots,
            recovered_receipt_count,
        },
        prerequisites,
    }
}

fn record_audit_locked(
    state: &mut RegistryState,
    key: CompanyWorkerKey,
    trigger: ExecutionTrigger,
    job_key: &str,
    outcome: AuditOutcome,
    recorded_at_micros: u64,
    detail: String,
) {
    state.audit_sequence = state.audit_sequence.saturating_add(1);
    let audit_id = format!("audit-{:06}", state.audit_sequence);
    let scope = state.scopes.entry(key).or_default();
    scope.audits.push(WorkerAuditEntry {
        audit_id,
        organization_id: key.organization_id,
        company_id: key.company_id,
        worker: key.worker,
        trigger,
        job_key: job_key.to_owned(),
        outcome,
        recorded_at_micros,
        detail,
    });
    if scope.audits.len() > MAX_AUDIT_ENTRIES_PER_SCOPE {
        let excess = scope.audits.len() - MAX_AUDIT_ENTRIES_PER_SCOPE;
        scope.audits.drain(0..excess);
    }
}

fn write_persisted_state(
    path: &Path,
    state: &RegistryState,
) -> std::result::Result<(), ProvisioningError> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|error| {
                ProvisioningError::StateStore(format!(
                    "create state directory {}: {error}",
                    parent.display()
                ))
            })?;
        }
    }
    let payload = PersistedRegistryFile {
        version: 1,
        entries: state
            .scopes
            .iter()
            .map(|(key, scope)| PersistedRegistryEntry {
                key: *key,
                state: scope.clone(),
            })
            .collect(),
    };
    let bytes = serde_json::to_vec_pretty(&payload)
        .map_err(|error| ProvisioningError::StateStore(format!("serialize state: {error}")))?;
    let tmp_path = path.with_extension(format!("tmp.{}", std::process::id()));
    fs::write(&tmp_path, bytes).map_err(|error| {
        ProvisioningError::StateStore(format!("write temp state {}: {error}", tmp_path.display()))
    })?;
    fs::rename(&tmp_path, path).map_err(|error| {
        ProvisioningError::StateStore(format!("commit state {}: {error}", path.display()))
    })?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GrantEnvSpec {
    #[serde(alias = "organization_id")]
    organization_id: u64,
    #[serde(alias = "company_id")]
    company_id: u64,
    worker: String,
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default = "default_true", alias = "service_identity_active")]
    service_identity_active: bool,
    #[serde(default = "default_true", alias = "actor_role_permitted")]
    actor_role_permitted: bool,
    #[serde(default, alias = "required_permission")]
    required_permission: Option<String>,
    #[serde(default = "default_interval_secs", alias = "schedule_interval_secs")]
    schedule_interval_secs: u64,
    #[serde(default, alias = "callback_signing_secret")]
    callback_signing_secret: Option<String>,
    #[serde(default, alias = "allowed_handoff_kinds")]
    allowed_handoff_kinds: Option<Vec<String>>,
    #[serde(default, alias = "provisioned_by")]
    provisioned_by: Option<String>,
}

const fn default_true() -> bool {
    true
}

const fn default_interval_secs() -> u64 {
    DEFAULT_SCHEDULE_INTERVAL_SECS
}

fn parse_provisioning_grants_json(raw: &str) -> Result<Vec<CompanyWorkerGrant>> {
    let specs: Vec<GrantEnvSpec> = serde_json::from_str(raw)
        .with_context(|| format!("{PROVISIONING_CONFIG_ENV} must be a JSON array"))?;
    let now = now_micros();
    let mut grants = Vec::with_capacity(specs.len());
    for spec in specs {
        let worker = WorkerKind::parse(&spec.worker).map_err(|error| anyhow::anyhow!("{error}"))?;
        let mut grant = CompanyWorkerGrant::enabled_for(
            spec.organization_id,
            spec.company_id,
            worker,
            spec.schedule_interval_secs,
            now,
        )
        .map_err(|error| anyhow::anyhow!("{error}"))?;
        grant.enabled = spec.enabled;
        grant.service_identity_active = spec.service_identity_active;
        grant.actor_role_permitted = spec.actor_role_permitted;
        if let Some(permission) = spec.required_permission {
            grant.required_permission = permission;
        }
        grant.callback_signing_secret = spec.callback_signing_secret;
        grant.provisioned_by = spec.provisioned_by;
        if let Some(kinds) = spec.allowed_handoff_kinds {
            grant.allowed_handoff_kinds = kinds.into_iter().collect();
        }
        grant
            .validate()
            .map_err(|error| anyhow::anyhow!("{error}"))?;
        grants.push(grant);
    }
    Ok(grants)
}

fn parse_org_company_pairs(raw: &str) -> Result<Vec<(u64, u64)>> {
    let mut pairs = Vec::new();
    for entry in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        let Some((org_raw, company_raw)) = entry.split_once(':') else {
            bail!("expected 'organization_id:company_id' pair, got '{entry}'");
        };
        let org_id: u64 = org_raw
            .trim()
            .parse()
            .with_context(|| format!("invalid organization_id '{org_raw}'"))?;
        let company_id: u64 = company_raw
            .trim()
            .parse()
            .with_context(|| format!("invalid company_id '{company_raw}'"))?;
        ensure!(
            org_id > 0 && company_id > 0,
            "organization_id and company_id must be positive integers"
        );
        pairs.push((org_id, company_id));
    }
    Ok(pairs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const ORG_ID: u64 = 7;
    const PARTICIPATING_COMPANY: u64 = 12;
    const NON_PARTICIPATING_COMPANY: u64 = 99;
    const BASE_TIME: u64 = 1_700_000_000_000_000;

    fn valid_hr_journal_payload(company_id: u64) -> String {
        serde_json::json!({
            "company_id": company_id,
            "journal_batch_ref": "PAY-JRN-2026-12",
            "gross_wage": 12000.0,
            "net_wage": 9600.0,
            "journal_lines": [
                { "account_code": "6210", "debit": 12000.0, "credit": 0.0 },
                { "account_code": "2110", "debit": 0.0, "credit": 9600.0 },
                { "account_code": "2140", "debit": 0.0, "credit": 2400.0 }
            ]
        })
        .to_string()
    }

    /// Acceptance test 1:
    /// Each of the 4 worker kinds proves ONE scheduled result when provisioned
    /// for a participating company while remaining blocked for non-participating companies.
    #[tokio::test]
    async fn all_four_workers_execute_once_for_provisioned_company_and_block_unprovisioned() {
        let runtime = WorkerProvisioningRuntime::disabled();

        for worker in WorkerKind::ALL {
            let grant = CompanyWorkerGrant::enabled_for(
                ORG_ID,
                PARTICIPATING_COMPANY,
                worker,
                300,
                BASE_TIME,
            )
            .expect("valid grant");
            runtime.provision_company(grant).expect("provision company");

            let participating_runs = AtomicUsize::new(0);
            let job_key = format!("scheduled:{}:slot-1", worker.as_str());
            let payload_hash = sha256_hex(job_key.as_bytes());
            let outcome = runtime
                .execute_once(
                    ORG_ID,
                    PARTICIPATING_COMPANY,
                    worker,
                    ExecutionTrigger::Scheduled,
                    &job_key,
                    &payload_hash,
                    BASE_TIME + 300_000_000,
                    |_grant| async {
                        participating_runs.fetch_add(1, Ordering::SeqCst);
                        Ok(format!("result:{}:ok", worker.as_str()))
                    },
                )
                .await
                .expect("participating company must execute");

            assert!(outcome.did_execute());
            assert_eq!(participating_runs.load(Ordering::SeqCst), 1);
            assert_eq!(
                runtime
                    .receipts(ORG_ID, PARTICIPATING_COMPANY, worker)
                    .len(),
                1
            );

            // Non-participating company remains blocked with zero side effects.
            let blocked_runs = AtomicUsize::new(0);
            let denied = runtime
                .execute_once(
                    ORG_ID,
                    NON_PARTICIPATING_COMPANY,
                    worker,
                    ExecutionTrigger::Scheduled,
                    &job_key,
                    &payload_hash,
                    BASE_TIME + 300_000_000,
                    |_grant| async {
                        blocked_runs.fetch_add(1, Ordering::SeqCst);
                        Ok("must-not-run".into())
                    },
                )
                .await
                .expect_err("non-participating company must be blocked");

            assert_eq!(denied.denial_reason(), Some(DenialReason::NotProvisioned));
            assert_eq!(blocked_runs.load(Ordering::SeqCst), 0);
            assert!(runtime
                .receipts(ORG_ID, NON_PARTICIPATING_COMPANY, worker)
                .is_empty());
            let audits = runtime.audit_entries(ORG_ID, NON_PARTICIPATING_COMPANY, worker);
            assert_eq!(audits.len(), 1);
            assert_eq!(
                audits[0].outcome,
                AuditOutcome::Denied {
                    reason: DenialReason::NotProvisioned
                }
            );
        }
    }

    /// Acceptance test 2:
    /// Revoking company enablement or actor permission blocks subsequent
    /// scheduled runs AND provider callbacks with zero side effects.
    #[tokio::test]
    async fn access_removal_denies_scheduled_runs_and_callbacks_with_zero_side_effects() {
        let runtime = WorkerProvisioningRuntime::disabled();
        let secret = "whsec-company-12-hr-callback-secret";

        // Case A: Company enablement revocation
        runtime
            .provision_company(
                CompanyWorkerGrant::enabled_for(
                    ORG_ID,
                    PARTICIPATING_COMPANY,
                    WorkerKind::HrPayrollHandoff,
                    300,
                    BASE_TIME,
                )
                .expect("grant")
                .with_callback_secret(secret),
            )
            .expect("provision");
        runtime
            .revoke_company(
                ORG_ID,
                PARTICIPATING_COMPANY,
                WorkerKind::HrPayrollHandoff,
                "company opted out of payroll handoff",
                BASE_TIME + 10_000,
            )
            .expect("revoke");

        let side_effects = AtomicUsize::new(0);
        let sched_err = runtime
            .execute_once(
                ORG_ID,
                PARTICIPATING_COMPANY,
                WorkerKind::HrPayrollHandoff,
                ExecutionTrigger::Scheduled,
                "sched-after-revoke",
                &sha256_hex(b"sched"),
                BASE_TIME + 20_000,
                |_| async {
                    side_effects.fetch_add(1, Ordering::SeqCst);
                    Ok("unexpected".into())
                },
            )
            .await
            .expect_err("revoked company must fail closed");
        assert_eq!(
            sched_err.denial_reason(),
            Some(DenialReason::ProvisioningRevoked)
        );

        let payload = valid_hr_journal_payload(PARTICIPATING_COMPANY);
        let sig = sign_provider_callback(
            secret,
            ORG_ID,
            PARTICIPATING_COMPANY,
            WorkerKind::HrPayrollHandoff,
            "cb-01",
            "handoff-job-01",
            &payload,
        );
        let callback = ProviderCallbackRequest {
            organization_id: ORG_ID,
            company_id: PARTICIPATING_COMPANY,
            worker: WorkerKind::HrPayrollHandoff,
            callback_id: "cb-01".into(),
            job_key: "handoff-job-01".into(),
            provider_reference: "jrn-ext-9981".into(),
            intent_kind: Some("partner_payroll".into()),
            payload_json: payload,
            signature_hex: sig,
        };
        let cb_err = runtime
            .handle_provider_callback(&callback, BASE_TIME + 25_000, |_, _| async {
                side_effects.fetch_add(1, Ordering::SeqCst);
                Ok("unexpected".into())
            })
            .await
            .expect_err("revoked callback must fail closed");
        assert_eq!(
            cb_err.denial_reason(),
            Some(DenialReason::ProvisioningRevoked)
        );
        assert_eq!(side_effects.load(Ordering::SeqCst), 0);

        // Case B: Actor role permission revocation
        runtime
            .provision_company(
                CompanyWorkerGrant::enabled_for(
                    ORG_ID,
                    PARTICIPATING_COMPANY,
                    WorkerKind::ExpenseIntegration,
                    300,
                    BASE_TIME,
                )
                .expect("grant")
                .with_callback_secret(secret),
            )
            .expect("provision");
        runtime
            .set_actor_permission(
                ORG_ID,
                PARTICIPATING_COMPANY,
                WorkerKind::ExpenseIntegration,
                false,
            )
            .expect("revoke actor permission");

        let perm_err = runtime
            .execute_once(
                ORG_ID,
                PARTICIPATING_COMPANY,
                WorkerKind::ExpenseIntegration,
                ExecutionTrigger::Scheduled,
                "exp-job-after-perm-loss",
                &sha256_hex(b"exp"),
                BASE_TIME + 30_000,
                |_| async {
                    side_effects.fetch_add(1, Ordering::SeqCst);
                    Ok("unexpected".into())
                },
            )
            .await
            .expect_err("lost actor permission must fail closed");
        assert_eq!(
            perm_err.denial_reason(),
            Some(DenialReason::ActorPermissionRevoked)
        );
        assert_eq!(side_effects.load(Ordering::SeqCst), 0);
    }

    /// Acceptance test 3:
    /// Simulating missed intervals + worker restart catches up with EXACTLY ONE
    /// deterministic receipt per job; replay produces zero second receipts or writes.
    #[tokio::test]
    async fn downtime_recovery_and_restart_produce_exactly_one_receipt_per_job() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "lumiere-wf02-test-{}-{}",
            std::process::id(),
            now_micros()
        ));
        let state_path = tmp_dir.join("provisioning-state.json");

        let interval_secs = 600_u64; // 10 min
        let interval_micros = interval_secs * 1_000_000;

        // First worker boot provisions company and completes slot 0.
        {
            let runtime =
                WorkerProvisioningRuntime::with_state_path(&state_path).expect("state store");
            runtime
                .provision_company(
                    CompanyWorkerGrant::enabled_for(
                        ORG_ID,
                        PARTICIPATING_COMPANY,
                        WorkerKind::OwnerReports,
                        interval_secs,
                        BASE_TIME,
                    )
                    .expect("grant"),
                )
                .expect("provision");
            runtime
                .set_schedule_watermark(
                    ORG_ID,
                    PARTICIPATING_COMPANY,
                    WorkerKind::OwnerReports,
                    BASE_TIME,
                )
                .expect("watermark");
        }

        // Simulate 3 missed intervals of downtime, then restart worker into a fresh runtime.
        let after_downtime = BASE_TIME + 3 * interval_micros + 5_000;
        let writes = AtomicUsize::new(0);
        let first_receipt_ids: Vec<String>;
        {
            let restarted =
                WorkerProvisioningRuntime::with_state_path(&state_path).expect("reload state");
            let summary = restarted
                .catchup_missed_slots(
                    ORG_ID,
                    PARTICIPATING_COMPANY,
                    WorkerKind::OwnerReports,
                    after_downtime,
                    |slot, _grant| {
                        let writes = &writes;
                        async move {
                            writes.fetch_add(1, Ordering::SeqCst);
                            Ok(format!("artifact:{}", slot.slot_end_micros))
                        }
                    },
                )
                .await
                .expect("downtime catch-up");

            assert_eq!(summary.executed_receipts.len(), 3);
            assert!(summary.replayed_receipts.is_empty());
            assert_eq!(summary.remaining_missed_slots, 0);
            assert!(summary
                .executed_receipts
                .iter()
                .all(|r| r.recovered_from_downtime));
            assert_eq!(writes.load(Ordering::SeqCst), 3);
            first_receipt_ids = summary
                .executed_receipts
                .iter()
                .map(|r| r.receipt_id.clone())
                .collect();
        }

        // Second restart + explicit replay of the exact same jobs must produce ZERO new writes or receipts.
        {
            let restarted_again =
                WorkerProvisioningRuntime::with_state_path(&state_path).expect("reload state 2");
            let second_catchup = restarted_again
                .catchup_missed_slots(
                    ORG_ID,
                    PARTICIPATING_COMPANY,
                    WorkerKind::OwnerReports,
                    after_downtime,
                    |_slot, _grant| {
                        let writes = &writes;
                        async move {
                            writes.fetch_add(1, Ordering::SeqCst);
                            Ok("duplicate-should-never-run".into())
                        }
                    },
                )
                .await
                .expect("second catch-up is a no-op");
            assert!(second_catchup.executed_receipts.is_empty());
            assert_eq!(writes.load(Ordering::SeqCst), 3);

            // Replaying one of the already-completed job keys directly returns the SAME receipt idempotently.
            let slot_0_key = format!(
                "schedule:{ORG_ID}:{PARTICIPATING_COMPANY}:owner_reports:{BASE_TIME}:{}",
                BASE_TIME + interval_micros
            );
            let replay = restarted_again
                .execute_once(
                    ORG_ID,
                    PARTICIPATING_COMPANY,
                    WorkerKind::OwnerReports,
                    ExecutionTrigger::DowntimeRecovery,
                    &slot_0_key,
                    &sha256_hex(slot_0_key.as_bytes()),
                    after_downtime + 1_000,
                    |_| {
                        let writes = &writes;
                        async move {
                            writes.fetch_add(1, Ordering::SeqCst);
                            Ok("duplicate-write".into())
                        }
                    },
                )
                .await
                .expect("idempotent replay");
            assert!(!replay.did_execute());
            assert_eq!(replay.receipt().receipt_id, first_receipt_ids[0]);
            assert_eq!(writes.load(Ordering::SeqCst), 3);
            assert_eq!(
                restarted_again
                    .receipts(ORG_ID, PARTICIPATING_COMPANY, WorkerKind::OwnerReports)
                    .len(),
                3
            );
        }

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    /// Acceptance test 4:
    /// HR worker accepts internal payroll journal handoffs and explicitly refuses
    /// any statutory filing/submission kind or payload.
    #[tokio::test]
    async fn hr_worker_accepts_non_statutory_journal_handoff_and_refuses_statutory_filings() {
        let valid_payload = valid_hr_journal_payload(PARTICIPATING_COMPANY);
        let verified = validate_hr_non_statutory_handoff(
            "partner_payroll",
            PARTICIPATING_COMPANY,
            &valid_payload,
        )
        .expect("internal payroll journal handoff must pass");
        assert_eq!(verified.journal_batch_ref, "PAY-JRN-2026-12");

        // All statutory kinds must be explicitly rejected.
        for statutory_kind in [
            "stp",
            "esocial",
            "cpf",
            "sars",
            "bank",
            "rra",
            "vsdc",
            "ebm",
            "tax_filing",
            "statutory_filing",
            "iot",
        ] {
            let err = validate_hr_non_statutory_handoff(
                statutory_kind,
                PARTICIPATING_COMPANY,
                &valid_payload,
            )
            .expect_err("statutory kind must be rejected");
            assert_eq!(err.0, DenialReason::StatutoryOperationForbidden);
        }

        // Statutory payload fields must be rejected even when intent_kind looks benign.
        for statutory_payload in [
            serde_json::json!({
                "journal_batch_ref": "PAY-1",
                "is_statutory": true
            })
            .to_string(),
            serde_json::json!({
                "journal_batch_ref": "PAY-2",
                "tax_authority": "RRA",
                "rra_tin": "100200300"
            })
            .to_string(),
            serde_json::json!({
                "journal_batch_ref": "PAY-3",
                "operation": "statutory_filing"
            })
            .to_string(),
            serde_json::json!({
                "journal_batch_ref": "PAY-4",
                "vsdc_mrc": "MRC-001"
            })
            .to_string(),
        ] {
            let err = validate_hr_non_statutory_handoff(
                "partner_payroll",
                PARTICIPATING_COMPANY,
                &statutory_payload,
            )
            .expect_err("statutory payload must be rejected");
            assert_eq!(err.0, DenialReason::StatutoryOperationForbidden);
        }

        // Provider callback path: accepts signed non-statutory journal handoff once,
        // replays idempotently, and refuses statutory callback with zero side effects.
        let runtime = WorkerProvisioningRuntime::disabled();
        let secret = "hr-callback-hmac-key";
        runtime
            .provision_company(
                CompanyWorkerGrant::enabled_for(
                    ORG_ID,
                    PARTICIPATING_COMPANY,
                    WorkerKind::HrPayrollHandoff,
                    900,
                    BASE_TIME,
                )
                .expect("grant")
                .with_callback_secret(secret),
            )
            .expect("provision");

        let applied = AtomicUsize::new(0);
        let good_sig = sign_provider_callback(
            secret,
            ORG_ID,
            PARTICIPATING_COMPANY,
            WorkerKind::HrPayrollHandoff,
            "cb-good-1",
            "hr-jrn-2026-12",
            &valid_payload,
        );
        let good_cb = ProviderCallbackRequest {
            organization_id: ORG_ID,
            company_id: PARTICIPATING_COMPANY,
            worker: WorkerKind::HrPayrollHandoff,
            callback_id: "cb-good-1".into(),
            job_key: "hr-jrn-2026-12".into(),
            provider_reference: "jrn-posted-4410".into(),
            intent_kind: Some("partner_payroll".into()),
            payload_json: valid_payload,
            signature_hex: good_sig,
        };
        let first = runtime
            .handle_provider_callback(&good_cb, BASE_TIME + 1_000, |_, req| {
                let applied = &applied;
                async move {
                    applied.fetch_add(1, Ordering::SeqCst);
                    Ok(req.provider_reference.clone())
                }
            })
            .await
            .expect("valid non-statutory callback succeeds");
        assert!(first.did_execute());
        assert_eq!(applied.load(Ordering::SeqCst), 1);

        // Duplicate callback replay yields same receipt and zero second write.
        let second = runtime
            .handle_provider_callback(&good_cb, BASE_TIME + 2_000, |_, _| {
                let applied = &applied;
                async move {
                    applied.fetch_add(1, Ordering::SeqCst);
                    Ok("must-not-run".into())
                }
            })
            .await
            .expect("duplicate callback is idempotent");
        assert!(!second.did_execute());
        assert_eq!(second.receipt().receipt_id, first.receipt().receipt_id);
        assert_eq!(applied.load(Ordering::SeqCst), 1);

        // Statutory callback signed with valid secret is still rejected with zero side effects.
        let stat_payload = serde_json::json!({
            "journal_batch_ref": "PAY-STAT",
            "filing_type": "PAYE_MONTHLY"
        })
        .to_string();
        let stat_sig = sign_provider_callback(
            secret,
            ORG_ID,
            PARTICIPATING_COMPANY,
            WorkerKind::HrPayrollHandoff,
            "cb-stat-1",
            "hr-stat-1",
            &stat_payload,
        );
        let stat_cb = ProviderCallbackRequest {
            organization_id: ORG_ID,
            company_id: PARTICIPATING_COMPANY,
            worker: WorkerKind::HrPayrollHandoff,
            callback_id: "cb-stat-1".into(),
            job_key: "hr-stat-1".into(),
            provider_reference: "ext-stat-77".into(),
            intent_kind: Some("stp".into()),
            payload_json: stat_payload,
            signature_hex: stat_sig,
        };
        let stat_err = runtime
            .handle_provider_callback(&stat_cb, BASE_TIME + 3_000, |_, _| {
                let applied = &applied;
                async move {
                    applied.fetch_add(1, Ordering::SeqCst);
                    Ok("must-not-run".into())
                }
            })
            .await
            .expect_err("statutory callback must be refused");
        assert_eq!(
            stat_err.denial_reason(),
            Some(DenialReason::StatutoryOperationForbidden)
        );
        assert_eq!(applied.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn disabled_company_snapshot_surfaces_all_four_workers_and_setup_checklists() {
        let runtime = WorkerProvisioningRuntime::disabled();
        let live_services = BTreeSet::new();
        let snapshot = runtime.company_status_snapshot(
            ORG_ID,
            NON_PARTICIPATING_COMPANY,
            &live_services,
            BASE_TIME,
        );
        assert_eq!(snapshot.len(), 4);
        for row in &snapshot {
            assert_eq!(row.status, "disabled");
            assert!(!row.enabled);
            assert!(row.prerequisites.len() >= 4);
            assert!(row
                .prerequisites
                .iter()
                .any(|p| p.key == "company_provisioning" && !p.satisfied));
        }
        let hr = snapshot
            .iter()
            .find(|r| r.worker == WorkerKind::HrPayrollHandoff)
            .expect("hr row");
        assert!(hr.non_statutory_only);
        assert!(hr.scope_note.to_ascii_lowercase().contains("non-statutory"));
    }

    #[test]
    fn grant_parser_rejects_statutory_hr_kinds_and_redacts_secrets_in_debug() {
        let bad_json = serde_json::json!([{
            "organizationId": 7,
            "companyId": 12,
            "worker": "hr_payroll_handoff",
            "allowedHandoffKinds": ["stp"]
        }])
        .to_string();
        assert!(parse_provisioning_grants_json(&bad_json).is_err());

        let grant = CompanyWorkerGrant::enabled_for(
            ORG_ID,
            PARTICIPATING_COMPANY,
            WorkerKind::HrPayrollHandoff,
            300,
            BASE_TIME,
        )
        .expect("grant")
        .with_callback_secret("super-secret-value");
        let debug_text = format!("{grant:?}");
        assert!(!debug_text.contains("super-secret-value"));
        assert!(debug_text.contains("<redacted>"));
    }
}
