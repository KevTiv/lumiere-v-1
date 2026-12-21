//! Durable persistence for reviewed multi-step plans and authoritative step receipts.
//!
//! Uses the existing `record_ai_program_checkpoint` reducer and `ai_intelligence_event`
//! table (`event_kind = 'program_checkpoint'`) with zero SpacetimeDB schema or reducer
//! signature changes, alongside an in-memory store for deterministic testing.

use std::collections::HashMap;
use std::sync::RwLock;

use anyhow::{bail, Context, Result};
use async_trait::async_trait;
use chrono::Utc;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use stdb_client::{ReducerCall, StdbClient};

use super::types::{canonical_sha256, ReviewedPlan, StepReceipt, REVIEWED_PLAN_SCHEMA_VERSION};

const PLAN_REF_PREFIX: &str = "reviewed_plan:";
const RECEIPT_REF_PREFIX: &str = "reviewed_plan_receipt:";

#[async_trait]
pub trait ReviewedPlanStore: Send + Sync {
    async fn load(
        &self,
        organization_id: u64,
        company_id: u64,
        plan_id: &str,
    ) -> Result<Option<ReviewedPlan>>;

    async fn save(&self, plan: &ReviewedPlan) -> Result<ReviewedPlan>;

    async fn list_for_actor(
        &self,
        organization_id: u64,
        company_id: u64,
        actor_identity: &str,
    ) -> Result<Vec<ReviewedPlan>>;
}

#[async_trait]
pub trait StepReceiptStore: Send + Sync {
    async fn lookup_receipt(
        &self,
        organization_id: u64,
        company_id: u64,
        request_key: &str,
    ) -> Result<Option<StepReceipt>>;

    async fn record_receipt(&self, receipt: &StepReceipt) -> Result<()>;
}

/// Prepare a plan's checkpoint lineage prior to persistence, enforcing monotonic
/// optimistic concurrency versions and parent-hash chaining.
pub(crate) fn prepare_plan_for_save(
    plan: &ReviewedPlan,
    previous: Option<&ReviewedPlan>,
) -> Result<(ReviewedPlan, String, String)> {
    plan.validate()?;
    if let Some(prev) = previous {
        if prev.organization_id != plan.organization_id || prev.company_id != plan.company_id {
            bail!("reviewed plan tenant scope mismatch during save");
        }
        if prev.lineage.concurrency_version != plan.lineage.concurrency_version {
            bail!(
                "reviewed plan optimistic concurrency conflict: expected version {}, current is {}",
                plan.lineage.concurrency_version,
                prev.lineage.concurrency_version
            );
        }
    }

    let mut next = plan.clone();
    let now_micros = Utc::now().timestamp_micros();
    let next_seq = previous.map_or(1, |prev| prev.lineage.sequence.saturating_add(1));
    next.lineage.sequence = next_seq;
    next.lineage.concurrency_version = next_seq;
    next.lineage.parent_checkpoint_hash = previous.map(|prev| prev.lineage.checkpoint_hash.clone());
    next.lineage.updated_at_micros = now_micros;
    next.updated_at_micros = now_micros;
    next.lineage.checkpoint_hash = String::new();

    let payload_hash = canonical_sha256(&next)?;
    next.lineage.checkpoint_hash = payload_hash.clone();

    let encoded = serde_json::to_string(&next).context("serialize reviewed plan")?;
    let wire_hash = format!("{:x}", Sha256::digest(encoded.as_bytes()));
    Ok((next, encoded, wire_hash))
}

/// In-memory plan store with tenant isolation and optimistic concurrency checks.
/// Locks are acquired only for synchronous map operations and never held across `.await`.
#[derive(Default)]
pub struct InMemoryReviewedPlanStore {
    plans: RwLock<HashMap<(u64, u64, String), ReviewedPlan>>,
}

impl InMemoryReviewedPlanStore {
    pub fn new() -> Self {
        Self::default()
    }
}

#[async_trait]
impl ReviewedPlanStore for InMemoryReviewedPlanStore {
    async fn load(
        &self,
        organization_id: u64,
        company_id: u64,
        plan_id: &str,
    ) -> Result<Option<ReviewedPlan>> {
        let guard = self
            .plans
            .read()
            .map_err(|_| anyhow::anyhow!("in-memory reviewed plan store lock poisoned"))?;
        Ok(guard
            .get(&(organization_id, company_id, plan_id.to_string()))
            .cloned())
    }

    async fn save(&self, plan: &ReviewedPlan) -> Result<ReviewedPlan> {
        let mut guard = self
            .plans
            .write()
            .map_err(|_| anyhow::anyhow!("in-memory reviewed plan store lock poisoned"))?;
        let key = (plan.organization_id, plan.company_id, plan.plan_id.clone());
        let previous = guard.get(&key);
        let (next, _, _) = prepare_plan_for_save(plan, previous)?;
        guard.insert(key, next.clone());
        Ok(next)
    }

