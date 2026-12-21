//! Selective allocation release and reassignment without cancelling the receipt (FIN-02).
//!
//! Keeps the posted receipt and cash/liquidity journal entry completely intact,
//! appends a linked correction record, and enforces mandatory reason, approval,
//! and open-accounting-period checks. Pure Rust domain logic with zero schema or
//! reducer-signature changes so pinned SpacetimeDB contracts remain drift-free.

use serde::{Deserialize, Serialize};

use super::money::{pilot_money_minor_units, validate_pilot_money_amount};

/// Metadata key inside `AllocatePaymentParams.metadata` and
/// `PaymentReconciliation.metadata` carrying a selective correction directive.
pub(crate) const CORRECTION_META_KEY: &str = "allocationCorrection";

/// `accounting_operation_receipt.action_kind` for linked selective release /
/// reassignment corrections on `AccountPayment`.
pub(crate) const CORRECTION_RECEIPT_KIND: &str = "selective_allocation_correction";

/// Action kind for a selective allocation correction.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AllocationCorrectionAction {
    /// Release one selected allocation, leaving other allocations and the receipt intact.
    Release,
    /// Release one selected allocation and re-apply funds to another open invoice/bill line.
    Reassign,
}

/// Typed directive parsed from `AllocatePaymentParams.metadata["allocationCorrection"]`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AllocationCorrectionDirective {
    pub action: AllocationCorrectionAction,
    pub reconciliation_id: u64,
    pub reason: String,
    pub approval_reference: String,
    #[serde(default)]
    pub approved_by: Option<String>,
    /// Optional explicit correction date (microseconds since UNIX epoch).
    /// Always validated against an open accounting period.
    #[serde(default)]
    pub correction_date_micros: Option<i64>,
    /// Target move line for `AllocationCorrectionAction::Reassign`.
    #[serde(default)]
    pub target_move_line_id: Option<u64>,
    /// Optional partial reassignment amount in major units; defaults to full released amount.
    #[serde(default)]
    pub reassigned_amount: Option<f64>,
}

/// Verified approval evidence required before executing a selective unwind.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AllocationCorrectionApproval {
    pub approval_reference: String,
    pub is_approved: bool,
    pub approved_by: String,
    pub requested_by: String,
    pub enforce_segregation_of_duties: bool,
}

/// Read-only snapshot of a posted receipt (payment) for pure domain evaluation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReceiptSnapshot {
    pub payment_id: u64,
    pub partner_id: u64,
    pub currency_id: u64,
    pub decimal_places: u8,
    pub is_posted: bool,
    pub is_bank_owned: bool,
    /// Total receipt cash amount in exact minor units (never mutated by release/reassign).
    pub cash_amount_minor: i64,
    /// Current unapplied clearing residual on the receipt in exact minor units.
    pub available_minor: i64,
}

/// Read-only snapshot of one active allocation on the receipt.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActiveAllocationSnapshot {
    pub allocation_id: u64,
    pub invoice_id: u64,
    pub move_line_id: u64,
    pub applied_minor: i64,
    pub write_off_minor: i64,
    pub is_reversed: bool,
}

/// Read-only snapshot of an invoice / bill balance.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InvoiceBalanceSnapshot {
    pub invoice_id: u64,
    pub move_line_id: u64,
    pub partner_id: u64,
    pub currency_id: u64,
    pub account_id: u64,
    pub total_minor: i64,
    pub residual_minor: i64,
    pub is_posted: bool,
}

/// Append-only linked correction record describing what changed without mutating history.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedAllocationCorrection {
    pub action: AllocationCorrectionAction,
    pub payment_id: u64,
    pub released_allocation_id: u64,
    pub released_invoice_id: u64,
    pub released_move_line_id: u64,
    pub released_minor: i64,
    pub reassigned_invoice_id: Option<u64>,
    pub reassigned_move_line_id: Option<u64>,
    pub reassigned_minor: i64,
    pub reason: String,
    pub approval_reference: String,
    pub approved_by: String,
    pub period_open_verified: bool,
}

