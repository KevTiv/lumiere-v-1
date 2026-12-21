//! Server-side reconciliation rules for resumable offline drafts (OFF-02).
//! Enforces receipt-first idempotent recovery, optimistic revision conflict
//! detection, and fail-closed online-only blocking for financial posting,
//! approvals, and stock transfers.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DraftKind {
    Expense,
    Timesheet,
    SaleOrder,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OfflineCapabilityTier {
    OfflineRead,
    OfflineCapture,
    OnlineOnly,
}

/// High-risk financial, approval, and inventory movement operations that MUST
/// remain online-only and never execute from an offline queue.
pub const ONLINE_ONLY_OPERATIONS: &[&str] = &[
    "post_journal_entry",
    "post_invoice",
    "post_credit_note",
    "post_expense",
    "approve_expense",
    "reject_expense",
    "approve_timesheet",
    "reject_timesheet",
    "confirm_sale_order",
    "cancel_sale_order",
    "approve_purchase_order",
    "validate_stock_transfer",
    "post_stock_adjustment",
    "close_count_session",
    "approve_workflow_step",
];

pub fn is_online_only_operation(operation: &str) -> bool {
    ONLINE_ONLY_OPERATIONS.contains(&operation)
}

pub const OFFLINE_CAPTURE_OPERATIONS: &[&str] = &[
    "record_count_observation",
    "record_barcode_scan",
    "create_expense_draft",
    "update_expense_draft",
    "create_timesheet_draft",
    "update_timesheet_draft",
    "create_sale_order_draft",
    "update_sale_order_draft",
];