    async fn list_for_actor(
        &self,
        organization_id: u64,
        company_id: u64,
        actor_identity: &str,
    ) -> Result<Vec<ReviewedPlan>> {
        let guard = self
            .plans
            .read()
            .map_err(|_| anyhow::anyhow!("in-memory reviewed plan store lock poisoned"))?;
        let mut matching: Vec<ReviewedPlan> = guard
            .values()
            .filter(|plan| {
                plan.organization_id == organization_id
                    && plan.company_id == company_id
                    && plan.actor_identity == actor_identity
            })
            .cloned()
            .collect();
        matching.sort_by(|lhs, rhs| rhs.updated_at_micros.cmp(&lhs.updated_at_micros));
        Ok(matching)
    }
}

/// In-memory authoritative receipt store for deterministic testing and recovery verification.
#[derive(Default)]
pub struct InMemoryStepReceiptStore {
    receipts: RwLock<HashMap<(u64, u64, String), StepReceipt>>,
}

impl InMemoryStepReceiptStore {
    pub fn new() -> Self {
        Self::default()
    }
}

#[async_trait]
impl StepReceiptStore for InMemoryStepReceiptStore {
    async fn lookup_receipt(
        &self,
        organization_id: u64,
        company_id: u64,
        request_key: &str,
    ) -> Result<Option<StepReceipt>> {
        let guard = self
            .receipts
            .read()
            .map_err(|_| anyhow::anyhow!("in-memory receipt store lock poisoned"))?;
        Ok(guard
            .get(&(organization_id, company_id, request_key.to_string()))
            .cloned())
    }

    async fn record_receipt(&self, receipt: &StepReceipt) -> Result<()> {
        let mut guard = self
            .receipts
            .write()
            .map_err(|_| anyhow::anyhow!("in-memory receipt store lock poisoned"))?;
        let key = (
            receipt.organization_id,
            receipt.company_id,
            receipt.request_key.clone(),
        );
        if let Some(existing) = guard.get(&key) {
            if existing.payload_hash != receipt.payload_hash {
                bail!(
                    "conflicting receipt already recorded for request_key '{}'",
                    receipt.request_key
                );
            }
            return Ok(());
        }
        guard.insert(key, receipt.clone());
        Ok(())
    }
}

/// SpacetimeDB-backed store reusing the existing `record_ai_program_checkpoint`
/// reducer and `ai_intelligence_event` table (`event_kind = 'program_checkpoint'`).
pub struct StdbReviewedPlanStore<'a> {
    pub writer: &'a StdbClient,
    pub reader: &'a StdbClient,
}

fn latest_row_by_id(rows: Vec<Value>) -> Option<Value> {
    rows.into_iter().max_by_key(|row| {
        row.get("id")
            .and_then(|value| value.as_u64().or_else(|| value.as_str()?.parse().ok()))
            .unwrap_or_default()
    })
}

fn row_profile_ref(row: &Value) -> Option<&str> {
    row.get("shadowProfileRef")
        .or_else(|| row.get("shadow_profile_ref"))
        .and_then(Value::as_str)
}

fn decode_verified_row<T: serde::de::DeserializeOwned>(row: &Value) -> Result<T> {
    let raw = row
        .get("outputJson")
        .or_else(|| row.get("output_json"))
        .and_then(Value::as_str)
        .context("checkpoint output_json missing")?;
    let stored_hash = row
        .get("requestHash")
        .or_else(|| row.get("request_hash"))
        .and_then(Value::as_str)
        .context("checkpoint request_hash missing")?;
    let actual_hash = format!("{:x}", Sha256::digest(raw.as_bytes()));
    if stored_hash != actual_hash {
        bail!("persisted reviewed plan payload hash mismatch");
    }
    serde_json::from_str(raw).context("decode persisted reviewed plan payload")
}