/// Deterministic before/after state transition for a selective release or reassignment.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SelectiveCorrectionOutcome {
    /// Receipt cash stays 100% unchanged (`== receipt.cash_amount_minor`).
    pub cash_amount_minor_after: i64,
    /// Receipt stays Posted / Paid (never cancelled).
    pub receipt_remains_posted: bool,
    /// Unapplied amount available on the receipt after correction.
    pub receipt_available_minor_after: i64,
    /// Released invoice residual after correction (`before + released_minor + write_off_minor`).
    pub released_invoice_residual_after: i64,
    /// Whether the released invoice is now completely unpaid (`residual == total`) or partial.
    pub released_invoice_fully_reopened: bool,
    /// Optional reassignment target invoice residual after correction.
    pub reassigned_invoice_residual_after: Option<i64>,
    /// Active invoice IDs still settled by this receipt after the correction.
    pub remaining_reconciled_invoice_ids: Vec<u64>,
    /// Linked append-only correction record.
    pub linked_correction: LinkedAllocationCorrection,
}

/// Validate mandatory non-empty reason (3..=2000 bytes after trimming).
pub fn validate_correction_reason(reason: &str) -> Result<String, String> {
    let trimmed = reason.trim();
    if trimmed.len() < 3 || trimmed.len() > 2000 {
        return Err(
            "allocation release or reassignment requires a reason between 3 and 2000 characters"
                .to_string(),
        );
    }
    Ok(trimmed.to_string())
}

/// Validate mandatory approval evidence before releasing or reassigning an allocation.
pub fn validate_correction_approval(approval: &AllocationCorrectionApproval) -> Result<(), String> {
    let reference = approval.approval_reference.trim();
    if reference.is_empty() || reference.len() > 256 {
        return Err("allocation correction requires a valid approval reference".to_string());
    }
    if !approval.is_approved {
        return Err(
            "allocation release or reassignment requires an approved decision before execution"
                .to_string(),
        );
    }
    let approver = approval.approved_by.trim();
    if approver.is_empty() {
        return Err("allocation correction approval must identify the approver".to_string());
    }
    if approval.enforce_segregation_of_duties && approver == approval.requested_by.trim() {
        return Err(
            "segregation of duties requires an approver different from the requester".to_string(),
        );
    }
    Ok(())
}

/// Parse an optional selective correction directive from metadata JSON.
pub(crate) fn parse_correction_directive(
    metadata: Option<&str>,
) -> Result<Option<AllocationCorrectionDirective>, String> {
    let Some(raw) = metadata else {
        return Ok(None);
    };
    let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Ok(None);
    };
    let Some(value) = map.get(CORRECTION_META_KEY) else {
        return Ok(None);
    };
    if value.is_null() {
        return Ok(None);
    }
    let directive: AllocationCorrectionDirective = serde_json::from_value(value.clone())
        .map_err(|_| "invalid selective allocation correction metadata".to_string())?;
    validate_correction_reason(&directive.reason)?;
    if directive.reconciliation_id == 0 {
        return Err("allocation correction requires a valid reconciliation id".to_string());
    }
    if directive.approval_reference.trim().is_empty() || directive.approval_reference.len() > 256 {
        return Err("allocation correction requires a valid approval reference".to_string());
    }
    if directive.action == AllocationCorrectionAction::Reassign
        && directive.target_move_line_id.is_none_or(|id| id == 0)
    {
        return Err("allocation reassignment requires a valid target move line id".to_string());
    }
    if let Some(amount) = directive.reassigned_amount {
        validate_pilot_money_amount("reassigned amount", amount)?;
        if amount <= 0.0 {
            return Err("reassigned amount must be positive".to_string());
        }
    }
    Ok(Some(directive))
}

