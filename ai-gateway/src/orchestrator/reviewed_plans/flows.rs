//! Typed multi-step flow builders for AI-01 and AI-02.
//!
//! AI-01:
//! - Cash Review (`cash_review`)
//! - Quote-to-Payment (`quote_to_payment`)
//!
//! AI-02:
//! - Purchasing (`purchasing`: requisition/PO -> receipt -> vendor bill 3-way match)
//! - Stock Exception (`stock_exception`: investigate -> adjustment/count review -> resolve)
//! - Expense Review (`expense_review`: submit/verify -> budget check -> approve -> post/reimburse)
//!
//! Every write/charge step specifies explicit estimates, required native ERP permissions,
//! native command name, and company-scoped disambiguation when candidate names are ambiguous.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::types::{
    BudgetConstraint, DisambiguationPrompt, ImpactDirection, MonetaryImpact, PlanCheckpointLineage,
    PlanFlowKind, PlanStatus, RecordSummary, RequiredPermission, ReviewedPlan, ReviewedPlanStep,
    ScopedCandidate, StepEstimate, StepKind, StepStatus, REVIEWED_PLAN_SCHEMA_VERSION,
};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CashReviewPlanInput {
    pub plan_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub run_id: u64,
    pub actor_identity: String,
    pub reporting_date: String,
    pub agent_id: u64,
    pub estimated_ai_units: u64,
    pub currency: String,
    pub price_snapshot_versions: Vec<String>,
    #[serde(default)]
    pub journal_candidates: Vec<ScopedCandidate>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteToPaymentPlanInput {
    pub plan_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub run_id: u64,
    pub actor_identity: String,
    pub sale_order_id: Option<u64>,
    pub customer_id: Option<u64>,
    pub customer_name: String,
    pub product_id: u64,
    pub product_name: String,
    pub warehouse_id: u64,
    pub quantity: f64,
    pub unit: String,
    pub total_amount_minor: i64,
    pub currency: String,
    pub journal_id: u64,
    #[serde(default)]
    pub customer_candidates: Vec<ScopedCandidate>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurchasingPlanInput {
    pub plan_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub run_id: u64,
    pub actor_identity: String,
    pub purchase_order_id: u64,
    pub vendor_id: Option<u64>,
    pub vendor_name: String,
    pub product_id: u64,
    pub warehouse_id: u64,
    pub quantity: f64,
    pub unit: String,
    pub order_total_minor: i64,
    pub currency: String,
    pub vendor_bill_id: u64,
    pub budget_constraint: Option<BudgetConstraint>,
    #[serde(default)]
    pub vendor_candidates: Vec<ScopedCandidate>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StockExceptionPlanInput {
    pub plan_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub run_id: u64,
    pub actor_identity: String,
    pub exception_id: u64,
    pub exception_type: String,
    pub quant_id: u64,
    pub product_id: u64,
    pub product_name: String,
    pub warehouse_id: u64,
    pub quantity_delta: f64,
    pub unit: String,
    #[serde(default)]
    pub location_candidates: Vec<ScopedCandidate>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpenseReviewPlanInput {
    pub plan_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub run_id: u64,
    pub actor_identity: String,
    pub expense_sheet_id: u64,
    pub employee_name: String,
    pub total_amount_minor: i64,
    pub currency: String,
    pub journal_id: u64,
    pub payable_account_id: u64,
    pub expense_account_id: u64,
    pub liquidity_account_id: u64,
    pub accounting_date: String,
    pub budget_constraint: Option<BudgetConstraint>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DocumentTriageTarget {
    VendorBill,
    EmployeeExpense,
    AttachExisting,
    ReferenceOnly,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentTriagePlanInput {
    pub plan_id: String,
    #[serde(default)]
    pub organization_id: u64,
    pub company_id: u64,
    #[serde(default)]
    pub run_id: u64,
    #[serde(default)]
    pub actor_identity: String,
    pub target: DocumentTriageTarget,
    pub document_id: u64,
    #[serde(default)]
    pub version_id: Option<u64>,
    pub file_name: String,
    #[serde(default)]
    pub source_sha256: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub primary_command: Option<String>,
    #[serde(default)]
    pub primary_params: Option<serde_json::Value>,
    #[serde(default)]
    pub primary_permissions: Vec<RequiredPermission>,
    #[serde(default)]
    pub monetary_impact: Option<MonetaryImpact>,
    #[serde(default)]
    pub link_params: Option<serde_json::Value>,
    #[serde(default)]
    pub disambiguation_candidates: Vec<ScopedCandidate>,
    #[serde(default)]
    pub disambiguation_field_name: Option<String>,
    #[serde(default)]
    pub disambiguation_entity_type: Option<String>,
    #[serde(default)]
    pub disambiguation_prompt: Option<String>,
}

fn empty_plan(
    plan_id: String,
    organization_id: u64,
    company_id: u64,
    run_id: u64,
    actor_identity: String,
    flow: PlanFlowKind,
    title: String,
    summary: String,
    steps: Vec<ReviewedPlanStep>,
) -> ReviewedPlan {
    let now = Utc::now().timestamp_micros();
    ReviewedPlan {
        schema_version: REVIEWED_PLAN_SCHEMA_VERSION,
        plan_id,
        organization_id,
        company_id,
        run_id,
        flow,
        title,
        summary,
        actor_identity,
        status: PlanStatus::Draft,
        current_step_index: 0,
        steps,
        lineage: PlanCheckpointLineage {
            sequence: 0,
            concurrency_version: 0,
            checkpoint_hash: String::new(),
            parent_checkpoint_hash: None,
            updated_at_micros: now,
        },
        cancellation: None,
        created_at_micros: now,
        updated_at_micros: now,
    }
}

fn make_step(
    step_index: u32,
    step_id: &str,
    title: impl Into<String>,
    description: impl Into<String>,
    kind: StepKind,
    native_command: Option<&str>,
    command_params: serde_json::Value,
    estimate: StepEstimate,
    disambiguation: Option<DisambiguationPrompt>,
) -> ReviewedPlanStep {
    ReviewedPlanStep {
        step_id: step_id.to_string(),
        step_index,
        title: title.into(),
        description: description.into(),
        kind,
        native_command: native_command.map(ToString::to_string),
        command_params,
        status: StepStatus::Pending,
        estimate,
        disambiguation,
        approval: None,
        invalidation_reason: None,
        block_reason: None,
        request_key: String::new(),
        receipt: None,
        record_links: Vec::new(),
    }
}

/// AI-01 Flow 1: Cash and mobile-money review plan.
pub fn build_cash_review_plan(input: CashReviewPlanInput) -> ReviewedPlan {
    let mut steps = Vec::new();

    if input.journal_candidates.len() > 1 {
        let idx = steps.len() as u32;
        steps.push(make_step(
            idx,
            "disambiguate_cash_journal",
            "Choose cash or mobile-money journal",
            "Select the exact company-scoped journal to review before estimating spend.",
            StepKind::Disambiguate,
            None,
            json!({ "reporting_date": input.reporting_date }),
            StepEstimate {
                affected_record_count: 1,
                required_permissions: vec![RequiredPermission::new("account_journal", "read")],
                ..StepEstimate::default()
            },
            Some(DisambiguationPrompt {
                prompt_key: "cash_journal".to_string(),
                field_name: "journal_id".to_string(),
                prompt: "Multiple cash or mobile-money journals match in this company. Select one:"
                    .to_string(),
                entity_type: "account_journal".to_string(),
                candidates: input.journal_candidates,
                selected_candidate_id: None,
            }),
        ));
    }

    let inspect_idx = steps.len() as u32;
    steps.push(make_step(
        inspect_idx,
        "inspect_cash_snapshot",
        "Inspect cash and mobile-money balances",
        format!(
            "Read-only snapshot of cash balances as of {} and validate spend budget.",
            input.reporting_date
        ),
        StepKind::Read,
        Some("read_cash_review_snapshot"),
        json!({
            "reporting_date": input.reporting_date,
            "agent_id": input.agent_id,
        }),
        StepEstimate {
            affected_record_count: 1,
            required_permissions: vec![
                RequiredPermission::new("account_move", "read"),
                RequiredPermission::new("financial_report", "read"),
            ],
            estimated_ai_units: Some(input.estimated_ai_units),
            price_snapshot_versions: input.price_snapshot_versions.clone(),
            ..StepEstimate::default()
        },
        None,
    ));

    let run_idx = steps.len() as u32;
    steps.push(make_step(
        run_idx,
        "run_cash_review",
        "Run governed cash review",
        format!(
            "Execute governed finance_report_review as of {} (estimated {} {} units).",
            input.reporting_date, input.estimated_ai_units, input.currency
        ),
        StepKind::Charge,
        Some("run_finance_report_review"),
        json!({
            "skill_key": "finance_report_review",
            "reporting_date": input.reporting_date,
            "agent_id": input.agent_id,
            "currency": input.currency,
        }),
        StepEstimate {
            affected_record_count: 1,
            monetary_impact: Some(MonetaryImpact {
                amount_minor: i64::try_from(input.estimated_ai_units).unwrap_or(i64::MAX),
                currency: input.currency.clone(),
                direction: ImpactDirection::Charge,
            }),
            required_permissions: vec![
                RequiredPermission::new("finance_report_review", "execute"),
                RequiredPermission::new("financial_report", "read"),
            ],
            estimated_ai_units: Some(input.estimated_ai_units),
            price_snapshot_versions: input.price_snapshot_versions,
            ..StepEstimate::default()
        },
        None,
    ));

    empty_plan(
        input.plan_id,
        input.organization_id,
        input.company_id,
        input.run_id,
        input.actor_identity,
        PlanFlowKind::CashReview,
        format!("Cash review as of {}", input.reporting_date),
        "Persisted multi-step cash and mobile-money review with spend estimate and approval checkpoint."
            .to_string(),
        steps,
    )
}

/// AI-01 Flow 2: Quote-to-Payment multi-step sales workflow.
pub fn build_quote_to_payment_plan(input: QuoteToPaymentPlanInput) -> ReviewedPlan {
    let mut steps = Vec::new();
    let order_ref_id = input.sale_order_id.unwrap_or(0);

    if input.customer_candidates.len() > 1 {
        let idx = steps.len() as u32;
        steps.push(make_step(
            idx,
            "disambiguate_customer",
            "Select company-scoped customer",
            format!("Resolve customer matching '{}'.", input.customer_name),
            StepKind::Disambiguate,
            None,
            json!({ "query": input.customer_name }),
            StepEstimate {
                affected_record_count: 1,
                required_permissions: vec![RequiredPermission::new("res_partner", "read")],
                ..StepEstimate::default()
            },
            Some(DisambiguationPrompt {
                prompt_key: "customer".to_string(),
                field_name: "partner_id".to_string(),
                prompt: format!(
                    "Multiple customers match '{}' in this company. Choose one:",
                    input.customer_name
                ),
                entity_type: "res_partner".to_string(),
                candidates: input.customer_candidates,
                selected_candidate_id: None,
            }),
        ));
    }

    let confirm_idx = steps.len() as u32;
    steps.push(make_step(
        confirm_idx,
        "confirm_sales_order",
        "Confirm sales quotation",
        format!(
            "Confirm quotation for {} ({} {} of {}).",
            input.customer_name, input.quantity, input.unit, input.product_name
        ),
        StepKind::Write,
        Some("confirm_sales_order"),
        json!({
            "order_id": order_ref_id,
            "partner_id": input.customer_id,
            "company_id": input.company_id,
            "product_id": input.product_id,
            "quantity": input.quantity,
        }),
        StepEstimate {
            affected_record_count: 1,
            affected_records: if order_ref_id > 0 {
                vec![RecordSummary {
                    entity_type: "sale_order".to_string(),
                    record_id: order_ref_id,
                    label: format!("SO #{order_ref_id}"),
                }]
            } else {
                Vec::new()
            },
            monetary_impact: Some(MonetaryImpact {
                amount_minor: input.total_amount_minor,
                currency: input.currency.clone(),
                direction: ImpactDirection::Credit,
            }),
            required_permissions: vec![
                RequiredPermission::new("sale_order", "read"),
                RequiredPermission::new("sale_order", "confirm"),
            ],
            ..StepEstimate::default()
        },
        None,
    ));

    let deliver_idx = steps.len() as u32;
    steps.push(make_step(
        deliver_idx,
        "validate_delivery",
        "Validate outgoing delivery",
        format!(
            "Reserve and deliver {} {} of {} from warehouse #{}.",
            input.quantity, input.unit, input.product_name, input.warehouse_id
        ),
        StepKind::Write,
        Some("execute_reviewed_sale_step"),
        json!({
            "order_id": order_ref_id,
            "stage": "deliver",
            "warehouse_id": input.warehouse_id,
            "product_id": input.product_id,
            "quantity": input.quantity,
        }),
        StepEstimate {
            affected_record_count: 2,
            stock_impact: Some(super::types::StockImpact {
                product_id: input.product_id,
                warehouse_id: input.warehouse_id,
                quantity_delta: -input.quantity,
                unit: input.unit.clone(),
            }),
            required_permissions: vec![
                RequiredPermission::new("stock_picking", "write"),
                RequiredPermission::new("stock_move", "write"),
            ],
            ..StepEstimate::default()
        },
        None,
    ));

    let invoice_idx = steps.len() as u32;
    steps.push(make_step(
        invoice_idx,
        "create_and_post_invoice",
        "Create and post customer invoice",
        format!(
            "Invoice {} {} for {} on journal #{}.",
            input.total_amount_minor, input.currency, input.customer_name, input.journal_id
        ),
        StepKind::Write,
        Some("post_account_move"),
        json!({
            "order_id": order_ref_id,
            "journal_id": input.journal_id,
            "amount_minor": input.total_amount_minor,
            "currency": input.currency,
        }),
        StepEstimate {
            affected_record_count: 1,
            monetary_impact: Some(MonetaryImpact {
                amount_minor: input.total_amount_minor,
                currency: input.currency.clone(),
                direction: ImpactDirection::Credit,
            }),
            required_permissions: vec![
                RequiredPermission::new("account_move", "create"),
                RequiredPermission::new("account_move", "write"),
            ],
            ..StepEstimate::default()
        },
        None,
    ));

    let payment_idx = steps.len() as u32;
    steps.push(make_step(
        payment_idx,
        "record_and_reconcile_payment",
        "Record, post, and reconcile payment",
        format!(
            "Record customer receipt of {} {} and reconcile against posted invoice.",
            input.total_amount_minor, input.currency
        ),
        StepKind::Write,
        Some("reconcile_payment"),
        json!({
            "order_id": order_ref_id,
            "journal_id": input.journal_id,
            "amount_minor": input.total_amount_minor,
            "currency": input.currency,
        }),
        StepEstimate {
            affected_record_count: 2,
            monetary_impact: Some(MonetaryImpact {
                amount_minor: input.total_amount_minor,
                currency: input.currency.clone(),
                direction: ImpactDirection::Credit,
            }),
            required_permissions: vec![
                RequiredPermission::new("payment", "create"),
                RequiredPermission::new("payment", "post"),
                RequiredPermission::new("payment", "reconcile"),
            ],
            ..StepEstimate::default()
        },
        None,
    ));

    empty_plan(
        input.plan_id,
        input.organization_id,
        input.company_id,
        input.run_id,
        input.actor_identity,
        PlanFlowKind::QuoteToPayment,
        format!("Quote-to-payment for {}", input.customer_name),
        "Multi-step sales fulfillment, invoicing, and payment reconciliation with per-step checkpoints."
            .to_string(),
        steps,
    )
}

/// AI-02 Flow 1: Purchasing (requisition/PO -> receipt -> vendor bill 3-way match).
pub fn build_purchasing_plan(input: PurchasingPlanInput) -> ReviewedPlan {
    let mut steps = Vec::new();

    if input.vendor_candidates.len() > 1 {
        let idx = steps.len() as u32;
        steps.push(make_step(
            idx,
            "disambiguate_vendor",
            "Select company-scoped vendor",
            format!("Resolve vendor matching '{}'.", input.vendor_name),
            StepKind::Disambiguate,
            None,
            json!({ "query": input.vendor_name }),
            StepEstimate {
                affected_record_count: 1,
                required_permissions: vec![RequiredPermission::new("res_partner", "read")],
                ..StepEstimate::default()
            },
            Some(DisambiguationPrompt {
                prompt_key: "vendor".to_string(),
                field_name: "vendor_id".to_string(),
                prompt: format!(
                    "Multiple vendors match '{}' in this company. Choose one:",
                    input.vendor_name
                ),
                entity_type: "res_partner".to_string(),
                candidates: input.vendor_candidates,
                selected_candidate_id: None,
            }),
        ));
    }

    let confirm_idx = steps.len() as u32;
    steps.push(make_step(
        confirm_idx,
        "confirm_purchase_order",
        "Confirm purchase order",
        format!(
            "Confirm PO #{} with {} for {} {}.",
            input.purchase_order_id, input.vendor_name, input.order_total_minor, input.currency
        ),
        StepKind::Write,
        Some("confirm_purchase_order"),
        json!({
            "order_id": input.purchase_order_id,
            "vendor_id": input.vendor_id,
            "company_id": input.company_id,
            "amount_minor": input.order_total_minor,
        }),
        StepEstimate {
            affected_record_count: 1,
            affected_records: vec![RecordSummary {
                entity_type: "purchase_order".to_string(),
                record_id: input.purchase_order_id,
                label: format!("PO #{}", input.purchase_order_id),
            }],
            monetary_impact: Some(MonetaryImpact {
                amount_minor: input.order_total_minor,
                currency: input.currency.clone(),
                direction: ImpactDirection::Debit,
            }),
            required_permissions: vec![
                RequiredPermission::new("purchase_order", "read"),
                RequiredPermission::new("purchase_order", "write"),
            ],
            budget_constraint: input.budget_constraint.clone(),
            ..StepEstimate::default()
        },
        None,
    ));

    let receive_idx = steps.len() as u32;
    steps.push(make_step(
        receive_idx,
        "receive_purchase_goods",
        "Validate incoming goods receipt",
        format!(
            "Receive {} {} for PO #{} into warehouse #{}.",
            input.quantity, input.unit, input.purchase_order_id, input.warehouse_id
        ),
        StepKind::Write,
        Some("validate_purchase_receipt"),
        json!({
            "order_id": input.purchase_order_id,
            "product_id": input.product_id,
            "warehouse_id": input.warehouse_id,
            "quantity": input.quantity,
        }),
        StepEstimate {
            affected_record_count: 2,
            stock_impact: Some(super::types::StockImpact {
                product_id: input.product_id,
                warehouse_id: input.warehouse_id,
                quantity_delta: input.quantity,
                unit: input.unit.clone(),
            }),
            required_permissions: vec![
                RequiredPermission::new("stock_picking", "write"),
                RequiredPermission::new("stock_move", "write"),
            ],
            ..StepEstimate::default()
        },
        None,
    ));

    let bill_idx = steps.len() as u32;
    steps.push(make_step(
        bill_idx,
        "match_and_post_vendor_bill",
        "Three-way match and post vendor bill",
        format!(
            "Verify 3-way match against PO #{} receipt and post vendor bill #{}.",
            input.purchase_order_id, input.vendor_bill_id
        ),
        StepKind::Write,
        Some("post_account_move"),
        json!({
            "move_id": input.vendor_bill_id,
            "purchase_order_id": input.purchase_order_id,
            "amount_minor": input.order_total_minor,
            "currency": input.currency,
        }),
        StepEstimate {
            affected_record_count: 2,
            affected_records: vec![RecordSummary {
                entity_type: "vendor_bill".to_string(),
                record_id: input.vendor_bill_id,
                label: format!("Bill #{}", input.vendor_bill_id),
            }],
            monetary_impact: Some(MonetaryImpact {
                amount_minor: input.order_total_minor,
                currency: input.currency.clone(),
                direction: ImpactDirection::Debit,
            }),
            required_permissions: vec![
                RequiredPermission::new("account_move", "read"),
                RequiredPermission::new("account_move", "write"),
                RequiredPermission::new("account_move_line", "read"),
            ],
            budget_constraint: input.budget_constraint,
            ..StepEstimate::default()
        },
        None,
    ));

    empty_plan(
        input.plan_id,
        input.organization_id,
        input.company_id,
        input.run_id,
        input.actor_identity,
        PlanFlowKind::Purchasing,
        format!(
            "Purchasing PO #{} ({})",
            input.purchase_order_id, input.vendor_name
        ),
        "Persisted requisition/PO confirmation, goods receipt, and 3-way vendor bill match."
            .to_string(),
        steps,
    )
}

/// AI-02 Flow 2: Stock Exception (investigate -> count/adjustment review -> resolve).
pub fn build_stock_exception_plan(input: StockExceptionPlanInput) -> ReviewedPlan {
    let mut steps = Vec::new();

    if input.location_candidates.len() > 1 {
        let idx = steps.len() as u32;
        steps.push(make_step(
            idx,
            "disambiguate_stock_location",
            "Select company-scoped stock location",
            format!(
                "Choose the exact location for stock exception #{}.",
                input.exception_id
            ),
            StepKind::Disambiguate,
            None,
            json!({ "exception_id": input.exception_id }),
            StepEstimate {
                affected_record_count: 1,
                required_permissions: vec![RequiredPermission::new("stock_location", "read")],
                ..StepEstimate::default()
            },
            Some(DisambiguationPrompt {
                prompt_key: "stock_location".to_string(),
                field_name: "location_id".to_string(),
                prompt: "Multiple stock locations match in this company. Choose one:".to_string(),
                entity_type: "stock_location".to_string(),
                candidates: input.location_candidates,
                selected_candidate_id: None,
            }),
        ));
    }

    let inspect_idx = steps.len() as u32;
    steps.push(make_step(
        inspect_idx,
        "investigate_stock_exception",
        "Investigate shortage or variance",
        format!(
            "Inspect {} exception #{} on quant #{} ({}).",
            input.exception_type, input.exception_id, input.quant_id, input.product_name
        ),
        StepKind::Read,
        Some("read_inventory_exception"),
        json!({
            "exception_id": input.exception_id,
            "quant_id": input.quant_id,
            "product_id": input.product_id,
            "warehouse_id": input.warehouse_id,
        }),
        StepEstimate {
            affected_record_count: 2,
            affected_records: vec![
                RecordSummary {
                    entity_type: "inventory_exception".to_string(),
                    record_id: input.exception_id,
                    label: format!("Exception #{}", input.exception_id),
                },
                RecordSummary {
                    entity_type: "stock_quant".to_string(),
                    record_id: input.quant_id,
                    label: format!("Quant #{}", input.quant_id),
                },
            ],
            required_permissions: vec![RequiredPermission::new("stock_quant", "read")],
            ..StepEstimate::default()
        },
        None,
    ));

    let adjust_idx = steps.len() as u32;
    steps.push(make_step(
        adjust_idx,
        "apply_stock_count_adjustment",
        "Review and apply inventory adjustment",
        format!(
            "Record cycle count adjustment of {:+.2} {} for {} in warehouse #{}.",
            input.quantity_delta, input.unit, input.product_name, input.warehouse_id
        ),
        StepKind::Write,
        Some("apply_inventory_adjustment"),
        json!({
            "company_id": input.company_id,
            "quant_id": input.quant_id,
            "product_id": input.product_id,
            "warehouse_id": input.warehouse_id,
            "quantity_delta": input.quantity_delta,
        }),
        StepEstimate {
            affected_record_count: 1,
            stock_impact: Some(super::types::StockImpact {
                product_id: input.product_id,
                warehouse_id: input.warehouse_id,
                quantity_delta: input.quantity_delta,
                unit: input.unit.clone(),
            }),
            required_permissions: vec![
                RequiredPermission::new("stock_quant", "read"),
                RequiredPermission::new("stock_quant", "update"),
            ],
            ..StepEstimate::default()
        },
        None,
    ));

    let resolve_idx = steps.len() as u32;
    steps.push(make_step(
        resolve_idx,
        "resolve_inventory_exception",
        "Resolve inventory exception",
        format!(
            "Mark inventory exception #{} resolved after verifying adjusted stock.",
            input.exception_id
        ),
        StepKind::Write,
        Some("resolve_inventory_exception"),
        json!({
            "company_id": input.company_id,
            "exception_id": input.exception_id,
            "quant_id": input.quant_id,
        }),
        StepEstimate {
            affected_record_count: 1,
            affected_records: vec![RecordSummary {
                entity_type: "inventory_exception".to_string(),
                record_id: input.exception_id,
                label: format!("Exception #{}", input.exception_id),
            }],
            required_permissions: vec![
                RequiredPermission::new("stock_quant", "read"),
                RequiredPermission::new("stock_quant", "update"),
            ],
            ..StepEstimate::default()
        },
        None,
    ));

    empty_plan(
        input.plan_id,
        input.organization_id,
        input.company_id,
        input.run_id,
        input.actor_identity,
        PlanFlowKind::StockException,
        format!(
            "Stock exception #{} ({})",
            input.exception_id, input.product_name
        ),
        "Investigate stock shortage/variance, apply reviewed count adjustment, and resolve exception."
            .to_string(),
        steps,
    )
}

/// AI-02 Flow 3: Expense Review (submit/verify -> budget check -> approve -> post/reimburse).
pub fn build_expense_review_plan(input: ExpenseReviewPlanInput) -> ReviewedPlan {
    let steps = vec![
        make_step(
            0,
            "submit_expense_sheet",
            "Submit and verify expense sheet",
            format!(
                "Submit expense sheet #{} for {} ({} {}).",
                input.expense_sheet_id,
                input.employee_name,
                input.total_amount_minor,
                input.currency
            ),
            StepKind::Write,
            Some("submit_expense_sheet"),
            json!({
                "sheet_id": input.expense_sheet_id,
                "amount_minor": input.total_amount_minor,
                "currency": input.currency,
            }),
            StepEstimate {
                affected_record_count: 1,
                affected_records: vec![RecordSummary {
                    entity_type: "hr_expense_sheet".to_string(),
                    record_id: input.expense_sheet_id,
                    label: format!("Expense sheet #{}", input.expense_sheet_id),
                }],
                monetary_impact: Some(MonetaryImpact {
                    amount_minor: input.total_amount_minor,
                    currency: input.currency.clone(),
                    direction: ImpactDirection::Debit,
                }),
                required_permissions: vec![
                    RequiredPermission::new("hr_expense_sheet", "read"),
                    RequiredPermission::new("hr_expense_sheet", "update"),
                ],
                ..StepEstimate::default()
            },
            None,
        ),
        make_step(
            1,
            "check_expense_budget",
            "Check department budget policy",
            format!(
                "Verify expense sheet #{} against company budget allowance.",
                input.expense_sheet_id
            ),
            StepKind::Read,
            Some("check_expense_budget"),
            json!({
                "sheet_id": input.expense_sheet_id,
                "amount_minor": input.total_amount_minor,
                "currency": input.currency,
            }),
            StepEstimate {
                affected_record_count: 1,
                monetary_impact: Some(MonetaryImpact {
                    amount_minor: input.total_amount_minor,
                    currency: input.currency.clone(),
                    direction: ImpactDirection::Neutral,
                }),
                required_permissions: vec![RequiredPermission::new("hr_expense_sheet", "read")],
                budget_constraint: input.budget_constraint.clone(),
                ..StepEstimate::default()
            },
            None,
        ),
        make_step(
            2,
            "approve_expense_sheet",
            "Approve expense sheet",
            format!(
                "Approve expense sheet #{} ({} {}); requires escalation if over budget.",
                input.expense_sheet_id, input.total_amount_minor, input.currency
            ),
            StepKind::Write,
            Some("approve_expense_sheet"),
            json!({
                "sheet_id": input.expense_sheet_id,
                "amount_minor": input.total_amount_minor,
                "currency": input.currency,
            }),
            StepEstimate {
                affected_record_count: 1,
                affected_records: vec![RecordSummary {
                    entity_type: "hr_expense_sheet".to_string(),
                    record_id: input.expense_sheet_id,
                    label: format!("Expense sheet #{}", input.expense_sheet_id),
                }],
                monetary_impact: Some(MonetaryImpact {
                    amount_minor: input.total_amount_minor,
                    currency: input.currency.clone(),
                    direction: ImpactDirection::Debit,
                }),
                required_permissions: vec![
                    RequiredPermission::new("hr_expense_sheet", "read"),
                    RequiredPermission::new("hr_expense_sheet", "approve"),
                ],
                budget_constraint: input.budget_constraint,
                ..StepEstimate::default()
            },
            None,
        ),
        make_step(
            3,
            "post_and_reimburse_expense",
            "Post and reimburse expense sheet",
            format!(
                "Post accounting entry and reimburse expense sheet #{} via journal #{}.",
                input.expense_sheet_id, input.journal_id
            ),
            StepKind::Write,
            Some("post_expense_sheet"),
            json!({
                "sheet_id": input.expense_sheet_id,
                "journal_id": input.journal_id,
                "payable_account_id": input.payable_account_id,
                "default_expense_account_id": input.expense_account_id,
                "liquidity_account_id": input.liquidity_account_id,
                "accounting_date": input.accounting_date,
                "amount_minor": input.total_amount_minor,
                "currency": input.currency,
            }),
            StepEstimate {
                affected_record_count: 3,
                affected_records: vec![RecordSummary {
                    entity_type: "hr_expense_sheet".to_string(),
                    record_id: input.expense_sheet_id,
                    label: format!("Expense sheet #{}", input.expense_sheet_id),
                }],
                monetary_impact: Some(MonetaryImpact {
                    amount_minor: input.total_amount_minor,
                    currency: input.currency.clone(),
                    direction: ImpactDirection::Debit,
                }),
                required_permissions: vec![
                    RequiredPermission::new("hr_expense_sheet", "post"),
                    RequiredPermission::new("account_move", "read"),
                    RequiredPermission::new("account_move", "create"),
                ],
                ..StepEstimate::default()
            },
            None,
        ),
    ];

    empty_plan(
        input.plan_id,
        input.organization_id,
        input.company_id,
        input.run_id,
        input.actor_identity,
        PlanFlowKind::ExpenseReview,
        format!(
            "Expense review #{} ({})",
            input.expense_sheet_id, input.employee_name
        ),
        "Submit, budget-check, approve, post, and reimburse expense sheet with verified receipts."
            .to_string(),
        steps,
    )
}

fn build_document_link_params(
    document_id: u64,
    default_res_model: Option<&str>,
    default_res_id: Option<serde_json::Value>,
    link_params: Option<serde_json::Value>,
) -> serde_json::Value {
    let mut out = serde_json::Map::new();
    out.insert("documentId".to_string(), json!(document_id));
    if let Some(serde_json::Value::Object(src)) = link_params {
        for key in ["resModel", "resId", "partnerId", "folderId", "metadata"] {
            if let Some(val) = src.get(key) {
                if !val.is_null() {
                    out.insert(key.to_string(), val.clone());
                }
            }
        }
    }
    if let Some(model) = default_res_model {
        out.entry("resModel".to_string())
            .or_insert_with(|| json!(model));
    }
    if let Some(res_id) = default_res_id {
        out.insert("resId".to_string(), res_id);
    }
    serde_json::Value::Object(out)
}

/// Document triage workflow: create a vendor bill or employee expense from a
/// triaged DMS document and link the source document to the created record, or
/// attach/file an existing document directly.
pub fn build_document_triage_plan(input: DocumentTriagePlanInput) -> ReviewedPlan {
    let mut steps = Vec::new();
    let doc_summary = RecordSummary {
        entity_type: "document".to_string(),
        record_id: input.document_id,
        label: input.file_name.clone(),
    };

    if input.disambiguation_candidates.len() > 1 {
        let idx = steps.len() as u32;
        let (default_field, default_entity, default_prompt) = match input.target {
            DocumentTriageTarget::VendorBill => (
                "partner_id",
                "res_partner",
                "Multiple vendors match this document in this company. Choose one:",
            ),
            DocumentTriageTarget::EmployeeExpense => (
                "employee_id",
                "hr_employee",
                "Multiple employees match this document in this company. Choose one:",
            ),
            DocumentTriageTarget::AttachExisting => (
                "resId",
                "account_move",
                "Multiple ERP records match this document in this company. Choose one:",
            ),
            DocumentTriageTarget::ReferenceOnly => (
                "folderId",
                "document_folder",
                "Multiple folders match in this company. Choose one:",
            ),
        };
        let entity_type = input
            .disambiguation_entity_type
            .clone()
            .unwrap_or_else(|| default_entity.to_string());
        let field_name = input
            .disambiguation_field_name
            .clone()
            .unwrap_or_else(|| default_field.to_string());
        let prompt = input
            .disambiguation_prompt
            .clone()
            .unwrap_or_else(|| default_prompt.to_string());
        steps.push(make_step(
            idx,
            "disambiguate_triage_target",
            "Resolve ambiguous triage target",
            format!(
                "Select the company-scoped target before triaging '{}'.",
                input.file_name
            ),
            StepKind::Disambiguate,
            None,
            json!({
                "documentId": input.document_id,
                "versionId": input.version_id,
                "sourceSha256": input.source_sha256,
            }),
            StepEstimate {
                affected_record_count: 1,
                affected_records: vec![doc_summary.clone()],
                required_permissions: vec![RequiredPermission::new(&entity_type, "read")],
                ..StepEstimate::default()
            },
            Some(DisambiguationPrompt {
                prompt_key: "triage_target".to_string(),
                field_name,
                prompt,
                entity_type,
                candidates: input.disambiguation_candidates,
                selected_candidate_id: None,
            }),
        ));
    }

    match input.target {
        DocumentTriageTarget::VendorBill => {
            let step1_id = "create_vendor_bill";
            let step1_idx = steps.len() as u32;
            let primary_command = input
                .primary_command
                .as_deref()
                .filter(|cmd| !cmd.trim().is_empty())
                .unwrap_or("create_manual_invoice");
            let primary_permissions = if input.primary_permissions.is_empty() {
                vec![
                    RequiredPermission::new("account_move", "create"),
                    RequiredPermission::new("account_move_line", "create"),
                ]
            } else {
                input.primary_permissions.clone()
            };
            steps.push(make_step(
                step1_idx,
                step1_id,
                "Create draft vendor bill",
                format!(
                    "Create a balanced draft vendor bill from document '{}' (#{}).",
                    input.file_name, input.document_id
                ),
                StepKind::Write,
                Some(primary_command),
                input.primary_params.unwrap_or_else(|| json!({})),
                StepEstimate {
                    affected_record_count: 1,
                    affected_records: vec![doc_summary.clone()],
                    monetary_impact: input.monetary_impact.clone(),
                    required_permissions: primary_permissions,
                    ..StepEstimate::default()
                },
                None,
            ));

            let step2_idx = steps.len() as u32;
            let link_params = build_document_link_params(
                input.document_id,
                Some("account_move"),
                Some(json!(format!("$from_step:{step1_id}.primary_record_id"))),
                input.link_params,
            );
            steps.push(make_step(
                step2_idx,
                "link_source_document",
                "Link source document to vendor bill",
                format!(
                    "Attach document '{}' (#{}) to the created vendor bill.",
                    input.file_name, input.document_id
                ),
                StepKind::Write,
                Some("update_document"),
                link_params,
                StepEstimate {
                    affected_record_count: 1,
                    affected_records: vec![doc_summary],
                    required_permissions: vec![RequiredPermission::new("document", "write")],
                    ..StepEstimate::default()
                },
                None,
            ));
        }
        DocumentTriageTarget::EmployeeExpense => {
            let step1_id = "create_employee_expense";
            let step1_idx = steps.len() as u32;
            let primary_command = input
                .primary_command
                .as_deref()
                .filter(|cmd| !cmd.trim().is_empty())
                .unwrap_or("create_expense_with_receipt");
            let primary_permissions = if input.primary_permissions.is_empty() {
                vec![RequiredPermission::new("hr_expense", "create")]
            } else {
                input.primary_permissions.clone()
            };
            steps.push(make_step(
                step1_idx,
                step1_id,
                "Create employee expense and receipt",
                format!(
                    "Create an employee expense with linked receipt from document '{}' (#{}).",
                    input.file_name, input.document_id
                ),
                StepKind::Write,
                Some(primary_command),
                input.primary_params.unwrap_or_else(|| json!({})),
                StepEstimate {
                    affected_record_count: 2,
                    affected_records: vec![doc_summary.clone()],
                    monetary_impact: input.monetary_impact.clone(),
                    required_permissions: primary_permissions,
                    ..StepEstimate::default()
                },
                None,
            ));

            let step2_idx = steps.len() as u32;
            let link_params = build_document_link_params(
                input.document_id,
                Some("hr_expense"),
                Some(json!(format!("$from_step:{step1_id}.primary_record_id"))),
                input.link_params,
            );
            steps.push(make_step(
                step2_idx,
                "link_source_document",
                "Link source document to employee expense",
                format!(
                    "Attach document '{}' (#{}) to the created employee expense.",
                    input.file_name, input.document_id
                ),
                StepKind::Write,
                Some("update_document"),
                link_params,
                StepEstimate {
                    affected_record_count: 1,
                    affected_records: vec![doc_summary],
                    required_permissions: vec![RequiredPermission::new("document", "write")],
                    ..StepEstimate::default()
                },
                None,
            ));
        }
        DocumentTriageTarget::AttachExisting => {
            let step_idx = steps.len() as u32;
            let permissions = if input.primary_permissions.is_empty() {
                vec![RequiredPermission::new("document", "write")]
            } else {
                input.primary_permissions.clone()
            };
            let link_params = build_document_link_params(
                input.document_id,
                None,
                None,
                input.link_params.or(input.primary_params),
            );
            steps.push(make_step(
                step_idx,
                "link_source_document",
                "Attach document to existing ERP record",
                format!(
                    "Link document '{}' (#{}) to the selected ERP record.",
                    input.file_name, input.document_id
                ),
                StepKind::Write,
                Some("update_document"),
                link_params,
                StepEstimate {
                    affected_record_count: 1,
                    affected_records: vec![doc_summary],
                    monetary_impact: input.monetary_impact,
                    required_permissions: permissions,
                    ..StepEstimate::default()
                },
                None,
            ));
        }
        DocumentTriageTarget::ReferenceOnly => {
            let step_idx = steps.len() as u32;
            let permissions = if input.primary_permissions.is_empty() {
                vec![RequiredPermission::new("document", "write")]
            } else {
                input.primary_permissions.clone()
            };
            let link_params = build_document_link_params(
                input.document_id,
                None,
                None,
                input.link_params.or(input.primary_params),
            );
            steps.push(make_step(
                step_idx,
                "file_reference_document",
                "File reference document metadata",
                format!(
                    "Update folder or partner filing metadata for reference document '{}' (#{}).",
                    input.file_name, input.document_id
                ),
                StepKind::Write,
                Some("update_document"),
                link_params,
                StepEstimate {
                    affected_record_count: 1,
                    affected_records: vec![doc_summary],
                    required_permissions: permissions,
                    ..StepEstimate::default()
                },
                None,
            ));
        }
    }

    let title = input
        .title
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| format!("Document triage: {}", input.file_name));
    let summary = input
        .summary
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| {
            format!(
                "Reviewed triage plan for document #{} ({}).",
                input.document_id, input.file_name
            )
        });

    empty_plan(
        input.plan_id,
        input.organization_id,
        input.company_id,
        input.run_id,
        input.actor_identity,
        PlanFlowKind::DocumentTriage,
        title,
        summary,
        steps,
    )
}
