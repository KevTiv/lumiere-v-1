//! Core types for AI-01 / AI-02 persisted multi-step reviewed plans.
//!
//! Plans represent explicit, checkpointed multi-step ERP workflows with:
//! - upfront step estimates (affected records, monetary/stock impact, required permissions),
//! - company-scoped disambiguation choices,
//! - explicit approval checkpoints bound to live record versions, prices, and permissions,
//! - deterministic per-step request keys for authoritative receipt verification,
//! - clean cancellation and reconciliation holds on uncertain downstream writes.

use std::collections::BTreeMap;

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::ai_spend::validate_request_key;

pub const REVIEWED_PLAN_SCHEMA_VERSION: u32 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanFlowKind {
    CashReview,
    QuoteToPayment,
    Purchasing,
    StockException,
    ExpenseReview,
    DocumentTriage,
}

impl PlanFlowKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::CashReview => "cash_review",
            Self::QuoteToPayment => "quote_to_payment",
            Self::Purchasing => "purchasing",
            Self::StockException => "stock_exception",
            Self::ExpenseReview => "expense_review",
            Self::DocumentTriage => "document_triage",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanStatus {
    Draft,
    AwaitingDisambiguation,
    AwaitingApproval,
    Approved,
    Executing,
    Paused,
    ReconciliationRequired,
    Completed,
    Cancelled,
    Blocked,
}

impl PlanStatus {
    pub fn as_checkpoint_status(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::AwaitingDisambiguation => "awaiting_disambiguation",
            Self::AwaitingApproval => "awaiting_approval",
            Self::Approved => "approved",
            Self::Executing => "running",
            Self::Paused => "paused",
            Self::ReconciliationRequired => "reconciliation_required",
            Self::Completed => "completed",
            Self::Cancelled => "cancelled",
            Self::Blocked => "blocked",
        }
    }

    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Cancelled)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StepKind {
    Read,
    Disambiguate,
    Write,
    Charge,
}

