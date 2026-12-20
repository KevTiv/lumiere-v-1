//! Comprehensive AI-01 & AI-02 acceptance tests for persisted multi-step reviewed plans.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};

use anyhow::Result;
use async_trait::async_trait;
use chrono::Utc;

use super::types::canonical_sha256;
use super::{
    build_cash_review_plan, build_expense_review_plan, build_purchasing_plan,
    build_quote_to_payment_plan, build_stock_exception_plan, ActorPermissionChecker,
    AuthoritativeRecordLink, BudgetConstraint, CashReviewPlanInput, ExpenseReviewPlanInput,
    InMemoryReviewedPlanStore, InMemoryStepReceiptStore, LiveRecordStateReader, LiveStepSnapshot,
    PermissionCheckResult, PlanError, PlanFlowKind, PlanStatus, PurchasingPlanInput,
    QuoteToPaymentPlanInput, ReceiptOutcome, RequiredPermission, ReviewedPlan, ReviewedPlanEngine,
    ReviewedPlanStep, ScopedCandidate, StepCommandExecutor, StepDispatchOutcome,
    StepExecutionOutcome, StepReceipt, StepReceiptStore, StepStatus, StockExceptionPlanInput,
};

struct TestPermissions {
    allowed_companies: RwLock<HashSet<(String, u64, u64)>>,
    grants: RwLock<HashMap<(String, u64, u64), HashSet<String>>>,
}

impl TestPermissions {
    fn new() -> Self {
        Self {
            allowed_companies: RwLock::new(HashSet::new()),
            grants: RwLock::new(HashMap::new()),
        }
    }

    fn grant_all(&self, actor: &str, org_id: u64, company_id: u64, perms: &[(&str, &str)]) {
        if let Ok(mut companies) = self.allowed_companies.write() {
            companies.insert((actor.to_string(), org_id, company_id));
        }
        if let Ok(mut map) = self.grants.write() {
            let entry = map
                .entry((actor.to_string(), org_id, company_id))
                .or_default();
            for (resource, action) in perms {
                entry.insert(format!("{resource}:{action}"));
            }
        }
    }

    fn revoke(&self, actor: &str, org_id: u64, company_id: u64, resource: &str, action: &str) {
        if let Ok(mut map) = self.grants.write() {
            if let Some(entry) = map.get_mut(&(actor.to_string(), org_id, company_id)) {
                entry.remove(&format!("{resource}:{action}"));
            }
        }
    }
}

#[async_trait]
impl ActorPermissionChecker for TestPermissions {
    async fn check_permissions(
        &self,
        actor_identity: &str,
        organization_id: u64,
        company_id: u64,
        required: &[RequiredPermission],
    ) -> Result<PermissionCheckResult> {
        let company_ok = self
            .allowed_companies
            .read()
            .map_err(|_| anyhow::anyhow!("lock poisoned"))?
            .contains(&(actor_identity.to_string(), organization_id, company_id));
        if !company_ok {
            return Ok(PermissionCheckResult::deny_scope(format!(
                "actor '{actor_identity}' is not authorized in company {company_id}"
            )));
        }
        let map = self
            .grants
            .read()
            .map_err(|_| anyhow::anyhow!("lock poisoned"))?;
        let held = map.get(&(actor_identity.to_string(), organization_id, company_id));
        let mut missing = Vec::new();
        let mut granted = Vec::new();
        for perm in required {
            if held.is_some_and(|set| set.contains(&perm.key())) {
                granted.push(perm.clone());
            } else {
                missing.push(perm.clone());
            }
        }
        if missing.is_empty() {
            Ok(PermissionCheckResult::allow(granted))
        } else {
            Ok(PermissionCheckResult::deny_missing(
                missing,
                "actor lacks required ERP permissions for this step",
            ))
        }
    }
}

struct TestStateReader {
    snapshots: RwLock<HashMap<String, LiveStepSnapshot>>,
}

impl TestStateReader {
    fn new() -> Self {
        Self {
            snapshots: RwLock::new(HashMap::new()),
        }
    }

    fn set(&self, step_id: &str, snapshot: LiveStepSnapshot) {
        if let Ok(mut map) = self.snapshots.write() {
            map.insert(step_id.to_string(), snapshot);
        }
    }
}

#[async_trait]
impl LiveRecordStateReader for TestStateReader {
    async fn snapshot_step_state(
        &self,
        _organization_id: u64,
        _company_id: u64,
        step: &ReviewedPlanStep,
    ) -> Result<LiveStepSnapshot> {
        let map = self
            .snapshots
            .read()
            .map_err(|_| anyhow::anyhow!("lock poisoned"))?;
        Ok(map.get(&step.step_id).cloned().unwrap_or_default())
    }
}

enum MockDispatchBehavior {
    Succeed(Vec<AuthoritativeRecordLink>),
    Uncertain(String),
    Denied(String),
}

struct TestExecutor {
    dispatch_count: AtomicUsize,
    behaviors: RwLock<HashMap<String, MockDispatchBehavior>>,
}

impl TestExecutor {
    fn new() -> Self {
        Self {
            dispatch_count: AtomicUsize::new(0),
            behaviors: RwLock::new(HashMap::new()),
        }
    }

    fn count(&self) -> usize {
        self.dispatch_count.load(Ordering::SeqCst)
    }

    fn set_behavior(&self, step_id: &str, behavior: MockDispatchBehavior) {
        if let Ok(mut map) = self.behaviors.write() {
            map.insert(step_id.to_string(), behavior);
        }
    }
}