/// Plan and validate releasing one selected allocation while keeping the receipt
/// intact, cash unchanged, and all other allocations untouched.
#[allow(clippy::too_many_arguments)]
pub fn plan_selective_release(
    receipt: &ReceiptSnapshot,
    all_allocations: &[ActiveAllocationSnapshot],
    selected_allocation_id: u64,
    released_invoice: &InvoiceBalanceSnapshot,
    reason: &str,
    approval: &AllocationCorrectionApproval,
    accounting_period_open: bool,
) -> Result<SelectiveCorrectionOutcome, String> {
    if !accounting_period_open {
        return Err(
            "allocation release requires an open accounting period for the correction date"
                .to_string(),
        );
    }
    let normalized_reason = validate_correction_reason(reason)?;
    validate_correction_approval(approval)?;
    validate_receipt_for_selective_correction(receipt)?;

    let selected = find_active_allocation(all_allocations, selected_allocation_id)?;
    if selected.invoice_id != released_invoice.invoice_id
        || selected.move_line_id != released_invoice.move_line_id
    {
        return Err("selected allocation does not match the target invoice line".to_string());
    }
    if !released_invoice.is_posted
        || released_invoice.partner_id != receipt.partner_id
        || released_invoice.currency_id != receipt.currency_id
    {
        return Err("released invoice is not posted in receipt scope".to_string());
    }

    let reopen_delta = selected
        .applied_minor
        .checked_add(selected.write_off_minor)
        .ok_or_else(|| "allocation release amount overflow".to_string())?;
    let released_invoice_residual_after = released_invoice
        .residual_minor
        .checked_add(reopen_delta)
        .ok_or_else(|| "invoice residual overflow".to_string())?;
    if released_invoice_residual_after > released_invoice.total_minor {
        return Err(
            "releasing this allocation would exceed the original invoice total".to_string(),
        );
    }

    let receipt_available_minor_after = receipt
        .available_minor
        .checked_add(selected.applied_minor)
        .ok_or_else(|| "receipt available balance overflow".to_string())?;
    if receipt_available_minor_after > receipt.cash_amount_minor {
        return Err("releasing this allocation would exceed the receipt cash amount".to_string());
    }

    let mut remaining_reconciled_invoice_ids: Vec<u64> = all_allocations
        .iter()
        .filter(|row| !row.is_reversed && row.allocation_id != selected.allocation_id)
        .map(|row| row.invoice_id)
        .collect();
    remaining_reconciled_invoice_ids.sort_unstable();
    remaining_reconciled_invoice_ids.dedup();

    Ok(SelectiveCorrectionOutcome {
        cash_amount_minor_after: receipt.cash_amount_minor,
        receipt_remains_posted: true,
        receipt_available_minor_after,
        released_invoice_residual_after,
        released_invoice_fully_reopened: released_invoice_residual_after
            == released_invoice.total_minor,
        reassigned_invoice_residual_after: None,
        remaining_reconciled_invoice_ids,
        linked_correction: LinkedAllocationCorrection {
            action: AllocationCorrectionAction::Release,
            payment_id: receipt.payment_id,
            released_allocation_id: selected.allocation_id,
            released_invoice_id: selected.invoice_id,
            released_move_line_id: selected.move_line_id,
            released_minor: selected.applied_minor,
            reassigned_invoice_id: None,
            reassigned_move_line_id: None,
            reassigned_minor: 0,
            reason: normalized_reason,
            approval_reference: approval.approval_reference.trim().to_string(),
            approved_by: approval.approved_by.trim().to_string(),
            period_open_verified: true,
        },
    })
}

/// Plan and validate releasing one selected allocation and reassigning funds
/// (all or part of the released amount) to another open invoice/bill line,
/// while keeping the receipt intact, cash unchanged, and other allocations untouched.
#[allow(clippy::too_many_arguments)]
pub fn plan_selective_reassign(
    receipt: &ReceiptSnapshot,
    all_allocations: &[ActiveAllocationSnapshot],
    selected_allocation_id: u64,
    released_invoice: &InvoiceBalanceSnapshot,
    target_invoice: &InvoiceBalanceSnapshot,
    reassigned_amount_major: Option<f64>,
    reason: &str,
    approval: &AllocationCorrectionApproval,
    accounting_period_open: bool,
) -> Result<SelectiveCorrectionOutcome, String> {
    let mut outcome = plan_selective_release(
        receipt,
        all_allocations,
        selected_allocation_id,
        released_invoice,
        reason,
        approval,
        accounting_period_open,
    )?;

    if target_invoice.move_line_id == released_invoice.move_line_id {
        return Err("reassignment target must differ from the released invoice line".to_string());
    }
    if !target_invoice.is_posted
        || target_invoice.partner_id != receipt.partner_id
        || target_invoice.currency_id != receipt.currency_id
        || target_invoice.account_id != released_invoice.account_id
    {
        return Err(
            "reassignment target must be posted for the same partner, currency, and account"
                .to_string(),
        );
    }
    if target_invoice.residual_minor <= 0 {
        return Err("reassignment target invoice has no open balance".to_string());
    }

    let reassigned_minor = match reassigned_amount_major {
        Some(major) => pilot_money_minor_units(major, receipt.decimal_places)?,
        None => outcome.linked_correction.released_minor,
    };
    if reassigned_minor <= 0 {
        return Err("reassigned amount must be positive".to_string());
    }
    if reassigned_minor > outcome.receipt_available_minor_after {
        return Err("reassigned amount exceeds the available balance on the receipt".to_string());
    }
    if reassigned_minor > target_invoice.residual_minor {
        return Err("reassigned amount exceeds the target invoice open residual".to_string());
    }

    let target_residual_after = target_invoice
        .residual_minor
        .checked_sub(reassigned_minor)
        .ok_or_else(|| "target invoice residual underflow".to_string())?;
    let available_after = outcome
        .receipt_available_minor_after
        .checked_sub(reassigned_minor)
        .ok_or_else(|| "receipt available balance underflow".to_string())?;

    if !outcome
        .remaining_reconciled_invoice_ids
        .contains(&target_invoice.invoice_id)
    {
        outcome
            .remaining_reconciled_invoice_ids
            .push(target_invoice.invoice_id);
        outcome.remaining_reconciled_invoice_ids.sort_unstable();
    }

    outcome.receipt_available_minor_after = available_after;
    outcome.reassigned_invoice_residual_after = Some(target_residual_after);
    outcome.linked_correction.action = AllocationCorrectionAction::Reassign;
    outcome.linked_correction.reassigned_invoice_id = Some(target_invoice.invoice_id);
    outcome.linked_correction.reassigned_move_line_id = Some(target_invoice.move_line_id);
    outcome.linked_correction.reassigned_minor = reassigned_minor;

    Ok(outcome)
}

