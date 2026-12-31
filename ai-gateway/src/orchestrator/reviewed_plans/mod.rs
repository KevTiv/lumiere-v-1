//! AI-01 & AI-02: Persisted multi-step reviewed plans, checkpoints, scoped choices,
//! cancellation, lost-response recovery, and operational ERP workflows.

pub mod engine;
pub mod flows;
pub mod persistence;
pub mod types;

#[cfg(test)]
mod tests;

pub use engine::{
    ActorPermissionChecker, LiveRecordStateReader, LiveStepSnapshot, PermissionCheckResult,
    PlanError, ResumePlanResult, ReviewedPlanEngine, StepCommandExecutor, StepDispatchOutcome,
    StepExecutionOutcome,
};
pub use flows::{
    build_cash_review_plan, build_document_triage_plan, build_expense_review_plan,
    build_purchasing_plan, build_quote_to_payment_plan, build_stock_exception_plan,
    CashReviewPlanInput, DocumentTriagePlanInput, DocumentTriageTarget, ExpenseReviewPlanInput,
    PurchasingPlanInput, QuoteToPaymentPlanInput, StockExceptionPlanInput,
};
pub use persistence::{
    InMemoryReviewedPlanStore, InMemoryStepReceiptStore, ReviewedPlanStore, StdbReviewedPlanStore,
    StepReceiptStore,
};
pub use types::{
    authoritative_record_href, step_request_key, ApprovalSnapshot, AuthoritativeRecordLink,
    BudgetConstraint, CancellationRecord, DisambiguationPrompt, ImpactDirection, MonetaryImpact,
    PlanCheckpointLineage, PlanFlowKind, PlanStatus, ReceiptOutcome, RecordSummary,
    RequiredPermission, ReviewedPlan, ReviewedPlanStep, ScopedCandidate, StepEstimate, StepKind,
    StepReceipt, StepStatus, REVIEWED_PLAN_SCHEMA_VERSION,
};