impl StepKind {
    pub fn requires_explicit_approval(self) -> bool {
        matches!(self, Self::Write | Self::Charge)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StepStatus {
    Pending,
    AwaitingDisambiguation,
    AwaitingApproval,
    ApprovalInvalidated,
    Approved,
    Executing,
    UnderReview,
    ReconciliationRequired,
    Completed,
    Blocked,
    Cancelled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImpactDirection {
    Debit,
    Credit,
    Charge,
    Neutral,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonetaryImpact {
    /// Amount in minor currency units (e.g. cents) to avoid float drift.
    pub amount_minor: i64,
    pub currency: String,
    pub direction: ImpactDirection,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StockImpact {
    pub product_id: u64,
    pub warehouse_id: u64,
    pub quantity_delta: f64,
    pub unit: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequiredPermission {
    pub resource: String,
    pub action: String,
}

impl RequiredPermission {
    pub fn new(resource: impl Into<String>, action: impl Into<String>) -> Self {
        Self {
            resource: resource.into(),
            action: action.into(),
        }
    }

    pub fn key(&self) -> String {
        format!("{}:{}", self.resource, self.action)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordSummary {
    pub entity_type: String,
    pub record_id: u64,
    pub label: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetConstraint {
    pub budget_key: String,
    pub limit_minor: i64,
    pub committed_minor: i64,
    pub currency: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub escalation_role: Option<String>,
}

impl BudgetConstraint {
    /// Returns true if committing `additional_minor` would exceed the budget limit.
    pub fn exceeds_with(&self, additional_minor: i64) -> bool {
        self.committed_minor
            .checked_add(additional_minor)
            .map_or(true, |projected| projected > self.limit_minor)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepEstimate {
    pub affected_record_count: u32,
    #[serde(default)]
    pub affected_records: Vec<RecordSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub monetary_impact: Option<MonetaryImpact>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stock_impact: Option<StockImpact>,
    #[serde(default)]
    pub required_permissions: Vec<RequiredPermission>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub budget_constraint: Option<BudgetConstraint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimated_ai_units: Option<u64>,
    #[serde(default)]
    pub price_snapshot_versions: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopedCandidate {
    pub candidate_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub entity_type: String,
    pub record_id: u64,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reference: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisambiguationPrompt {
    pub prompt_key: String,
    pub field_name: String,
    pub prompt: String,
    pub entity_type: String,
    pub candidates: Vec<ScopedCandidate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selected_candidate_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalSnapshot {
    pub approved_by: String,
    pub approved_at_micros: i64,
    pub approval_fingerprint: String,
    pub record_versions: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quoted_amount_minor: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quoted_currency: Option<String>,
    #[serde(default)]
    pub price_snapshot_versions: Vec<String>,
    pub permissions_fingerprint: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub escalation_approved_by: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthoritativeRecordLink {
    pub module: String,
    pub entity_type: String,
    pub record_id: u64,
    pub company_id: u64,
    pub label: String,
    pub href: String,
}

impl AuthoritativeRecordLink {
    pub fn new(
        module: impl Into<String>,
        entity_type: impl Into<String>,
        record_id: u64,
        company_id: u64,
        label: impl Into<String>,
    ) -> Self {
        let module = module.into();
        let entity_type = entity_type.into();
        let href = authoritative_record_href(&module, &entity_type, record_id);
        Self {
            module,
            entity_type,
            record_id,
            company_id,
            label: label.into(),
            href,
        }
    }
}

/// Canonical ERP UI route for direct drill-through from completed plan steps.
pub fn authoritative_record_href(module: &str, entity_type: &str, record_id: u64) -> String {
    match (module, entity_type) {
        ("sales", "sale_order") => format!("/sales/orders/{record_id}"),
        ("purchasing", "purchase_order") => format!("/purchasing/orders/{record_id}"),
        ("purchasing", "purchase_requisition") => format!("/purchasing/requisitions/{record_id}"),
        ("inventory", "stock_picking") => format!("/inventory/transfers/{record_id}"),
        ("inventory", "inventory_exception") => format!("/inventory/exceptions/{record_id}"),
        ("inventory", "stock_quant") => format!("/inventory/stock/{record_id}"),
        ("inventory", "inventory_adjustment") => format!("/inventory/adjustments/{record_id}"),
        ("accounting", "account_move") => format!("/accounting/invoices/{record_id}"),
        ("accounting", "vendor_bill") => format!("/accounting/bills/{record_id}"),
        ("accounting", "account_payment") => format!("/accounting/payments/{record_id}"),
        ("expenses", "hr_expense_sheet") => format!("/expenses/sheets/{record_id}"),
        ("expenses", "hr_expense") => format!("/expenses?recordId={record_id}"),
        ("documents", "document") => format!("/documents/{record_id}"),
        ("reports", "financial_report") => format!("/reports/financial/{record_id}"),
        ("reports", "ai_agent_run") => format!("/ai-harness/runs/{record_id}"),
        _ => format!("/{module}/{entity_type}/{record_id}"),
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ReceiptOutcome {
    Verified,
    Rejected { reason: String },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepReceipt {
    pub request_key: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub plan_id: String,
    pub step_id: String,
    pub actor_identity: String,
    pub command_name: String,
    pub outcome: ReceiptOutcome,
    pub verified_at_micros: i64,
    #[serde(default)]
    pub record_links: Vec<AuthoritativeRecordLink>,
    pub summary: String,
    pub payload_hash: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewedPlanStep {
    pub step_id: String,
    pub step_index: u32,
    pub title: String,
    pub description: String,
    pub kind: StepKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub native_command: Option<String>,
    #[serde(default)]
    pub command_params: Value,
    pub status: StepStatus,
    pub estimate: StepEstimate,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disambiguation: Option<DisambiguationPrompt>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approval: Option<ApprovalSnapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub invalidation_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block_reason: Option<String>,
    pub request_key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub receipt: Option<StepReceipt>,
    #[serde(default)]
    pub record_links: Vec<AuthoritativeRecordLink>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanCheckpointLineage {
    pub sequence: u64,
    pub concurrency_version: u64,
    pub checkpoint_hash: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_checkpoint_hash: Option<String>,
    pub updated_at_micros: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancellationRecord {
    pub cancelled_by: String,
    pub cancelled_at_micros: i64,
    pub reason: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewedPlan {
    pub schema_version: u32,
    pub plan_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub run_id: u64,
    pub flow: PlanFlowKind,
    pub title: String,
    pub summary: String,
    pub actor_identity: String,
    pub status: PlanStatus,
    pub current_step_index: usize,
    pub steps: Vec<ReviewedPlanStep>,
    pub lineage: PlanCheckpointLineage,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancellation: Option<CancellationRecord>,
    pub created_at_micros: i64,
    pub updated_at_micros: i64,
}

impl ReviewedPlan {
    pub fn validate(&self) -> Result<()> {
        if self.schema_version != REVIEWED_PLAN_SCHEMA_VERSION {
            bail!(
                "unsupported reviewed plan schema version {}",
                self.schema_version
            );
        }
        if self.organization_id == 0 || self.company_id == 0 {
            bail!("reviewed plan requires nonzero organization_id and company_id");
        }
        if self.plan_id.trim().is_empty() {
            bail!("reviewed plan requires a non-empty plan_id");
        }
        if self.actor_identity.trim().is_empty() {
            bail!("reviewed plan requires a non-empty actor_identity");
        }
        if self.steps.is_empty() {
            bail!("reviewed plan must contain at least one step");
        }
        for (idx, step) in self.steps.iter().enumerate() {
            if step.step_id.trim().is_empty() {
                bail!("plan step at index {idx} has empty step_id");
            }
            if step.step_index as usize != idx {
                bail!(
                    "plan step '{}' has index {}, expected {idx}",
                    step.step_id,
                    step.step_index
                );
            }
        }
        Ok(())
    }

    pub fn current_step(&self) -> Option<&ReviewedPlanStep> {
        self.steps.get(self.current_step_index)
    }

    pub fn current_step_mut(&mut self) -> Option<&mut ReviewedPlanStep> {
        self.steps.get_mut(self.current_step_index)
    }

    pub fn all_record_links(&self) -> Vec<AuthoritativeRecordLink> {
        self.steps
            .iter()
            .flat_map(|step| step.record_links.iter().cloned())
            .collect()
    }
}

/// Deterministic, tenant-and-plan-scoped request key for one step.
/// Replaying or resuming the same step produces the exact same key so receipt
/// verification prevents duplicate writes or charges after a lost HTTP response.
pub fn step_request_key(
    organization_id: u64,
    company_id: u64,
    plan_id: &str,
    step_id: &str,
    step_index: u32,
    command_name: Option<&str>,
    command_params: &Value,
) -> Result<String> {
    if organization_id == 0 || company_id == 0 {
        bail!("step request key requires nonzero organization_id and company_id");
    }
    if plan_id.trim().is_empty() || step_id.trim().is_empty() {
        bail!("step request key requires non-empty plan_id and step_id");
    }
    let canonical = serde_json::to_vec(&json!({
        "organization_id": organization_id,
        "company_id": company_id,
        "plan_id": plan_id,
        "step_id": step_id,
        "step_index": step_index,
        "command_name": command_name,
        "command_params": command_params,
    }))
    .context("serialize step request key payload")?;
    let digest = Sha256::digest(&canonical);
    let hex: String = digest[..16].iter().map(|b| format!("{b:02x}")).collect();
    let key = format!("plan:{organization_id}:{company_id}:step:{step_index}:{hex}");
    validate_request_key(&key)?;
    Ok(key)
}

/// Deterministic SHA-256 fingerprint of a JSON-serializable payload.
pub fn canonical_sha256(value: &impl Serialize) -> Result<String> {
    let canonical = serde_json::to_value(value).context("normalize value for sha256")?;
    let bytes = serde_json::to_vec(&canonical).context("encode canonical bytes for sha256")?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

/// Deterministic fingerprint of an actor's effective permission grants for a step.
pub fn permissions_fingerprint(grants: &[RequiredPermission]) -> Result<String> {
    let mut keys: Vec<String> = grants.iter().map(RequiredPermission::key).collect();
    keys.sort();
    keys.dedup();
    canonical_sha256(&keys)
}

/// Build an immutable approval fingerprint binding the command, params, record
/// versions, quoted amount/currency, price snapshots, and permissions.
#[allow(clippy::too_many_arguments)]
pub fn approval_fingerprint(
    organization_id: u64,
    company_id: u64,
    plan_id: &str,
    step_id: &str,
    command_name: Option<&str>,
    command_params: &Value,
    record_versions: &BTreeMap<String, String>,
    quoted_amount_minor: Option<i64>,
    quoted_currency: Option<&str>,
    price_snapshot_versions: &[String],
    permissions_fp: &str,
) -> Result<String> {
    canonical_sha256(&json!({
        "organization_id": organization_id,
        "company_id": company_id,
        "plan_id": plan_id,
        "step_id": step_id,
        "command_name": command_name,
        "command_params": command_params,
        "record_versions": record_versions,
        "quoted_amount_minor": quoted_amount_minor,
        "quoted_currency": quoted_currency,
        "price_snapshot_versions": price_snapshot_versions,
        "permissions_fingerprint": permissions_fp,
    }))
}