#[async_trait]
impl StepCommandExecutor for TestExecutor {
    async fn execute_step(
        &self,
        plan: &ReviewedPlan,
        step: &ReviewedPlanStep,
        actor_identity: &str,
        request_key: &str,
    ) -> Result<StepDispatchOutcome> {
        self.dispatch_count.fetch_add(1, Ordering::SeqCst);
        let map = self
            .behaviors
            .read()
            .map_err(|_| anyhow::anyhow!("lock poisoned"))?;
        match map.get(&step.step_id) {
            Some(MockDispatchBehavior::Uncertain(reason)) => Ok(StepDispatchOutcome::Uncertain {
                reason: reason.clone(),
            }),
            Some(MockDispatchBehavior::Denied(reason)) => Ok(StepDispatchOutcome::Denied {
                reason: reason.clone(),
            }),
            Some(MockDispatchBehavior::Succeed(links)) => Ok(StepDispatchOutcome::Verified(
                make_receipt(plan, step, actor_identity, request_key, links.clone()),
            )),
            None => Ok(StepDispatchOutcome::Verified(make_receipt(
                plan,
                step,
                actor_identity,
                request_key,
                Vec::new(),
            ))),
        }
    }
}

fn make_receipt(
    plan: &ReviewedPlan,
    step: &ReviewedPlanStep,
    actor_identity: &str,
    request_key: &str,
    record_links: Vec<AuthoritativeRecordLink>,
) -> StepReceipt {
    let payload_hash = canonical_sha256(&step.command_params).unwrap_or_default();
    StepReceipt {
        request_key: request_key.to_string(),
        organization_id: plan.organization_id,
        company_id: plan.company_id,
        plan_id: plan.plan_id.clone(),
        step_id: step.step_id.clone(),
        actor_identity: actor_identity.to_string(),
        command_name: step
            .native_command
            .clone()
            .unwrap_or_else(|| "noop".to_string()),
        outcome: ReceiptOutcome::Verified,
        verified_at_micros: Utc::now().timestamp_micros(),
        record_links,
        summary: format!("verified {}", step.title),
        payload_hash,
    }
}

struct TestHarness {
    plan_store: Arc<InMemoryReviewedPlanStore>,
    receipt_store: Arc<InMemoryStepReceiptStore>,
    perms: Arc<TestPermissions>,
    state_reader: Arc<TestStateReader>,
    executor: Arc<TestExecutor>,
    engine: ReviewedPlanEngine,
}

impl TestHarness {
    fn new() -> Self {
        let plan_store = Arc::new(InMemoryReviewedPlanStore::new());
        let receipt_store = Arc::new(InMemoryStepReceiptStore::new());
        let perms = Arc::new(TestPermissions::new());
        let state_reader = Arc::new(TestStateReader::new());
        let executor = Arc::new(TestExecutor::new());
        let engine = ReviewedPlanEngine::new(
            plan_store.clone(),
            receipt_store.clone(),
            perms.clone(),
            state_reader.clone(),
            executor.clone(),
        );
        Self {
            plan_store,
            receipt_store,
            perms,
            state_reader,
            executor,
            engine,
        }
    }

    fn rebuild_engine_after_restart(&self) -> ReviewedPlanEngine {
        ReviewedPlanEngine::new(
            self.plan_store.clone(),
            self.receipt_store.clone(),
            self.perms.clone(),
            self.state_reader.clone(),
            self.executor.clone(),
        )
    }
}

fn sample_cash_review_plan() -> ReviewedPlan {
    build_cash_review_plan(CashReviewPlanInput {
        plan_id: "cash-2026-02".to_string(),
        organization_id: 7,
        company_id: 12,
        run_id: 101,
        actor_identity: "user-alice".to_string(),
        reporting_date: "2026-02-28".to_string(),
        agent_id: 3,
        estimated_ai_units: 1200,
        currency: "USD".to_string(),
        price_snapshot_versions: vec!["10.1".to_string(), "11.2".to_string()],
        journal_candidates: vec![
            ScopedCandidate {
                candidate_id: "j-cash-1".to_string(),
                organization_id: 7,
                company_id: 12,
                entity_type: "account_journal".to_string(),
                record_id: 401,
                label: "Main Cash Register".to_string(),
                reference: Some("CSH1".to_string()),
                subtitle: Some("USD".to_string()),
            },
            ScopedCandidate {
                candidate_id: "j-momo-2".to_string(),
                organization_id: 7,
                company_id: 12,
                entity_type: "account_journal".to_string(),
                record_id: 402,
                label: "MTN Mobile Money".to_string(),
                reference: Some("MOMO1".to_string()),
                subtitle: Some("USD".to_string()),
            },
        ],
    })
}

fn sample_quote_to_payment_plan() -> ReviewedPlan {
    build_quote_to_payment_plan(QuoteToPaymentPlanInput {
        plan_id: "q2p-42".to_string(),
        organization_id: 7,
        company_id: 12,
        run_id: 202,
        actor_identity: "user-alice".to_string(),
        sale_order_id: Some(42),
        customer_id: Some(24),
        customer_name: "Acme Corporation".to_string(),
        product_id: 47,
        product_name: "Wireless Mouse".to_string(),
        warehouse_id: 5,
        quantity: 10.0,
        unit: "Units".to_string(),
        total_amount_minor: 100_000,
        currency: "USD".to_string(),
        journal_id: 9,
        customer_candidates: Vec::new(),
    })
}