/// Classify an operation into its offline capability tier. Unknown operations fail closed as OnlineOnly.
pub fn classify_operation_tier(operation: &str) -> OfflineCapabilityTier {
    if is_online_only_operation(operation) {
        return OfflineCapabilityTier::OnlineOnly;
    }
    if OFFLINE_CAPTURE_OPERATIONS.contains(&operation) {
        return OfflineCapabilityTier::OfflineCapture;
    }
    if matches!(
        operation,
        "list_categories" | "list_products" | "list_locations" | "list_active_count_sessions"
    ) {
        return OfflineCapabilityTier::OfflineRead;
    }
    OfflineCapabilityTier::OnlineOnly
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftSubmissionRequest {
    pub kind: DraftKind,
    pub organization_id: String,
    pub company_id: String,
    pub actor_id: String,
    pub device_id: String,
    pub receipt_key: String,
    pub payload_hash: String,
    pub source_record_id: Option<String>,
    pub base_revision: String,
    pub operation: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExistingDraftReceipt {
    pub organization_id: String,
    pub company_id: String,
    pub actor_id: String,
    pub receipt_key: String,
    pub payload_hash: String,
    pub record_id: String,
    pub server_revision: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum DraftReconciliationOutcome {
    Accepted {
        receipt_key: String,
        record_id: String,
        server_revision: String,
        idempotent_replay: bool,
    },
    Conflict {
        receipt_key: String,
        base_revision: String,
        current_server_revision: Option<String>,
        reason: String,
    },
    BlockedOnlineOnly {
        operation: String,
        reason: String,
    },
}

/// Reconcile a resumable draft submission against existing receipts and current
/// server revision.
///
/// Order of checks (strictly fail-closed):
/// 1. Block online-only operations (posting, approvals, stock transfers).
/// 2. Check for an existing receipt by `receipt_key` (recovers lost HTTP responses
///    after server accept with zero duplicate writes; detects tampered payloads).
/// 3. For edits to an existing source record, compare `base_revision` against
///    `current_server_revision` so online edits never get silently overwritten.
/// 4. Accept cleanly with a new server revision.
pub fn reconcile_draft_submission(
    request: &DraftSubmissionRequest,
    existing_receipt: Option<&ExistingDraftReceipt>,
    current_server_revision: Option<&str>,
    next_record_id: &str,
    next_server_revision: &str,
) -> DraftReconciliationOutcome {
    if is_online_only_operation(&request.operation) {
        return DraftReconciliationOutcome::BlockedOnlineOnly {
            operation: request.operation.clone(),
            reason: format!(
                "Operation '{}' requires a live online session and cannot be replayed from an offline draft",
                request.operation
            ),
        };
    }

    if let Some(receipt) = existing_receipt {
        let same_scope_and_payload = receipt.organization_id == request.organization_id
            && receipt.company_id == request.company_id
            && receipt.actor_id == request.actor_id
            && receipt.receipt_key == request.receipt_key
            && receipt.payload_hash == request.payload_hash;
        if same_scope_and_payload {
            return DraftReconciliationOutcome::Accepted {
                receipt_key: receipt.receipt_key.clone(),
                record_id: receipt.record_id.clone(),
                server_revision: receipt.server_revision.clone(),
                idempotent_replay: true,
            };
        }
        return DraftReconciliationOutcome::Conflict {
            receipt_key: request.receipt_key.clone(),
            base_revision: request.base_revision.clone(),
            current_server_revision: Some(receipt.server_revision.clone()),
            reason: "Receipt key already belongs to a different draft payload or scope".into(),
        };
    }

    if request.source_record_id.is_some() {
        match current_server_revision {
            Some(server_rev) if server_rev == request.base_revision => {}
            Some(server_rev) => {
                return DraftReconciliationOutcome::Conflict {
                    receipt_key: request.receipt_key.clone(),
                    base_revision: request.base_revision.clone(),
                    current_server_revision: Some(server_rev.to_owned()),
                    reason: "Online source record changed since this offline draft was captured"
                        .into(),
                };
            }
            None => {
                return DraftReconciliationOutcome::Conflict {
                    receipt_key: request.receipt_key.clone(),
                    base_revision: request.base_revision.clone(),
                    current_server_revision: None,
                    reason: "Online source record no longer exists or is inaccessible".into(),
                };
            }
        }
    }

    DraftReconciliationOutcome::Accepted {
        receipt_key: request.receipt_key.clone(),
        record_id: next_record_id.to_owned(),
        server_revision: next_server_revision.to_owned(),
        idempotent_replay: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_request(kind: DraftKind, source_record_id: Option<&str>) -> DraftSubmissionRequest {
        DraftSubmissionRequest {
            kind,
            organization_id: "7".into(),
            company_id: "9".into(),
            actor_id: "ab".repeat(32),
            device_id: "tablet-1".into(),
            receipt_key: "draft:expense:7:9:d1:r1".into(),
            payload_hash: "sha256:aaa".into(),
            source_record_id: source_record_id.map(str::to_owned),
            base_revision: "100".into(),
            operation: "save_expense_draft".into(),
        }
    }

    #[test]
    fn lost_response_recovers_by_receipt_without_duplicate_creation() {
        let request = sample_request(DraftKind::Expense, Some("55"));
        let existing = ExistingDraftReceipt {
            organization_id: "7".into(),
            company_id: "9".into(),
            actor_id: "ab".repeat(32),
            receipt_key: request.receipt_key.clone(),
            payload_hash: request.payload_hash.clone(),
            record_id: "55".into(),
            server_revision: "101".into(),
        };
        // Even if the server revision already advanced to 101 from our own prior commit,
        // the receipt lookup recovers cleanly without flagging a false conflict.
        let outcome =
            reconcile_draft_submission(&request, Some(&existing), Some("101"), "999", "102");
        assert_eq!(
            outcome,
            DraftReconciliationOutcome::Accepted {
                receipt_key: request.receipt_key,
                record_id: "55".into(),
                server_revision: "101".into(),
                idempotent_replay: true,
            }
        );
    }

    #[test]
    fn online_source_edit_triggers_explicit_conflict_never_silent_overwrite() {
        let request = sample_request(DraftKind::Timesheet, Some("88"));
        let outcome = reconcile_draft_submission(&request, None, Some("105"), "88", "106");
        assert!(matches!(
            outcome,
            DraftReconciliationOutcome::Conflict {
                current_server_revision: Some(ref rev),
                ..
            } if rev == "105"
        ));
    }

    #[test]
    fn mismatched_payload_for_existing_receipt_key_conflicts() {
        let request = sample_request(DraftKind::SaleOrder, Some("77"));
        let existing = ExistingDraftReceipt {
            organization_id: "7".into(),
            company_id: "9".into(),
            actor_id: "ab".repeat(32),
            receipt_key: request.receipt_key.clone(),
            payload_hash: "sha256:different".into(),
            record_id: "77".into(),
            server_revision: "101".into(),
        };
        let outcome =
            reconcile_draft_submission(&request, Some(&existing), Some("101"), "77", "102");
        assert!(matches!(
            outcome,
            DraftReconciliationOutcome::Conflict { .. }
        ));
    }

    #[test]
    fn online_only_operations_are_blocked_from_offline_replay() {
        for op in [
            "post_journal_entry",
            "post_expense",
            "approve_expense",
            "approve_timesheet",
            "validate_stock_transfer",
            "confirm_sale_order",
        ] {
            let mut request = sample_request(DraftKind::Expense, Some("55"));
            request.operation = op.into();
            let outcome = reconcile_draft_submission(&request, None, Some("100"), "55", "101");
            assert!(
                matches!(
                    outcome,
                    DraftReconciliationOutcome::BlockedOnlineOnly { .. }
                ),
                "expected {op} to be blocked online-only"
            );
            assert_eq!(
                classify_operation_tier(op),
                OfflineCapabilityTier::OnlineOnly
            );
        }
        assert_eq!(
            classify_operation_tier("create_expense_draft"),
            OfflineCapabilityTier::OfflineCapture
        );
        assert_eq!(
            classify_operation_tier("list_products"),
            OfflineCapabilityTier::OfflineRead
        );
        assert_eq!(
            classify_operation_tier("unknown_mutation"),
            OfflineCapabilityTier::OnlineOnly
        );
    }
}