fn validate_receipt_for_selective_correction(receipt: &ReceiptSnapshot) -> Result<(), String> {
    if !receipt.is_posted {
        return Err("only posted receipts can have allocations selectively released".to_string());
    }
    if receipt.is_bank_owned {
        return Err(
            "bank-linked payments require a dedicated bank settlement reversal".to_string(),
        );
    }
    if receipt.cash_amount_minor <= 0 || receipt.available_minor < 0 {
        return Err("receipt cash balance is invalid".to_string());
    }
    Ok(())
}

fn find_active_allocation(
    allocations: &[ActiveAllocationSnapshot],
    allocation_id: u64,
) -> Result<&ActiveAllocationSnapshot, String> {
    let selected = allocations
        .iter()
        .find(|row| row.allocation_id == allocation_id)
        .ok_or_else(|| "selected allocation was not found on this receipt".to_string())?;
    if selected.is_reversed {
        return Err("selected allocation has already been released".to_string());
    }
    if selected.applied_minor <= 0 {
        return Err("selected allocation amount must be positive".to_string());
    }
    Ok(selected)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approved_decision() -> AllocationCorrectionApproval {
        AllocationCorrectionApproval {
            approval_reference: "APPROVAL-TASK-42".to_string(),
            is_approved: true,
            approved_by: "finance-manager".to_string(),
            requested_by: "accountant-1".to_string(),
            enforce_segregation_of_duties: true,
        }
    }

    fn receipt_90_fully_applied() -> ReceiptSnapshot {
        ReceiptSnapshot {
            payment_id: 500,
            partner_id: 10,
            currency_id: 1,
            decimal_places: 2,
            is_posted: true,
            is_bank_owned: false,
            cash_amount_minor: 9_000,
            available_minor: 0,
        }
    }

    fn allocations_a50_b40() -> Vec<ActiveAllocationSnapshot> {
        vec![
            ActiveAllocationSnapshot {
                allocation_id: 1,
                invoice_id: 101, // Invoice A
                move_line_id: 1001,
                applied_minor: 5_000,
                write_off_minor: 0,
                is_reversed: false,
            },
            ActiveAllocationSnapshot {
                allocation_id: 2,
                invoice_id: 102, // Invoice B
                move_line_id: 1002,
                applied_minor: 4_000,
                write_off_minor: 0,
                is_reversed: false,
            },
        ]
    }

    fn invoice_b_paid_40() -> InvoiceBalanceSnapshot {
        InvoiceBalanceSnapshot {
            invoice_id: 102,
            move_line_id: 1002,
            partner_id: 10,
            currency_id: 1,
            account_id: 30,
            total_minor: 4_000,
            residual_minor: 0,
            is_posted: true,
        }
    }

    /// FIN-02 primary acceptance scenario:
    /// A receipt of 90 pays 50 on invoice A and 40 on invoice B. Release B only.
    /// A stays paid, B reopens by 40, and 40 remains available on the receipt.
    /// Cash is unchanged.
    #[test]
    fn release_b_only_keeps_a_paid_reopens_b_by_40_leaves_40_available_and_cash_unchanged() {
        let receipt = receipt_90_fully_applied();
        let allocations = allocations_a50_b40();
        let invoice_b = invoice_b_paid_40();

        let outcome = plan_selective_release(
            &receipt,
            &allocations,
            2,
            &invoice_b,
            "Customer remittance specified Invoice C rather than Invoice B",
            &approved_decision(),
            true,
        )
        .expect("selective release of invoice B should succeed");

        // Cash unchanged (90.00) and receipt intact (Paid/Posted).
        assert_eq!(outcome.cash_amount_minor_after, 9_000);
        assert!(outcome.receipt_remains_posted);
        // 40.00 remains available on the receipt.
        assert_eq!(outcome.receipt_available_minor_after, 4_000);
        // Invoice B reopens by 40.00 (fully unpaid).
        assert_eq!(outcome.released_invoice_residual_after, 4_000);
        assert!(outcome.released_invoice_fully_reopened);
        // Invoice A stays paid and reconciled on the receipt; B is removed.
        assert_eq!(outcome.remaining_reconciled_invoice_ids, vec![101]);
        // Linked correction appended with reason, approval, and verified period.
        assert_eq!(
            outcome.linked_correction.action,
            AllocationCorrectionAction::Release
        );
        assert_eq!(outcome.linked_correction.released_allocation_id, 2);
        assert_eq!(outcome.linked_correction.released_invoice_id, 102);
        assert_eq!(outcome.linked_correction.released_minor, 4_000);
        assert_eq!(
            outcome.linked_correction.approval_reference,
            "APPROVAL-TASK-42"
        );
        assert!(outcome.linked_correction.period_open_verified);
    }

    #[test]
    fn reassign_b_40_to_invoice_c_keeps_a_paid_reopens_b_and_settles_c_with_cash_unchanged() {
        let receipt = receipt_90_fully_applied();
        let allocations = allocations_a50_b40();
        let invoice_b = invoice_b_paid_40();
        let invoice_c = InvoiceBalanceSnapshot {
            invoice_id: 103,
            move_line_id: 1003,
            partner_id: 10,
            currency_id: 1,
            account_id: 30,
            total_minor: 6_000,
            residual_minor: 6_000,
            is_posted: true,
        };

        let outcome = plan_selective_reassign(
            &receipt,
            &allocations,
            2,
            &invoice_b,
            &invoice_c,
            None, // full 40.00 reassigned
            "Reassign misapplied 40.00 from Invoice B to Invoice C",
            &approved_decision(),
            true,
        )
        .expect("selective reassignment to invoice C should succeed");

        assert_eq!(outcome.cash_amount_minor_after, 9_000);
        assert!(outcome.receipt_remains_posted);
        assert_eq!(outcome.released_invoice_residual_after, 4_000);
        assert_eq!(outcome.reassigned_invoice_residual_after, Some(2_000));
        assert_eq!(outcome.receipt_available_minor_after, 0);
        assert_eq!(outcome.remaining_reconciled_invoice_ids, vec![101, 103]);
        assert_eq!(
            outcome.linked_correction.action,
            AllocationCorrectionAction::Reassign
        );
        assert_eq!(outcome.linked_correction.reassigned_invoice_id, Some(103));
        assert_eq!(outcome.linked_correction.reassigned_minor, 4_000);
    }

    #[test]
    fn partial_reassignment_leaves_remainder_available_on_receipt() {
        let receipt = receipt_90_fully_applied();
        let allocations = allocations_a50_b40();
        let invoice_b = invoice_b_paid_40();
        let invoice_c = InvoiceBalanceSnapshot {
            invoice_id: 103,
            move_line_id: 1003,
            partner_id: 10,
            currency_id: 1,
            account_id: 30,
            total_minor: 2_500,
            residual_minor: 2_500,
            is_posted: true,
        };

        let outcome = plan_selective_reassign(
            &receipt,
            &allocations,
            2,
            &invoice_b,
            &invoice_c,
            Some(25.0),
            "Reassign 25.00 to Invoice C and hold 15.00 unapplied",
            &approved_decision(),
            true,
        )
        .expect("partial reassignment should succeed");

        assert_eq!(outcome.cash_amount_minor_after, 9_000);
        assert_eq!(outcome.released_invoice_residual_after, 4_000);
        assert_eq!(outcome.reassigned_invoice_residual_after, Some(0));
        assert_eq!(outcome.receipt_available_minor_after, 1_500);
        assert_eq!(outcome.remaining_reconciled_invoice_ids, vec![101, 103]);
    }

    #[test]
    fn enforces_reason_approval_open_period_sod_and_bank_owned_guards() {
        let receipt = receipt_90_fully_applied();
        let allocations = allocations_a50_b40();
        let invoice_b = invoice_b_paid_40();

        // 1. Missing / blank / short reason rejected.
        assert!(plan_selective_release(
            &receipt,
            &allocations,
            2,
            &invoice_b,
            "  ",
            &approved_decision(),
            true
        )
        .is_err());

        // 2. Unapproved decision rejected.
        let mut unapproved = approved_decision();
        unapproved.is_approved = false;
        assert!(plan_selective_release(
            &receipt,
            &allocations,
            2,
            &invoice_b,
            "Valid reason",
            &unapproved,
            true
        )
        .is_err());

        // 3. Self-approval rejected when SoD enforced.
        let mut self_approved = approved_decision();
        self_approved.approved_by = self_approved.requested_by.clone();
        assert!(plan_selective_release(
            &receipt,
            &allocations,
            2,
            &invoice_b,
            "Valid reason",
            &self_approved,
            true
        )
        .is_err());

        // 4. Closed accounting period rejected.
        assert!(plan_selective_release(
            &receipt,
            &allocations,
            2,
            &invoice_b,
            "Valid reason",
            &approved_decision(),
            false
        )
        .is_err());

        // 5. Bank-owned receipt rejected (must use specialized bank settlement reversal).
        let mut bank_receipt = receipt.clone();
        bank_receipt.is_bank_owned = true;
        assert!(plan_selective_release(
            &bank_receipt,
            &allocations,
            2,
            &invoice_b,
            "Valid reason",
            &approved_decision(),
            true
        )
        .is_err());

        // 6. Already-released allocation cannot be released a second time.
        let mut reversed = allocations.clone();
        reversed[1].is_reversed = true;
        assert!(plan_selective_release(
            &receipt,
            &reversed,
            2,
            &invoice_b,
            "Valid reason",
            &approved_decision(),
            true
        )
        .is_err());
    }

    #[test]
    fn releasing_one_payment_on_multi_payment_invoice_reopens_only_its_share() {
        let receipt = receipt_90_fully_applied();
        let allocations = allocations_a50_b40();
        // Invoice B originally 100.00: 60.00 paid by Receipt 1, 40.00 paid by this receipt.
        let multi_paid_invoice_b = InvoiceBalanceSnapshot {
            invoice_id: 102,
            move_line_id: 1002,
            partner_id: 10,
            currency_id: 1,
            account_id: 30,
            total_minor: 10_000,
            residual_minor: 0,
            is_posted: true,
        };

        let outcome = plan_selective_release(
            &receipt,
            &allocations,
            2,
            &multi_paid_invoice_b,
            "Release only this receipt's 40.00 share on invoice B",
            &approved_decision(),
            true,
        )
        .expect("releasing 40 share on 100 invoice should succeed");

        assert_eq!(outcome.released_invoice_residual_after, 4_000);
        // Not fully reopened because Receipt 1's 60.00 remains applied!
        assert!(!outcome.released_invoice_fully_reopened);
        assert_eq!(outcome.receipt_available_minor_after, 4_000);
    }

    #[test]
    fn parses_allocation_correction_directive_from_metadata() {
        let meta = serde_json::json!({
            "allocationCorrection": {
                "action": "release",
                "reconciliationId": 77,
                "reason": "Release misapplied invoice B",
                "approvalReference": "TASK-901",
                "approvedBy": "manager-1"
            }
        })
        .to_string();
        let parsed = parse_correction_directive(Some(&meta))
            .expect("valid directive should parse")
            .expect("directive present");
        assert_eq!(parsed.action, AllocationCorrectionAction::Release);
        assert_eq!(parsed.reconciliation_id, 77);
        assert_eq!(parsed.approval_reference, "TASK-901");

        // Regular allocation metadata without correction key returns None.
        assert_eq!(
            parse_correction_directive(Some(r#"{"note":"normal allocation"}"#)).expect("none"),
            None
        );
    }
}