// =========================================================================
// AI-01 Acceptance Test 1: Browser close after approval restores exact step
// =========================================================================
#[tokio::test]
async fn ai01_browser_close_after_approval_restores_persisted_step_without_duplicate_writes() {
    let h = TestHarness::new();
    h.perms.grant_all(
        "user-alice",
        7,
        12,
        &[
            ("account_journal", "read"),
            ("account_move", "read"),
            ("financial_report", "read"),
            ("finance_report_review", "execute"),
        ],
    );
    h.state_reader.set(
        "run_cash_review",
        LiveStepSnapshot {
            record_versions: BTreeMap::from([("cash_snapshot".to_string(), "v1".to_string())]),
            quoted_amount_minor: Some(1200),
            quoted_currency: Some("USD".to_string()),
            price_snapshot_versions: vec!["10.1".to_string(), "11.2".to_string()],
            budget_committed_minor: None,
        },
    );
    h.executor.set_behavior(
        "run_cash_review",
        MockDispatchBehavior::Succeed(vec![AuthoritativeRecordLink::new(
            "reports",
            "financial_report",
            77,
            12,
            "Cash Review 2026-02-28",
        )]),
    );

    let plan = h
        .engine
        .create_plan(sample_cash_review_plan())
        .await
        .expect("create cash review plan");
    assert_eq!(plan.status, PlanStatus::AwaitingDisambiguation);
    assert_eq!(plan.steps[0].step_id, "disambiguate_cash_journal");

    // Step 0: Scoped disambiguation choice
    let plan = h
        .engine
        .select_choice(
            7,
            12,
            "cash-2026-02",
            "disambiguate_cash_journal",
            "j-momo-2",
            "user-alice",
        )
        .await
        .expect("select cash journal");
    assert_eq!(plan.current_step_index, 1);
    assert_eq!(plan.steps[0].status, StepStatus::Completed);

    // Step 1: Read-only snapshot step executes without write approval
    let read_outcome = h
        .engine
        .execute_current_step(7, 12, "cash-2026-02", "user-alice")
        .await
        .expect("execute read snapshot");
    let StepExecutionOutcome::Completed { plan, .. } = read_outcome else {
        panic!("expected read snapshot step to complete");
    };
    assert_eq!(plan.current_step_index, 2);
    assert_eq!(plan.status, PlanStatus::AwaitingApproval);

    // Step 2: Explicit approval checkpoint before charge
    let approved = h
        .engine
        .approve_step(7, 12, "cash-2026-02", "run_cash_review", "user-alice", None)
        .await
        .expect("approve cash review charge");
    assert_eq!(approved.status, PlanStatus::Approved);
    assert_eq!(approved.steps[2].status, StepStatus::Approved);
    assert!(approved.steps[2].approval.is_some());

    // Simulate browser close / new gateway session by instantiating a fresh engine on the same persisted store
    let resumed_engine = h.rebuild_engine_after_restart();
    let resumed = resumed_engine
        .resume_plan(7, 12, "cash-2026-02", "user-alice")
        .await
        .expect("resume after browser close");
    assert_eq!(resumed.plan.current_step_index, 2);
    assert_eq!(resumed.plan.status, PlanStatus::Approved);
    assert_eq!(resumed.plan.steps[2].status, StepStatus::Approved);
    assert!(resumed.stale_approval_reason.is_none());
    assert_eq!(h.executor.count(), 1); // Only read snapshot ran so far; charge has not run

    // Execute approved charge once
    let exec_outcome = resumed_engine
        .execute_current_step(7, 12, "cash-2026-02", "user-alice")
        .await
        .expect("execute approved cash review");
    match exec_outcome {
        StepExecutionOutcome::Completed {
            plan,
            step_id,
            record_links,
        } => {
            assert_eq!(step_id, "run_cash_review");
            assert_eq!(plan.status, PlanStatus::Completed);
            assert_eq!(record_links.len(), 1);
            assert_eq!(record_links[0].href, "/reports/financial/77");
        }
        other => panic!("expected Completed, got {other:?}"),
    }
    assert_eq!(h.executor.count(), 2); // 1 read + 1 charge, zero duplicates
}