#[async_trait]
impl ReviewedPlanStore for StdbReviewedPlanStore<'_> {
    async fn load(
        &self,
        organization_id: u64,
        company_id: u64,
        plan_id: &str,
    ) -> Result<Option<ReviewedPlan>> {
        let profile_ref = format!("{PLAN_REF_PREFIX}{plan_id}");
        let rows = self
            .reader
            .query_sql(&format!(
                "SELECT * FROM ai_intelligence_event WHERE organization_id = {organization_id} \
                 AND company_id = {company_id} AND event_kind = 'program_checkpoint'"
            ))
            .await
            .context("load reviewed plan checkpoints from SpacetimeDB")?;
        let matching: Vec<Value> = rows
            .into_iter()
            .filter(|row| row_profile_ref(row) == Some(profile_ref.as_str()))
            .collect();
        let Some(latest) = latest_row_by_id(matching) else {
            return Ok(None);
        };
        let plan: ReviewedPlan = decode_verified_row(&latest)?;
        if plan.schema_version != REVIEWED_PLAN_SCHEMA_VERSION
            || plan.organization_id != organization_id
            || plan.company_id != company_id
            || plan.plan_id != plan_id
        {
            bail!("persisted reviewed plan identity does not match requested scope");
        }
        plan.validate()?;
        Ok(Some(plan))
    }

    async fn save(&self, plan: &ReviewedPlan) -> Result<ReviewedPlan> {
        let previous = self
            .load(plan.organization_id, plan.company_id, &plan.plan_id)
            .await?;
        let (next, encoded, wire_hash) = prepare_plan_for_save(plan, previous.as_ref())?;
        let profile_ref = format!("{PLAN_REF_PREFIX}{}", next.plan_id);
        let graph_hash = canonical_sha256(&json!({
            "flow": next.flow.label(),
            "step_ids": next.steps.iter().map(|s| s.step_id.as_str()).collect::<Vec<_>>(),
        }))?;
        self.writer
            .call_reducer(ReducerCall::from_name(
                "record_ai_program_checkpoint",
                json!([
                    next.organization_id,
                    next.company_id,
                    next.run_id,
                    {
                        "program_ref": profile_ref,
                        "graph_hash": graph_hash,
                        "checkpoint_hash": wire_hash,
                        "checkpoint_json": encoded,
                        "status": next.status.as_checkpoint_status(),
                    }
                ]),
            ))
            .await
            .context("persist reviewed plan checkpoint to SpacetimeDB")?;
        Ok(next)
    }

    async fn list_for_actor(
        &self,
        organization_id: u64,
        company_id: u64,
        actor_identity: &str,
    ) -> Result<Vec<ReviewedPlan>> {
        let rows = self
            .reader
            .query_sql(&format!(
                "SELECT * FROM ai_intelligence_event WHERE organization_id = {organization_id} \
                 AND company_id = {company_id} AND event_kind = 'program_checkpoint'"
            ))
            .await
            .context("list reviewed plans from SpacetimeDB")?;
        let mut latest_by_ref: HashMap<String, Value> = HashMap::new();
        for row in rows {
            let Some(profile_ref) = row_profile_ref(&row).map(ToString::to_string) else {
                continue;
            };
            if !profile_ref.starts_with(PLAN_REF_PREFIX) {
                continue;
            }
            let row_id = row
                .get("id")
                .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()))
                .unwrap_or_default();
            let replace = latest_by_ref
                .get(&profile_ref)
                .and_then(|existing| {
                    existing
                        .get("id")
                        .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()))
                })
                .map_or(true, |prev_id| row_id >= prev_id);
            if replace {
                latest_by_ref.insert(profile_ref, row);
            }
        }
        let mut plans = Vec::new();
        for row in latest_by_ref.into_values() {
            if let Ok(plan) = decode_verified_row::<ReviewedPlan>(&row) {
                if plan.organization_id == organization_id
                    && plan.company_id == company_id
                    && plan.actor_identity == actor_identity
                {
                    plans.push(plan);
                }
            }
        }
        plans.sort_by(|lhs, rhs| rhs.updated_at_micros.cmp(&lhs.updated_at_micros));
        Ok(plans)
    }
}

#[async_trait]
impl StepReceiptStore for StdbReviewedPlanStore<'_> {
    async fn lookup_receipt(
        &self,
        organization_id: u64,
        company_id: u64,
        request_key: &str,
    ) -> Result<Option<StepReceipt>> {
        let profile_ref = format!("{RECEIPT_REF_PREFIX}{request_key}");
        let rows = self
            .reader
            .query_sql(&format!(
                "SELECT * FROM ai_intelligence_event WHERE organization_id = {organization_id} \
                 AND company_id = {company_id} AND event_kind = 'program_checkpoint'"
            ))
            .await
            .context("lookup reviewed plan step receipt from SpacetimeDB")?;
        let matching: Vec<Value> = rows
            .into_iter()
            .filter(|row| row_profile_ref(row) == Some(profile_ref.as_str()))
            .collect();
        let Some(latest) = latest_row_by_id(matching) else {
            return Ok(None);
        };
        let receipt: StepReceipt = decode_verified_row(&latest)?;
        if receipt.organization_id != organization_id
            || receipt.company_id != company_id
            || receipt.request_key != request_key
        {
            bail!("persisted step receipt identity mismatch");
        }
        Ok(Some(receipt))
    }

    async fn record_receipt(&self, receipt: &StepReceipt) -> Result<()> {
        let encoded = serde_json::to_string(receipt).context("serialize step receipt")?;
        let wire_hash = format!("{:x}", Sha256::digest(encoded.as_bytes()));
        let profile_ref = format!("{RECEIPT_REF_PREFIX}{}", receipt.request_key);
        let run_id = receipt
            .plan_id
            .rsplit(':')
            .next()
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(1)
            .max(1);
        self.writer
            .call_reducer(ReducerCall::from_name(
                "record_ai_program_checkpoint",
                json!([
                    receipt.organization_id,
                    receipt.company_id,
                    run_id,
                    {
                        "program_ref": profile_ref,
                        "graph_hash": receipt.payload_hash,
                        "checkpoint_hash": wire_hash,
                        "checkpoint_json": encoded,
                        "status": "receipt_verified",
                    }
                ]),
            ))
            .await
            .context("persist reviewed plan step receipt to SpacetimeDB")
    }
}