// =========================================================================
// AI-01 Acceptance Test 2: Lost HTTP response after execution recovers via receipt
// =========================================================================
#[tokio::test]
async fn ai01_lost_http_response_recovers_via_authoritative_receipt_without_second_write() {
    let h = TestHarness::new();
    h.perms.grant_all(
        "user-alice",
        7,
        12,
        &[
            ("sale_order", "read"),
            ("sale_order", "confirm"),
            ("stock_picking", "write"),
            ("stock_move", "write"),
        ],
    );
    h.state_reader.set(
        "confirm_sales_order",
        LiveStepSnapshot {
            record_versions: BTreeMap::from([("sale_order:42".to_string(), "rev-1".to_string())]),
            quoted_amount_minor: Some(100_000),
            quoted_currency: Some("USD".to_string()),
            ..LiveStepSnapshot::default()
        },
    );

    let _plan = h
        .engine
        .create_plan(sample_quote_to_payment_plan())
        .await
        .expect("create quote-to-payment plan");
    let approved = h
        .engine
        .approve_step(7, 12, "q2p-42", "confirm_sales_order", "user-alice", None)
        .await
        .expect("approve confirm_sales_order");

    // Simulate backend committing the write and persisting an authoritative receipt,
    // while the HTTP response back to the browser/gateway was dropped before updating the plan checkpoint.
    let step = &approved.steps[0];
    let authoritative_receipt = make_receipt(
        &approved,
        step,
        "user-alice",
        &step.request_key,
        vec![AuthoritativeRecordLink::new(
            "sales",
            "sale_order",
            42,
            12,
            "SO #42",
        )],
    );
    h.receipt_store
        .record_receipt(&authoritative_receipt)
        .await
        .expect("record backend receipt");

    // Replaying execute_current_step must inspect the receipt store and advance with ZERO executor dispatches!
    let replay = h
        .engine
        .execute_current_step(7, 12, "q2p-42", "user-alice")
        .await
        .expect("replay after lost HTTP response");
    match replay {
        StepExecutionOutcome::RecoveredFromReceipt {
            plan,
            step_id,
            receipt,
        } => {
            assert_eq!(step_id, "confirm_sales_order");
            assert_eq!(receipt.request_key, step.request_key);
            assert_eq!(plan.steps[0].status, StepStatus::Completed);
            assert_eq!(plan.steps[0].record_links[0].href, "/sales/orders/42");
            assert_eq!(plan.current_step_index, 1);
            assert_eq!(plan.steps[1].step_id, "validate_delivery");
            assert_eq!(plan.status, PlanStatus::AwaitingApproval);
        }
        other => panic!("expected RecoveredFromReceipt, got {other:?}"),
    }
    assert_eq!(
        h.executor.count(),
        0,
        "must never issue a second write when authoritative receipt already exists"
    );
}

// =========================================================================
// AI-01 Acceptance Test 3: Stale approval invalidation (price, version, permissions)
// =========================================================================
#[tokio::test]
async fn ai01_stale_approval_blocks_execution_when_price_version_or_permissions_change() {
    let h = TestHarness::new();
    h.perms.grant_all(
        "user-alice",
        7,
        12,
        &[("sale_order", "read"), ("sale_order", "confirm")],
    );
    h.state_reader.set(
        "confirm_sales_order",
        LiveStepSnapshot {
            record_versions: BTreeMap::from([("sale_order:42".to_string(), "rev-1".to_string())]),
            quoted_amount_minor: Some(100_000),
            quoted_currency: Some("USD".to_string()),
            ..LiveStepSnapshot::default()
        },
    );

    h.engine
        .create_plan(sample_quote_to_payment_plan())
        .await
        .expect("create plan");
    h.engine
        .approve_step(7, 12, "q2p-42", "confirm_sales_order", "user-alice", None)
        .await
        .expect("approve step");

    // Case A: Quoted price/amount changed since approval
    h.state_reader.set(
        "confirm_sales_order",
        LiveStepSnapshot {
            record_versions: BTreeMap::from([("sale_order:42".to_string(), "rev-1".to_string())]),
            quoted_amount_minor: Some(125_000),
            quoted_currency: Some("USD".to_string()),
            ..LiveStepSnapshot::default()
        },
    );
    let outcome = h
        .engine
        .execute_current_step(7, 12, "q2p-42", "user-alice")
        .await
        .expect("stale price check");
    match outcome {
        StepExecutionOutcome::StaleApprovalBlocked { plan, reason, .. } => {
            assert!(reason.contains("quoted amount changed"));
            assert_eq!(plan.steps[0].status, StepStatus::ApprovalInvalidated);
            assert!(plan.steps[0].approval.is_none());
            assert_eq!(plan.status, PlanStatus::AwaitingApproval);
        }
        other => panic!("expected StaleApprovalBlocked for price drift, got {other:?}"),
    }
    assert_eq!(h.executor.count(), 0);

    // Re-approve with updated price, then mutate record version
    h.engine
        .approve_step(7, 12, "q2p-42", "confirm_sales_order", "user-alice", None)
        .await
        .expect("re-approve after price change");
    h.state_reader.set(
        "confirm_sales_order",
        LiveStepSnapshot {
            record_versions: BTreeMap::from([("sale_order:42".to_string(), "rev-2".to_string())]),
            quoted_amount_minor: Some(125_000),
            quoted_currency: Some("USD".to_string()),
            ..LiveStepSnapshot::default()
        },
    );
    let outcome = h
        .engine
        .execute_current_step(7, 12, "q2p-42", "user-alice")
        .await
        .expect("stale version check");
    assert!(matches!(
        outcome,
        StepExecutionOutcome::StaleApprovalBlocked { ref reason, .. } if reason.contains("record version changed")
    ));
    assert_eq!(h.executor.count(), 0);

    // Re-approve, then revoke permission before execution
    h.engine
        .approve_step(7, 12, "q2p-42", "confirm_sales_order", "user-alice", None)
        .await
        .expect("re-approve after version change");
    h.perms.revoke("user-alice", 7, 12, "sale_order", "confirm");
    let outcome = h
        .engine
        .execute_current_step(7, 12, "q2p-42", "user-alice")
        .await
        .expect("stale permission check");
    assert!(matches!(
        outcome,
        StepExecutionOutcome::StaleApprovalBlocked { .. }
    ));
    assert_eq!(h.executor.count(), 0);
}

// =========================================================================
// AI-01 Acceptance Test 4: Cancellation prevents any subsequent step execution
// =========================================================================
#[tokio::test]
async fn ai01_cancelling_paused_or_pending_plan_prevents_subsequent_step_execution() {
    let h = TestHarness::new();
    h.perms.grant_all(
        "user-alice",
        7,
        12,
        &[("sale_order", "read"), ("sale_order", "confirm")],
    );

    h.engine
        .create_plan(sample_quote_to_payment_plan())
        .await
        .expect("create plan");
    let paused = h
        .engine
        .pause_plan(7, 12, "q2p-42", "user-alice")
        .await
        .expect("pause plan");
    assert_eq!(paused.status, PlanStatus::Paused);

    let cancelled = h
        .engine
        .cancel_plan(
            7,
            12,
            "q2p-42",
            "user-alice",
            "customer cancelled quotation",
        )
        .await
        .expect("cancel plan");
    assert_eq!(cancelled.status, PlanStatus::Cancelled);
    assert!(cancelled
        .steps
        .iter()
        .all(|s| s.status == StepStatus::Cancelled));
    assert_eq!(
        cancelled.cancellation.as_ref().map(|c| c.reason.as_str()),
        Some("customer cancelled quotation")
    );

    // Approve and execute must both fail with PlanCancelled and zero writes
    let approve_err = h
        .engine
        .approve_step(7, 12, "q2p-42", "confirm_sales_order", "user-alice", None)
        .await
        .expect_err("cannot approve cancelled plan");
    assert!(matches!(approve_err, PlanError::PlanCancelled(_)));

    let exec_err = h
        .engine
        .execute_current_step(7, 12, "q2p-42", "user-alice")
        .await
        .expect_err("cannot execute cancelled plan");
    assert!(matches!(exec_err, PlanError::PlanCancelled(_)));
    assert_eq!(h.executor.count(), 0);
}

// =========================================================================
// AI-02 Acceptance Test 1: Signed-in user & permission / cross-company enforcement
// =========================================================================
#[tokio::test]
async fn ai02_missing_permission_and_cross_company_scope_halt_with_zero_writes() {
    let h = TestHarness::new();
    // Grant read only, NOT stock_quant:update
    h.perms
        .grant_all("user-bob", 7, 12, &[("stock_quant", "read")]);

    let plan = build_stock_exception_plan(StockExceptionPlanInput {
        plan_id: "stock-exc-9".to_string(),
        organization_id: 7,
        company_id: 12,
        run_id: 303,
        actor_identity: "user-bob".to_string(),
        exception_id: 9,
        exception_type: "short_atp".to_string(),
        quant_id: 55,
        product_id: 47,
        product_name: "Wireless Mouse".to_string(),
        warehouse_id: 5,
        quantity_delta: -3.0,
        unit: "Units".to_string(),
        location_candidates: Vec::new(),
    });
    h.engine.create_plan(plan).await.expect("create stock plan");

    // Cross-company attempt fails cleanly with ScopeDenied
    let cross_company = h
        .engine
        .load_plan(7, 99, "stock-exc-9", "user-bob")
        .await
        .expect_err("cross-company load must fail");
    assert!(matches!(cross_company, PlanError::NotFound(_)));

    // Different signed-in user in same company fails with ScopeDenied
    let wrong_actor = h
        .engine
        .load_plan(7, 12, "stock-exc-9", "user-mallory")
        .await
        .expect_err("different actor must be denied");
    assert!(matches!(wrong_actor, PlanError::ScopeDenied(_)));

    // Step 0 (read-only investigation) succeeds because user-bob has stock_quant:read
    let investigate = h
        .engine
        .execute_current_step(7, 12, "stock-exc-9", "user-bob")
        .await
        .expect("investigate exception");
    assert!(matches!(
        investigate,
        StepExecutionOutcome::Completed { .. }
    ));
    assert_eq!(h.executor.count(), 1);

    // Step 1 (apply_stock_count_adjustment) requires stock_quant:update -> PermissionDenied, zero writes!
    let perm_err = h
        .engine
        .approve_step(
            7,
            12,
            "stock-exc-9",
            "apply_stock_count_adjustment",
            "user-bob",
            None,
        )
        .await
        .expect_err("missing stock_quant:update must fail");
    assert!(matches!(
        perm_err,
        PlanError::PermissionDenied { ref missing, .. } if missing.contains(&"stock_quant:update".to_string())
    ));
    assert_eq!(h.executor.count(), 1);
}

// =========================================================================
// AI-02 Acceptance Test 2: Budget limit enforcement for Purchasing & Expenses
// =========================================================================
#[tokio::test]
async fn ai02_budget_limit_blocks_over_budget_purchasing_and_expense_until_escalated() {
    let h = TestHarness::new();
    h.perms.grant_all(
        "user-carol",
        7,
        12,
        &[
            ("purchase_order", "read"),
            ("purchase_order", "write"),
            ("hr_expense_sheet", "read"),
            ("hr_expense_sheet", "update"),
            ("hr_expense_sheet", "approve"),
            ("hr_expense_sheet", "post"),
            ("account_move", "read"),
            ("account_move", "create"),
        ],
    );

    // Purchasing PO exceeding budget (committed 90_000 + order 25_000 > limit 100_000)
    let po_plan = build_purchasing_plan(PurchasingPlanInput {
        plan_id: "po-17".to_string(),
        organization_id: 7,
        company_id: 12,
        run_id: 404,
        actor_identity: "user-carol".to_string(),
        purchase_order_id: 17,
        vendor_id: Some(88),
        vendor_name: "Kigali Supplies Ltd".to_string(),
        product_id: 47,
        warehouse_id: 5,
        quantity: 25.0,
        unit: "Units".to_string(),
        order_total_minor: 25_000,
        currency: "USD".to_string(),
        vendor_bill_id: 301,
        budget_constraint: Some(BudgetConstraint {
            budget_key: "dept:ops-q1".to_string(),
            limit_minor: 100_000,
            committed_minor: 90_000,
            currency: "USD".to_string(),
            escalation_role: Some("finance_controller".to_string()),
        }),
        vendor_candidates: Vec::new(),
    });
    h.engine.create_plan(po_plan).await.expect("create PO plan");

    // Without escalation approver -> blocked with BudgetEscalationRequired
    let err = h
        .engine
        .approve_step(7, 12, "po-17", "confirm_purchase_order", "user-carol", None)
        .await
        .expect_err("over-budget PO must require escalation");
    assert!(matches!(
        err,
        PlanError::BudgetEscalationRequired {
            projected_minor: 115_000,
            limit_minor: 100_000,
            ..
        }
    ));

    // Self-escalation must also be rejected (segregation of duties)
    let self_esc = h
        .engine
        .approve_step(
            7,
            12,
            "po-17",
            "confirm_purchase_order",
            "user-carol",
            Some("user-carol"),
        )
        .await
        .expect_err("self-escalation must be rejected");
    assert!(matches!(
        self_esc,
        PlanError::BudgetEscalationRequired { .. }
    ));
    assert_eq!(h.executor.count(), 0);

    // Distinct escalation approver succeeds
    let approved = h
        .engine
        .approve_step(
            7,
            12,
            "po-17",
            "confirm_purchase_order",
            "user-carol",
            Some("controller-dave"),
        )
        .await
        .expect("distinct escalation approver allows approval");
    assert_eq!(
        approved.steps[0]
            .approval
            .as_ref()
            .and_then(|a| a.escalation_approved_by.as_deref()),
        Some("controller-dave")
    );

    // Expense review flow over-budget check on approve_expense_sheet step
    let exp_plan = build_expense_review_plan(ExpenseReviewPlanInput {
        plan_id: "exp-12".to_string(),
        organization_id: 7,
        company_id: 12,
        run_id: 405,
        actor_identity: "user-carol".to_string(),
        expense_sheet_id: 12,
        employee_name: "Jean Paul".to_string(),
        total_amount_minor: 60_000,
        currency: "USD".to_string(),
        journal_id: 4,
        payable_account_id: 200,
        expense_account_id: 500,
        liquidity_account_id: 101,
        accounting_date: "2026-02-28".to_string(),
        budget_constraint: Some(BudgetConstraint {
            budget_key: "travel-q1".to_string(),
            limit_minor: 50_000,
            committed_minor: 0,
            currency: "USD".to_string(),
            escalation_role: Some("cfo".to_string()),
        }),
    });
    h.engine
        .create_plan(exp_plan)
        .await
        .expect("create expense plan");
    // Step 0: submit_expense_sheet (no budget constraint on submit)
    h.engine
        .approve_step(7, 12, "exp-12", "submit_expense_sheet", "user-carol", None)
        .await
        .expect("approve submit");
    h.engine
        .execute_current_step(7, 12, "exp-12", "user-carol")
        .await
        .expect("execute submit");
    // Step 1: read-only budget check
    h.engine
        .execute_current_step(7, 12, "exp-12", "user-carol")
        .await
        .expect("execute budget check");
    // Step 2: approve_expense_sheet blocks without escalation
    let exp_err = h
        .engine
        .approve_step(7, 12, "exp-12", "approve_expense_sheet", "user-carol", None)
        .await
        .expect_err("over-budget expense approval must require escalation");
    assert!(matches!(
        exp_err,
        PlanError::BudgetEscalationRequired { .. }
    ));
}

// =========================================================================
// AI-02 Acceptance Test 3: Uncertain side effect stays in reconciliation_required
// =========================================================================
#[tokio::test]
async fn ai02_uncertain_side_effect_holds_in_reconciliation_required_until_receipt_resolves() {
    let h = TestHarness::new();
    h.perms.grant_all(
        "user-alice",
        7,
        12,
        &[
            ("purchase_order", "read"),
            ("purchase_order", "write"),
            ("stock_picking", "write"),
            ("stock_move", "write"),
            ("account_move", "read"),
            ("account_move", "write"),
            ("account_move_line", "read"),
        ],
    );
    h.executor.set_behavior(
        "confirm_purchase_order",
        MockDispatchBehavior::Uncertain(
            "upstream gateway timeout after dispatching confirm_purchase_order".to_string(),
        ),
    );

    let po_plan = build_purchasing_plan(PurchasingPlanInput {
        plan_id: "po-uncertain".to_string(),
        organization_id: 7,
        company_id: 12,
        run_id: 505,
        actor_identity: "user-alice".to_string(),
        purchase_order_id: 18,
        vendor_id: Some(88),
        vendor_name: "Kigali Supplies Ltd".to_string(),
        product_id: 47,
        warehouse_id: 5,
        quantity: 5.0,
        unit: "Units".to_string(),
        order_total_minor: 15_000,
        currency: "USD".to_string(),
        vendor_bill_id: 302,
        budget_constraint: None,
        vendor_candidates: Vec::new(),
    });
    let created = h.engine.create_plan(po_plan).await.expect("create plan");
    h.engine
        .approve_step(
            7,
            12,
            "po-uncertain",
            "confirm_purchase_order",
            "user-alice",
            None,
        )
        .await
        .expect("approve step");

    // First execute returns Uncertain -> ReconciliationRequired
    let uncertain = h
        .engine
        .execute_current_step(7, 12, "po-uncertain", "user-alice")
        .await
        .expect("uncertain dispatch");
    match uncertain {
        StepExecutionOutcome::ReconciliationRequired { plan, reason, .. } => {
            assert!(reason.contains("timeout"));
            assert_eq!(plan.status, PlanStatus::ReconciliationRequired);
            assert_eq!(plan.steps[0].status, StepStatus::ReconciliationRequired);
        }
        other => panic!("expected ReconciliationRequired, got {other:?}"),
    }
    assert_eq!(h.executor.count(), 1);

    // Calling execute_current_step or reconcile_step again while no receipt exists
    // MUST NOT blindly re-execute the write!
    let retry = h
        .engine
        .execute_current_step(7, 12, "po-uncertain", "user-alice")
        .await
        .expect("re-attempt while uncertain");
    assert!(matches!(
        retry,
        StepExecutionOutcome::ReconciliationRequired { .. }
    ));
    assert_eq!(
        h.executor.count(),
        1,
        "engine must never blindly re-execute an uncertain write"
    );

    // Once the authoritative receipt arrives in the receipt store, reconcile_step resolves and advances!
    let receipt = make_receipt(
        &created,
        &created.steps[0],
        "user-alice",
        &created.steps[0].request_key,
        vec![AuthoritativeRecordLink::new(
            "purchasing",
            "purchase_order",
            18,
            12,
            "PO #18",
        )],
    );
    h.receipt_store
        .record_receipt(&receipt)
        .await
        .expect("record delayed authoritative receipt");

    let resolved = h
        .engine
        .reconcile_step(
            7,
            12,
            "po-uncertain",
            "confirm_purchase_order",
            "user-alice",
        )
        .await
        .expect("reconcile with verified receipt");
    match resolved {
        StepExecutionOutcome::RecoveredFromReceipt { plan, .. } => {
            assert_eq!(plan.steps[0].status, StepStatus::Completed);
            assert_eq!(plan.steps[0].record_links[0].href, "/purchasing/orders/18");
            assert_eq!(plan.current_step_index, 1);
            assert_eq!(plan.status, PlanStatus::AwaitingApproval);
        }
        other => panic!("expected RecoveredFromReceipt, got {other:?}"),
    }
    assert_eq!(h.executor.count(), 1);
}

// =========================================================================
// AI-02 Acceptance Test 4: Direct authoritative record links across all flows
// =========================================================================
#[tokio::test]
async fn ai02_completed_steps_record_exact_authoritative_record_links() {
    let h = TestHarness::new();
    h.perms.grant_all(
        "user-alice",
        7,
        12,
        &[
            ("stock_quant", "read"),
            ("stock_quant", "update"),
            ("stock_location", "read"),
        ],
    );
    h.executor.set_behavior(
        "investigate_stock_exception",
        MockDispatchBehavior::Succeed(vec![AuthoritativeRecordLink::new(
            "inventory",
            "inventory_exception",
            9,
            12,
            "Exception #9",
        )]),
    );
    h.executor.set_behavior(
        "apply_stock_count_adjustment",
        MockDispatchBehavior::Succeed(vec![AuthoritativeRecordLink::new(
            "inventory",
            "inventory_adjustment",
            801,
            12,
            "Count Adjustment #801",
        )]),
    );
    h.executor.set_behavior(
        "resolve_inventory_exception",
        MockDispatchBehavior::Succeed(vec![AuthoritativeRecordLink::new(
            "inventory",
            "inventory_exception",
            9,
            12,
            "Resolved Exception #9",
        )]),
    );

    let plan = build_stock_exception_plan(StockExceptionPlanInput {
        plan_id: "stock-full-9".to_string(),
        organization_id: 7,
        company_id: 12,
        run_id: 606,
        actor_identity: "user-alice".to_string(),
        exception_id: 9,
        exception_type: "short_atp".to_string(),
        quant_id: 55,
        product_id: 47,
        product_name: "Wireless Mouse".to_string(),
        warehouse_id: 5,
        quantity_delta: 4.0,
        unit: "Units".to_string(),
        location_candidates: vec![
            ScopedCandidate {
                candidate_id: "loc-a".to_string(),
                organization_id: 7,
                company_id: 12,
                entity_type: "stock_location".to_string(),
                record_id: 31,
                label: "WH-East / Shelf A".to_string(),
                reference: Some("WH-E-A".to_string()),
                subtitle: None,
            },
            ScopedCandidate {
                candidate_id: "loc-wrong-co".to_string(),
                organization_id: 7,
                company_id: 99,
                entity_type: "stock_location".to_string(),
                record_id: 32,
                label: "Other Company Shelf".to_string(),
                reference: Some("WH-X".to_string()),
                subtitle: None,
            },
        ],
    });
    assert_eq!(plan.flow, PlanFlowKind::StockException);
    h.engine.create_plan(plan).await.expect("create stock plan");

    // Cross-company candidate selection must be rejected!
    let cross_co = h
        .engine
        .select_choice(
            7,
            12,
            "stock-full-9",
            "disambiguate_stock_location",
            "loc-wrong-co",
            "user-alice",
        )
        .await
        .expect_err("cross-company candidate must be rejected");
    assert!(matches!(cross_co, PlanError::ScopeDenied(_)));

    // Company-scoped candidate succeeds
    h.engine
        .select_choice(
            7,
            12,
            "stock-full-9",
            "disambiguate_stock_location",
            "loc-a",
            "user-alice",
        )
        .await
        .expect("select valid location");

    // Investigate (read)
    h.engine
        .execute_current_step(7, 12, "stock-full-9", "user-alice")
        .await
        .expect("investigate");

    // Approve + execute adjustment
    h.engine
        .approve_step(
            7,
            12,
            "stock-full-9",
            "apply_stock_count_adjustment",
            "user-alice",
            None,
        )
        .await
        .expect("approve adjustment");
    h.engine
        .execute_current_step(7, 12, "stock-full-9", "user-alice")
        .await
        .expect("execute adjustment");

    // Approve + execute resolution
    h.engine
        .approve_step(
            7,
            12,
            "stock-full-9",
            "resolve_inventory_exception",
            "user-alice",
            None,
        )
        .await
        .expect("approve resolve");
    let final_outcome = h
        .engine
        .execute_current_step(7, 12, "stock-full-9", "user-alice")
        .await
        .expect("execute resolve");

    let StepExecutionOutcome::Completed { plan, .. } = final_outcome else {
        panic!("expected Completed");
    };
    assert_eq!(plan.status, PlanStatus::Completed);
    let links = plan.all_record_links();
    assert_eq!(links.len(), 3);
    assert_eq!(links[0].module, "inventory");
    assert_eq!(links[0].entity_type, "inventory_exception");
    assert_eq!(links[0].record_id, 9);
    assert_eq!(links[0].company_id, 12);
    assert_eq!(links[0].href, "/inventory/exceptions/9");
    assert_eq!(links[1].href, "/inventory/adjustments/801");
    assert_eq!(links[2].href, "/inventory/exceptions/9");
}

#[tokio::test]
async fn ai01_quote_to_payment_end_to_end_records_links_and_distinct_request_keys() {
    let h = TestHarness::new();
    h.perms.grant_all(
        "user-alice",
        7,
        12,
        &[
            ("sale_order", "read"),
            ("sale_order", "confirm"),
            ("stock_picking", "write"),
            ("stock_move", "write"),
            ("account_move", "create"),
            ("account_move", "write"),
            ("payment", "create"),
            ("payment", "post"),
            ("payment", "reconcile"),
        ],
    );
    h.executor.set_behavior(
        "confirm_sales_order",
        MockDispatchBehavior::Succeed(vec![AuthoritativeRecordLink::new(
            "sales",
            "sale_order",
            42,
            12,
            "SO #42",
        )]),
    );
    h.executor.set_behavior(
        "validate_delivery",
        MockDispatchBehavior::Succeed(vec![AuthoritativeRecordLink::new(
            "inventory",
            "stock_picking",
            500,
            12,
            "OUT/500",
        )]),
    );
    h.executor.set_behavior(
        "create_and_post_invoice",
        MockDispatchBehavior::Succeed(vec![AuthoritativeRecordLink::new(
            "accounting",
            "account_move",
            600,
            12,
            "INV/600",
        )]),
    );
    h.executor.set_behavior(
        "record_and_reconcile_payment",
        MockDispatchBehavior::Succeed(vec![AuthoritativeRecordLink::new(
            "accounting",
            "account_payment",
            700,
            12,
            "PAY/700",
        )]),
    );

    let created = h
        .engine
        .create_plan(sample_quote_to_payment_plan())
        .await
        .expect("create q2p plan");
    let unique_keys: HashSet<&str> = created
        .steps
        .iter()
        .map(|s| s.request_key.as_str())
        .collect();
    assert_eq!(unique_keys.len(), 4);

    for step_id in [
        "confirm_sales_order",
        "validate_delivery",
        "create_and_post_invoice",
        "record_and_reconcile_payment",
    ] {
        h.engine
            .approve_step(7, 12, "q2p-42", step_id, "user-alice", None)
            .await
            .expect("approve q2p step");
        let result = h
            .engine
            .execute_current_step(7, 12, "q2p-42", "user-alice")
            .await
            .expect("execute q2p step");
        assert!(matches!(result, StepExecutionOutcome::Completed { .. }));
    }

    let final_plan = h
        .engine
        .load_plan(7, 12, "q2p-42", "user-alice")
        .await
        .expect("load completed plan");
    assert_eq!(final_plan.status, PlanStatus::Completed);
    let hrefs: Vec<String> = final_plan
        .all_record_links()
        .into_iter()
        .map(|l| l.href)
        .collect();
    assert_eq!(
        hrefs,
        vec![
            "/sales/orders/42",
            "/inventory/transfers/500",
            "/accounting/invoices/600",
            "/accounting/payments/700",
        ]
    );
}

#[tokio::test]
async fn persistence_rejects_stale_optimistic_concurrency_version() {
    use super::persistence::ReviewedPlanStore;

    let store = InMemoryReviewedPlanStore::new();
    let v1 = store
        .save(&sample_quote_to_payment_plan())
        .await
        .expect("save v1");
    assert_eq!(v1.lineage.concurrency_version, 1);

    let v2 = store.save(&v1).await.expect("save v2");
    assert_eq!(v2.lineage.concurrency_version, 2);
    assert_eq!(
        v2.lineage.parent_checkpoint_hash.as_deref(),
        Some(v1.lineage.checkpoint_hash.as_str())
    );

    // Re-saving stale v1 must fail with an optimistic concurrency conflict
    let conflict = store.save(&v1).await.expect_err("stale save must fail");
    assert!(conflict
        .to_string()
        .contains("optimistic concurrency conflict"));
}
