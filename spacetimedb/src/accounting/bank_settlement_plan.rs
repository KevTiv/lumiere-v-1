//! Reviewed bank settlement planning, partial/overpayment allocation math,
//! and exception-queue classification (FIN-01).
//!
//! Preserves exact currency minor-unit arithmetic via `accounting::money`.
//! Pure Rust domain logic with zero schema or reducer-signature changes so
//! pinned SpacetimeDB contracts remain 100% drift-free.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::money::{pilot_money_minor_units, validate_pilot_money_amount};

/// Metadata key on `AccountBankStatementLine.metadata` holding an optional
/// reviewed explicit per-line settlement plan.
pub(crate) const PLAN_META_KEY: &str = "bankSettlementPlan";

/// `accounting_operation_receipt.action_kind` for persisted per-line applied
/// amounts on non-exact (partial / overpayment) bank settlements.
pub(crate) const PLAN_RECEIPT_KIND: &str = "bank_settlement_allocation_plan";

/// Explicit per-move-line allocation reviewed by the accountant.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewedLineAllocation {
    pub move_line_id: u64,
    pub invoice_id: u64,
    /// Positive major-unit amount to apply to `move_line_id` at currency precision.
    pub applied_amount: f64,
}

/// Optional explicit settlement plan stored in `AccountBankStatementLine.metadata`
/// under [`PLAN_META_KEY`]. When absent, reviewed bank settlement runs the
/// existing exact-match path unchanged.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewedBankSettlementPlan {
    pub allocations: Vec<ReviewedLineAllocation>,
    /// Non-negative major-unit excess left identifiable and unapplied on the
    /// bank line and payment clearing account (e.g., 10.0 on a 110 receipt vs 100 balance).
    #[serde(default)]
    pub unapplied_amount: f64,
    /// Optional caller-supplied review idempotency token.
    #[serde(default)]
    pub idempotency_key: Option<String>,
}

/// Settlement mode produced by evaluating a bank line against open invoices.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BankSettlementMode {
    /// Bank amount equals the full open residual of every selected invoice line.
    ExactMatch,
    /// Bank amount is fully applied across explicit per-line amounts while at
    /// least one selected invoice retains a positive open residual.
    PartialSettlement,
    /// Bank amount exceeds the applied invoice amounts, leaving an identifiable
    /// unapplied credit/debit balance on the payment clearing line and bank line.
    OverpaymentWithUnapplied,
}

/// Exception queue classification for non-exact or blocked bank statement lines.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BankSettlementExceptionKind {
    /// Bank amount is below the selected open balance (short payment / partial).
    Short,
    /// Bank amount exceeds the selected open balance (overpayment / unapplied credit).
    Excess,
    /// Bank line has no matching selection or no eligible open documents.
    Unmatched,
    /// Mixed partners/accounts, currency mismatch, stale balance, or concurrent claim.
    Conflicting,
}

/// Actionable entry in the bank reconciliation exception queue.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BankLineExceptionEntry {
    pub line_id: u64,
    pub statement_id: u64,
    pub category: BankSettlementExceptionKind,
    pub bank_minor: i64,
    pub selected_open_minor: i64,
    pub difference_minor: i64,
    pub reason: String,
}

/// Read-only snapshot of a bank statement line for pure validation and classification.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BankLineSnapshot {
    pub line_id: u64,
    pub statement_id: u64,
    pub partner_id: Option<u64>,
    pub currency_id: u64,
    pub company_currency_id: u64,
    pub foreign_currency_id: Option<u64>,
    pub bank_minor: i64,
    pub is_reconciled: bool,
    pub has_active_payment: bool,
}

/// Read-only snapshot of an open receivable/payable invoice move line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OpenMoveLineSnapshot {
    pub line_id: u64,
    pub invoice_id: u64,
    pub partner_id: u64,
    pub account_id: u64,
    pub currency_id: u64,
    pub company_currency_id: u64,
    pub balance_minor: i64,
    pub residual_minor: i64,
    pub is_posted: bool,
    pub is_blocked: bool,
    pub is_reconcilable_account: bool,
    /// True when another *unreconciled* (in-flight/pending approval) bank line
    /// already claims this move line. Previously reconciled partial settlements
    /// do NOT set this flag when open residual remains.
    pub has_pending_bank_claim: bool,
}

/// Validated per-move-line allocation inside a transaction.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedLineSettlement {
    pub move_line_id: u64,
    pub invoice_id: u64,
    pub applied_minor: i64,
    pub residual_before_minor: i64,
    pub residual_after_minor: i64,
}

/// Aggregated per-invoice allocation inside a transaction.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedInvoiceSettlement {
    pub invoice_id: u64,
    pub applied_minor: i64,
    pub residual_after_minor: i64,
    pub fully_settled: bool,
}

/// Complete, verified bank settlement execution plan.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EvaluatedBankSettlementPlan {
    pub mode: BankSettlementMode,
    pub partner_id: u64,
    pub account_id: u64,
    pub bank_minor: i64,
    pub total_applied_minor: i64,
    pub unapplied_minor: i64,
    pub line_plans: Vec<PlannedLineSettlement>,
    pub invoice_plans: Vec<PlannedInvoiceSettlement>,
    pub decimal_places: u8,
}

/// Immutable receipt persisted in `accounting_operation_receipt` for non-exact
/// bank settlements so specialized bank reversal restores exact applied amounts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedBankSettlementPlan {
    pub payment_id: u64,
    pub bank_line_id: u64,
    pub mode: BankSettlementMode,
    pub decimal_places: u8,
    pub bank_minor: i64,
    pub total_applied_minor: i64,
    pub unapplied_minor: i64,
    pub lines: Vec<PlannedLineSettlement>,
}

/// Parse an optional [`ReviewedBankSettlementPlan`] from `AccountBankStatementLine.metadata`.
/// Returns `Ok(None)` when no plan key is present so exact-match behavior stays untouched.
pub(crate) fn parse_plan_from_metadata(
    metadata: Option<&str>,
) -> Result<Option<ReviewedBankSettlementPlan>, String> {
    let Some(raw) = metadata else {
        return Ok(None);
    };
    let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Ok(None);
    };
    let Some(value) = map.get(PLAN_META_KEY) else {
        return Ok(None);
    };
    if value.is_null() {
        return Ok(None);
    }
    let plan: ReviewedBankSettlementPlan = serde_json::from_value(value.clone())
        .map_err(|_| "invalid bank settlement allocation plan metadata".to_string())?;
    Ok(Some(plan))
}

/// Prevent tampering with `"bankSettlementPlan"` once a bank settlement attempt
/// is active or reconciled.
pub(crate) fn validate_plan_metadata_change(
    old: Option<&str>,
    new: Option<&str>,
    locked: bool,
) -> Result<(), String> {
    if !locked {
        if let Some(plan) = parse_plan_from_metadata(new)? {
            validate_plan_shape(&plan)?;
        }
        return Ok(());
    }
    let extract = |raw: Option<&str>| -> Option<serde_json::Value> {
        raw.and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
            .and_then(|v| v.as_object().and_then(|m| m.get(PLAN_META_KEY).cloned()))
    };
    if extract(old) != extract(new) {
        return Err(
            "bank settlement allocation plan cannot be edited during or after settlement"
                .to_string(),
        );
    }
    Ok(())
}

fn validate_plan_shape(plan: &ReviewedBankSettlementPlan) -> Result<(), String> {
    if plan.allocations.is_empty() {
        return Err("bank settlement plan must allocate at least one invoice line".to_string());
    }
    validate_pilot_money_amount("unapplied amount", plan.unapplied_amount)?;
    if plan.unapplied_amount < 0.0 {
        return Err("bank settlement unapplied amount cannot be negative".to_string());
    }
    if let Some(key) = &plan.idempotency_key {
        let trimmed = key.trim();
        if trimmed.is_empty() || trimmed != key || key.len() > 256 {
            return Err(
                "bank settlement plan idempotency key must be trimmed and at most 256 bytes"
                    .to_string(),
            );
        }
    }
    let mut seen_lines = BTreeSet::new();
    for item in &plan.allocations {
        if item.move_line_id == 0 || item.invoice_id == 0 {
            return Err("bank settlement plan line and invoice ids must be nonzero".to_string());
        }
        if !seen_lines.insert(item.move_line_id) {
            return Err("bank settlement plan contains duplicate move line ids".to_string());
        }
        validate_pilot_money_amount("applied amount", item.applied_amount)?;
        if item.applied_amount <= 0.0 {
            return Err("bank settlement per-line applied amount must be positive".to_string());
        }
    }
    Ok(())
}

/// Evaluate and validate a bank settlement against live open move-line balances
/// inside the transaction.
///
/// - When `explicit_plan` is `None`: enforces the exact-match invariant
///   (`expected_residual_major == 0.0` and `sum(open_residuals) == bank_minor`).
/// - When `explicit_plan` is `Some`: verifies each explicit per-line applied
///   amount against live residuals (`0 < applied <= current_residual`), verifies
///   `sum(applied) + unapplied == bank_minor.abs()`, and verifies `expected_residual_major`
///   matches the signed unapplied residual (`+unapplied` inbound, `-unapplied` outbound).
pub fn evaluate_bank_settlement_plan(
    bank_line: &BankLineSnapshot,
    selected_lines: &[OpenMoveLineSnapshot],
    explicit_plan: Option<&ReviewedBankSettlementPlan>,
    expected_residual_major: f64,
    decimals: u8,
) -> Result<EvaluatedBankSettlementPlan, String> {
    if bank_line.bank_minor == 0 {
        return Err("bank settlement amount must be nonzero".to_string());
    }
    if bank_line.is_reconciled {
        return Err("line is already reconciled".to_string());
    }
    if bank_line.currency_id != bank_line.company_currency_id
        || bank_line.foreign_currency_id.is_some()
    {
        return Err(
            "bank settlement supports an active bank journal in company base currency only"
                .to_string(),
        );
    }
    if selected_lines.is_empty() {
        return Err("bank settlement requires at least one open invoice line".to_string());
    }

    let expected_residual_minor = pilot_money_minor_units(expected_residual_major, decimals)?;
    let bank_sign = bank_line.bank_minor.signum();
    let bank_abs = bank_line.bank_minor.abs();

    let mut seen_ids = BTreeSet::new();
    let mut partner_id = bank_line.partner_id;
    let mut account_id: Option<u64> = None;
    let mut open_by_line = BTreeMap::new();

    for row in selected_lines {
        if !seen_ids.insert(row.line_id) {
            return Err("move line ids must be unique".to_string());
        }
        if !row.is_posted || row.is_blocked || !row.is_reconcilable_account {
            return Err(
                "selection must contain posted, unblocked, reconcilable invoice items".to_string(),
            );
        }
        if row.has_pending_bank_claim {
            return Err(
                "selected records have an in-flight bank settlement on another line".to_string(),
            );
        }
        if row.currency_id != bank_line.company_currency_id
            || row.company_currency_id != bank_line.company_currency_id
        {
            return Err("selected invoice lines must match company base currency".to_string());
        }
        if partner_id.is_some_and(|id| id != row.partner_id) {
            return Err("bank settlement requires invoices for the same partner".to_string());
        }
        partner_id = Some(row.partner_id);
        if account_id.is_some_and(|id| id != row.account_id) {
            return Err("bank settlement requires one receivable or payable account".to_string());
        }
        account_id = Some(row.account_id);
        if row.balance_minor.signum() != bank_sign
            || row.residual_minor == 0
            || row.residual_minor.signum() != bank_sign
            || row.residual_minor.abs() > row.balance_minor.abs()
        {
            return Err(
                "selected invoice residual is stale or has the wrong direction".to_string(),
            );
        }
        open_by_line.insert(row.line_id, row);
    }

    let partner_id = partner_id.ok_or_else(|| "bank settlement partner is required".to_string())?;
    let account_id =
        account_id.ok_or_else(|| "bank settlement clearing account is required".to_string())?;

    let mut line_plans = Vec::with_capacity(selected_lines.len());
    let mut invoice_applied: BTreeMap<u64, i64> = BTreeMap::new();
    let mut invoice_residual_after: BTreeMap<u64, i64> = BTreeMap::new();
    let mut total_applied_minor = 0_i64;
    let unapplied_minor: i64;
    let mut any_line_partial = false;

    if let Some(plan) = explicit_plan {
        validate_plan_shape(plan)?;
        if plan.allocations.len() != open_by_line.len() {
            return Err(
                "bank settlement plan must match the exact selected move lines".to_string(),
            );
        }
        unapplied_minor = pilot_money_minor_units(plan.unapplied_amount, decimals)?;
        let expected_signed_unapplied = unapplied_minor
            .checked_mul(bank_sign)
            .ok_or_else(|| "bank settlement unapplied residual overflow".to_string())?;
        if expected_residual_minor != expected_signed_unapplied {
            return Err(
                "bank settlement residual parameter does not match the reviewed unapplied amount"
                    .to_string(),
            );
        }
        for item in &plan.allocations {
            let row = open_by_line.get(&item.move_line_id).ok_or_else(|| {
                "bank settlement plan references an unselected move line".to_string()
            })?;
            if row.invoice_id != item.invoice_id {
                return Err(
                    "bank settlement plan invoice id does not match move line parent".to_string(),
                );
            }
            let applied_minor = pilot_money_minor_units(item.applied_amount, decimals)?;
            let residual_before_abs = row.residual_minor.abs();
            if applied_minor <= 0 || applied_minor > residual_before_abs {
                return Err("applied amount exceeds current open invoice line residual".to_string());
            }
            let residual_after_abs = residual_before_abs
                .checked_sub(applied_minor)
                .ok_or_else(|| "bank settlement residual underflow".to_string())?;
            if residual_after_abs > 0 {
                any_line_partial = true;
            }
            let residual_after_signed = residual_after_abs
                .checked_mul(bank_sign)
                .ok_or_else(|| "bank settlement signed residual overflow".to_string())?;
            total_applied_minor = total_applied_minor
                .checked_add(applied_minor)
                .ok_or_else(|| "bank settlement total overflow".to_string())?;

            let inv_entry = invoice_applied.entry(row.invoice_id).or_insert(0);
            *inv_entry = inv_entry
                .checked_add(applied_minor)
                .ok_or_else(|| "bank settlement invoice total overflow".to_string())?;
            let rem_entry = invoice_residual_after.entry(row.invoice_id).or_insert(0);
            *rem_entry = rem_entry
                .checked_add(residual_after_abs)
                .ok_or_else(|| "bank settlement invoice residual overflow".to_string())?;

            line_plans.push(PlannedLineSettlement {
                move_line_id: row.line_id,
                invoice_id: row.invoice_id,
                applied_minor,
                residual_before_minor: row.residual_minor,
                residual_after_minor: residual_after_signed,
            });
        }
        // An overpayment with unapplied cash should only remain when the
        // selected open invoices are satisfied (cannot simultaneously leave an
        // invoice unpaid and leave cash unapplied on the same receipt).
        if unapplied_minor > 0 && any_line_partial {
            return Err(
                "cannot leave unapplied overpayment credit while selected invoice balances remain open"
                    .to_string(),
            );
        }
        let accounted_minor = total_applied_minor
            .checked_add(unapplied_minor)
            .ok_or_else(|| "bank settlement total overflow".to_string())?;
        if accounted_minor != bank_abs {
            return Err(
                "applied invoice amounts plus unapplied residual must equal the bank amount"
                    .to_string(),
            );
        }
    } else {
        // Retain exact-match path unchanged.
        if expected_residual_minor != 0 {
            return Err("bank settlement requires an exact full-amount selection".to_string());
        }
        unapplied_minor = 0;
        for row in open_by_line.values() {
            let applied_minor = row.residual_minor.abs();
            total_applied_minor = total_applied_minor
                .checked_add(applied_minor)
                .ok_or_else(|| "bank settlement total overflow".to_string())?;
            let inv_entry = invoice_applied.entry(row.invoice_id).or_insert(0);
            *inv_entry = inv_entry
                .checked_add(applied_minor)
                .ok_or_else(|| "bank settlement invoice total overflow".to_string())?;
            invoice_residual_after.entry(row.invoice_id).or_insert(0);
            line_plans.push(PlannedLineSettlement {
                move_line_id: row.line_id,
                invoice_id: row.invoice_id,
                applied_minor,
                residual_before_minor: row.residual_minor,
                residual_after_minor: 0,
            });
        }
        if total_applied_minor != bank_abs {
            return Err(
                "selected invoice residuals must exactly equal the bank amount".to_string(),
            );
        }
    }

    line_plans.sort_unstable_by_key(|plan| plan.move_line_id);
    let invoice_plans = invoice_applied
        .into_iter()
        .map(|(invoice_id, applied_minor)| {
            let residual_after_minor = invoice_residual_after
                .get(&invoice_id)
                .copied()
                .unwrap_or(0);
            PlannedInvoiceSettlement {
                invoice_id,
                applied_minor,
                residual_after_minor,
                fully_settled: residual_after_minor == 0,
            }
        })
        .collect();

    let mode = if unapplied_minor > 0 {
        BankSettlementMode::OverpaymentWithUnapplied
    } else if any_line_partial {
        BankSettlementMode::PartialSettlement
    } else {
        BankSettlementMode::ExactMatch
    };

    Ok(EvaluatedBankSettlementPlan {
        mode,
        partner_id,
        account_id,
        bank_minor: bank_line.bank_minor,
        total_applied_minor,
        unapplied_minor,
        line_plans,
        invoice_plans,
        decimal_places: decimals,
    })
}

/// Classify a bank statement line for the reconciliation exception queue:
/// - `Conflicting`: currency/FX mismatch, mixed partners, mixed accounts,
///   blocked/unposted/stale lines, or concurrent pending claim.
/// - `Unmatched`: open bank line with no selection and/or no eligible candidates.
/// - `Short`: bank amount is less than selected open invoice residuals.
/// - `Excess`: bank amount exceeds selected open invoice residuals, or a
///   reconciled bank line still holds an unapplied overpayment residual.
/// - `None`: exact match ready (or reconciled with zero unapplied residual).
pub fn classify_bank_line_exception(
    bank_line: &BankLineSnapshot,
    selected_lines: &[OpenMoveLineSnapshot],
    eligible_candidate_count: usize,
    settled_unapplied_minor: i64,
) -> Option<BankLineExceptionEntry> {
    if bank_line.is_reconciled {
        if settled_unapplied_minor.abs() > 0 {
            return Some(BankLineExceptionEntry {
                line_id: bank_line.line_id,
                statement_id: bank_line.statement_id,
                category: BankSettlementExceptionKind::Excess,
                bank_minor: bank_line.bank_minor,
                selected_open_minor: bank_line.bank_minor.abs() - settled_unapplied_minor.abs(),
                difference_minor: settled_unapplied_minor,
                reason: "settled receipt retains identifiable unapplied overpayment credit"
                    .to_string(),
            });
        }
        return None;
    }

    if bank_line.bank_minor == 0 {
        return Some(BankLineExceptionEntry {
            line_id: bank_line.line_id,
            statement_id: bank_line.statement_id,
            category: BankSettlementExceptionKind::Conflicting,
            bank_minor: 0,
            selected_open_minor: 0,
            difference_minor: 0,
            reason: "bank line amount is zero".to_string(),
        });
    }

    if bank_line.currency_id != bank_line.company_currency_id
        || bank_line.foreign_currency_id.is_some()
    {
        return Some(BankLineExceptionEntry {
            line_id: bank_line.line_id,
            statement_id: bank_line.statement_id,
            category: BankSettlementExceptionKind::Conflicting,
            bank_minor: bank_line.bank_minor,
            selected_open_minor: 0,
            difference_minor: bank_line.bank_minor,
            reason: "foreign-currency bank line requires FX review".to_string(),
        });
    }

    if selected_lines.is_empty() {
        return Some(BankLineExceptionEntry {
            line_id: bank_line.line_id,
            statement_id: bank_line.statement_id,
            category: BankSettlementExceptionKind::Unmatched,
            bank_minor: bank_line.bank_minor,
            selected_open_minor: 0,
            difference_minor: bank_line.bank_minor,
            reason: if eligible_candidate_count == 0 {
                "no eligible open invoices or bills match this bank line".to_string()
            } else {
                "bank line awaits match selection".to_string()
            },
        });
    }

    let bank_sign = bank_line.bank_minor.signum();
    let mut seen_ids = BTreeSet::new();
    let mut partners = BTreeSet::new();
    let mut accounts = BTreeSet::new();
    let mut selected_open_minor = 0_i64;

    if let Some(pid) = bank_line.partner_id {
        partners.insert(pid);
    }

    for row in selected_lines {
        if !seen_ids.insert(row.line_id) {
            return Some(BankLineExceptionEntry {
                line_id: bank_line.line_id,
                statement_id: bank_line.statement_id,
                category: BankSettlementExceptionKind::Conflicting,
                bank_minor: bank_line.bank_minor,
                selected_open_minor,
                difference_minor: bank_line.bank_minor - selected_open_minor,
                reason: "duplicate move line in selection".to_string(),
            });
        }
        if !row.is_posted
            || row.is_blocked
            || !row.is_reconcilable_account
            || row.has_pending_bank_claim
            || row.currency_id != bank_line.company_currency_id
            || row.company_currency_id != bank_line.company_currency_id
            || row.residual_minor == 0
            || row.residual_minor.signum() != bank_sign
            || row.residual_minor.abs() > row.balance_minor.abs()
        {
            return Some(BankLineExceptionEntry {
                line_id: bank_line.line_id,
                statement_id: bank_line.statement_id,
                category: BankSettlementExceptionKind::Conflicting,
                bank_minor: bank_line.bank_minor,
                selected_open_minor,
                difference_minor: bank_line.bank_minor - selected_open_minor,
                reason: "selection contains blocked, foreign, stale, or concurrently claimed items"
                    .to_string(),
            });
        }
        partners.insert(row.partner_id);
        accounts.insert(row.account_id);
        selected_open_minor = selected_open_minor.saturating_add(row.residual_minor);
    }

    if partners.len() > 1 {
        return Some(BankLineExceptionEntry {
            line_id: bank_line.line_id,
            statement_id: bank_line.statement_id,
            category: BankSettlementExceptionKind::Conflicting,
            bank_minor: bank_line.bank_minor,
            selected_open_minor,
            difference_minor: bank_line.bank_minor - selected_open_minor,
            reason: "selected items belong to different partners".to_string(),
        });
    }
    if accounts.len() > 1 {
        return Some(BankLineExceptionEntry {
            line_id: bank_line.line_id,
            statement_id: bank_line.statement_id,
            category: BankSettlementExceptionKind::Conflicting,
            bank_minor: bank_line.bank_minor,
            selected_open_minor,
            difference_minor: bank_line.bank_minor - selected_open_minor,
            reason: "selected items span multiple receivable or payable accounts".to_string(),
        });
    }

    let diff_minor = bank_line.bank_minor - selected_open_minor;
    if diff_minor == 0 {
        return None;
    }

    if selected_open_minor.abs() > bank_line.bank_minor.abs() {
        Some(BankLineExceptionEntry {
            line_id: bank_line.line_id,
            statement_id: bank_line.statement_id,
            category: BankSettlementExceptionKind::Short,
            bank_minor: bank_line.bank_minor,
            selected_open_minor,
            difference_minor: diff_minor,
            reason: "bank amount is less than selected invoice balance (partial settlement review)"
                .to_string(),
        })
    } else {
        Some(BankLineExceptionEntry {
            line_id: bank_line.line_id,
            statement_id: bank_line.statement_id,
            category: BankSettlementExceptionKind::Excess,
            bank_minor: bank_line.bank_minor,
            selected_open_minor,
            difference_minor: diff_minor,
            reason: "bank amount exceeds selected invoice balance (unapplied overpayment review)"
                .to_string(),
        })
    }
}

/// Verify that a bank-owned settlement (partial or overpayment) can be safely
/// reversed via the specialized bank settlement reversal path, returning exact
/// `(move_line_id, restored_residual_minor)` updates.
pub fn verify_bank_reversal_against_plan(
    plan: &PersistedBankSettlementPlan,
    current_line_residuals: &[(u64, i64)],
    current_clearing_residual_minor: i64,
) -> Result<Vec<(u64, i64)>, String> {
    if current_clearing_residual_minor.abs() != plan.unapplied_minor {
        return Err(
            "bank reversal clearing residual no longer matches the persisted unapplied amount"
                .to_string(),
        );
    }
    let current_map: BTreeMap<u64, i64> = current_line_residuals.iter().copied().collect();
    let mut restorations = Vec::with_capacity(plan.lines.len());
    let mut sum_applied = 0_i64;
    for line in &plan.lines {
        let Some(&current_residual) = current_map.get(&line.move_line_id) else {
            return Err("bank reversal invoice line missing from current ledger state".to_string());
        };
        if current_residual != line.residual_after_minor {
            return Err(
                "bank reversal invoice residual changed after this bank settlement".to_string(),
            );
        }
        sum_applied = sum_applied
            .checked_add(line.applied_minor)
            .ok_or_else(|| "bank reversal total overflow".to_string())?;
        restorations.push((line.move_line_id, line.residual_before_minor));
    }
    if sum_applied != plan.total_applied_minor
        || sum_applied.checked_add(plan.unapplied_minor) != Some(plan.bank_minor.abs())
    {
        return Err(
            "bank reversal persisted allocation plan does not reconcile to the bank payment"
                .to_string(),
        );
    }
    Ok(restorations)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Lightweight transactional bank settlement state machine used to prove
    /// multi-step FIN-01 invariants (partial 60+40, overpayment 110->100+10,
    /// duplicate import, stale approval, lost response, and bank-owned reversal).
    #[derive(Default)]
    struct SettlementLedgerHarness {
        decimals: u8,
        imports: BTreeMap<String, (String, u64)>,
        next_import_id: u64,
        next_payment_id: u64,
        bank_lines: BTreeMap<u64, BankLineSnapshot>,
        bank_line_unapplied: BTreeMap<u64, i64>,
        open_lines: BTreeMap<u64, OpenMoveLineSnapshot>,
        payments: BTreeMap<u64, HarnessPayment>,
        receipts: BTreeMap<String, (String, u64)>,
        persisted_plans: BTreeMap<u64, PersistedBankSettlementPlan>,
    }

    #[derive(Clone, Debug)]
    struct HarnessPayment {
        bank_line_id: u64,
        amount_minor: i64,
        clearing_residual_minor: i64,
        posted: bool,
        reversed: bool,
        reviewed_snapshot_residuals: BTreeMap<u64, i64>,
        evaluated: EvaluatedBankSettlementPlan,
    }

    impl SettlementLedgerHarness {
        fn new(decimals: u8) -> Self {
            Self {
                decimals,
                ..Self::default()
            }
        }

        fn stage_import(&mut self, key: &str, payload: &str) -> Result<u64, String> {
            if let Some((existing_payload, id)) = self.imports.get(key) {
                if existing_payload != payload {
                    return Err("idempotency key already used with different import".to_string());
                }
                return Ok(*id);
            }
            self.next_import_id += 1;
            let id = self.next_import_id;
            self.imports
                .insert(key.to_string(), (payload.to_string(), id));
            Ok(id)
        }

        fn submit_settlement(
            &mut self,
            bank_line_id: u64,
            move_line_ids: &[u64],
            explicit_plan: Option<&ReviewedBankSettlementPlan>,
            expected_residual_major: f64,
            require_approval: bool,
        ) -> Result<u64, String> {
            let receipt_key = format!("bank-line:{bank_line_id}:attempt:1");
            let fingerprint = format!(
                "{bank_line_id}:{move_line_ids:?}:{:?}:{}",
                explicit_plan,
                expected_residual_major.to_bits()
            );
            if let Some((saved_fp, payment_id)) = self.receipts.get(&receipt_key) {
                if saved_fp != &fingerprint {
                    return Err(
                        "idempotency key already used with different settlement".to_string()
                    );
                }
                // Lost response / retry: never creates a second payment.
                return Ok(*payment_id);
            }

            let bank_line = self
                .bank_lines
                .get(&bank_line_id)
                .cloned()
                .ok_or_else(|| "bank line missing".to_string())?;
            let selected: Vec<OpenMoveLineSnapshot> = move_line_ids
                .iter()
                .map(|id| {
                    self.open_lines
                        .get(id)
                        .cloned()
                        .ok_or_else(|| "open line missing".to_string())
                })
                .collect::<Result<_, _>>()?;

            let evaluated = evaluate_bank_settlement_plan(
                &bank_line,
                &selected,
                explicit_plan,
                expected_residual_major,
                self.decimals,
            )?;

            self.next_payment_id += 1;
            let payment_id = self.next_payment_id;
            let reviewed_snapshot_residuals = evaluated
                .line_plans
                .iter()
                .map(|p| (p.move_line_id, p.residual_before_minor))
                .collect();

            self.payments.insert(
                payment_id,
                HarnessPayment {
                    bank_line_id,
                    amount_minor: evaluated.bank_minor.abs(),
                    clearing_residual_minor: evaluated.bank_minor.abs(),
                    posted: false,
                    reversed: false,
                    reviewed_snapshot_residuals,
                    evaluated,
                },
            );
            self.receipts.insert(receipt_key, (fingerprint, payment_id));
            if let Some(bl) = self.bank_lines.get_mut(&bank_line_id) {
                bl.has_active_payment = true;
            }
            if !require_approval {
                self.approve_and_complete(payment_id)?;
            } else {
                // Mark pending claims on lines while awaiting approval.
                for id in move_line_ids {
                    if let Some(line) = self.open_lines.get_mut(id) {
                        line.has_pending_bank_claim = true;
                    }
                }
            }
            Ok(payment_id)
        }

        fn approve_and_complete(&mut self, payment_id: u64) -> Result<(), String> {
            let payment = self
                .payments
                .get(&payment_id)
                .cloned()
                .ok_or_else(|| "payment missing".to_string())?;
            if payment.posted {
                // Idempotent replay of completion creates no second payment or double deduction.
                return Ok(());
            }
            // Re-verify live open balances inside the transaction before posting!
            for (line_id, expected_before) in &payment.reviewed_snapshot_residuals {
                let live = self
                    .open_lines
                    .get(line_id)
                    .ok_or_else(|| "invoice line missing at approval".to_string())?;
                if live.residual_minor != *expected_before {
                    return Err(
                        "stale approval rejected: invoice balance changed after review".to_string(),
                    );
                }
            }
            for lp in &payment.evaluated.line_plans {
                if let Some(line) = self.open_lines.get_mut(&lp.move_line_id) {
                    line.residual_minor = lp.residual_after_minor;
                    line.has_pending_bank_claim = false;
                }
            }
            if let Some(p) = self.payments.get_mut(&payment_id) {
                p.posted = true;
                p.clearing_residual_minor = p.evaluated.unapplied_minor;
            }
            if let Some(bl) = self.bank_lines.get_mut(&payment.bank_line_id) {
                bl.is_reconciled = true;
                let signed_unapplied =
                    payment.evaluated.unapplied_minor * payment.evaluated.bank_minor.signum();
                self.bank_line_unapplied
                    .insert(bl.line_id, signed_unapplied);
            }
            self.persisted_plans.insert(
                payment_id,
                PersistedBankSettlementPlan {
                    payment_id,
                    bank_line_id: payment.bank_line_id,
                    mode: payment.evaluated.mode,
                    decimal_places: self.decimals,
                    bank_minor: payment.evaluated.bank_minor,
                    total_applied_minor: payment.evaluated.total_applied_minor,
                    unapplied_minor: payment.evaluated.unapplied_minor,
                    lines: payment.evaluated.line_plans.clone(),
                },
            );
            Ok(())
        }

        fn reverse_bank_owned(&mut self, payment_id: u64) -> Result<(), String> {
            let plan = self
                .persisted_plans
                .get(&payment_id)
                .cloned()
                .ok_or_else(|| "persisted bank plan missing".to_string())?;
            let payment = self
                .payments
                .get(&payment_id)
                .cloned()
                .ok_or_else(|| "payment missing".to_string())?;
            let current_residuals: Vec<(u64, i64)> = plan
                .lines
                .iter()
                .filter_map(|l| {
                    self.open_lines
                        .get(&l.move_line_id)
                        .map(|row| (l.move_line_id, row.residual_minor))
                })
                .collect();
            let restorations = verify_bank_reversal_against_plan(
                &plan,
                &current_residuals,
                payment.clearing_residual_minor,
            )?;
            for (line_id, restored_minor) in restorations {
                if let Some(line) = self.open_lines.get_mut(&line_id) {
                    line.residual_minor = restored_minor;
                }
            }
            if let Some(p) = self.payments.get_mut(&payment_id) {
                p.reversed = true;
                p.clearing_residual_minor = 0;
            }
            if let Some(bl) = self.bank_lines.get_mut(&plan.bank_line_id) {
                bl.is_reconciled = false;
                bl.has_active_payment = false;
                self.bank_line_unapplied.remove(&bl.line_id);
            }
            Ok(())
        }
    }

    fn sample_open_line(line_id: u64, invoice_id: u64, balance_minor: i64) -> OpenMoveLineSnapshot {
        OpenMoveLineSnapshot {
            line_id,
            invoice_id,
            partner_id: 50,
            account_id: 30,
            currency_id: 7,
            company_currency_id: 7,
            balance_minor,
            residual_minor: balance_minor,
            is_posted: true,
            is_blocked: false,
            is_reconcilable_account: true,
            has_pending_bank_claim: false,
        }
    }

    fn sample_bank_line(line_id: u64, bank_minor: i64) -> BankLineSnapshot {
        BankLineSnapshot {
            line_id,
            statement_id: 2,
            partner_id: Some(50),
            currency_id: 7,
            company_currency_id: 7,
            foreign_currency_id: None,
            bank_minor,
            is_reconciled: false,
            has_active_payment: false,
        }
    }

    #[test]
    fn exact_match_path_is_retained_unchanged() {
        let mut harness = SettlementLedgerHarness::new(2);
        harness
            .open_lines
            .insert(40, sample_open_line(40, 20, 6_000));
        harness
            .open_lines
            .insert(41, sample_open_line(41, 21, 4_000));
        harness.bank_lines.insert(10, sample_bank_line(10, 10_000));

        let payment_id = harness
            .submit_settlement(10, &[40, 41], None, 0.0, false)
            .expect("exact match should settle");

        assert_eq!(harness.payments.len(), 1);
        assert_eq!(
            harness.payments[&payment_id].evaluated.mode,
            BankSettlementMode::ExactMatch
        );
        assert_eq!(harness.payments[&payment_id].clearing_residual_minor, 0);
        assert_eq!(harness.open_lines[&40].residual_minor, 0);
        assert_eq!(harness.open_lines[&41].residual_minor, 0);
        assert!(harness.bank_lines[&10].is_reconciled);
    }

    #[test]
    fn partial_settlement_applies_60_against_100_and_later_40() {
        let mut harness = SettlementLedgerHarness::new(2);
        harness
            .open_lines
            .insert(40, sample_open_line(40, 20, 10_000));
        harness.bank_lines.insert(10, sample_bank_line(10, 6_000));
        harness.bank_lines.insert(11, sample_bank_line(11, 4_000));

        // First partial settlement: 60 against 100
        let plan_60 = ReviewedBankSettlementPlan {
            allocations: vec![ReviewedLineAllocation {
                move_line_id: 40,
                invoice_id: 20,
                applied_amount: 60.0,
            }],
            unapplied_amount: 0.0,
            idempotency_key: Some("partial-1".to_string()),
        };
        let p1 = harness
            .submit_settlement(10, &[40], Some(&plan_60), 0.0, false)
            .expect("first partial settlement of 60 should succeed");

        assert_eq!(
            harness.payments[&p1].evaluated.mode,
            BankSettlementMode::PartialSettlement
        );
        assert_eq!(harness.payments[&p1].amount_minor, 6_000);
        assert_eq!(harness.payments[&p1].clearing_residual_minor, 0);
        assert_eq!(harness.open_lines[&40].residual_minor, 4_000);
        assert!(harness.bank_lines[&10].is_reconciled);
        assert_eq!(harness.bank_line_unapplied[&10], 0);

        // Second settlement: 40 against remaining 40 (works via exact-match OR explicit plan!)
        let p2 = harness
            .submit_settlement(11, &[40], None, 0.0, false)
            .expect("second settlement of remaining 40 should succeed");

        assert_ne!(p1, p2);
        assert_eq!(harness.payments.len(), 2);
        assert_eq!(harness.payments[&p2].amount_minor, 4_000);
        assert_eq!(harness.open_lines[&40].residual_minor, 0);
        assert!(harness.bank_lines[&11].is_reconciled);
    }

    #[test]
    fn overpayment_110_against_100_leaves_10_identifiable_and_unapplied_and_reverses_cleanly() {
        let mut harness = SettlementLedgerHarness::new(2);
        harness
            .open_lines
            .insert(40, sample_open_line(40, 20, 10_000));
        harness.bank_lines.insert(10, sample_bank_line(10, 11_000));

        let plan_110 = ReviewedBankSettlementPlan {
            allocations: vec![ReviewedLineAllocation {
                move_line_id: 40,
                invoice_id: 20,
                applied_amount: 100.0,
            }],
            unapplied_amount: 10.0,
            idempotency_key: Some("overpay-1".to_string()),
        };

        // Reject if params.amount_residual disagrees with unapplied_amount.
        assert!(harness
            .submit_settlement(10, &[40], Some(&plan_110), 0.0, false)
            .is_err());
        assert!(harness.payments.is_empty());

        let payment_id = harness
            .submit_settlement(10, &[40], Some(&plan_110), 10.0, false)
            .expect("overpayment settlement should succeed");

        assert_eq!(
            harness.payments[&payment_id].evaluated.mode,
            BankSettlementMode::OverpaymentWithUnapplied
        );
        // Full 110 cash receipt booked, 100 applied to invoice, 10 identifiable and unapplied!
        assert_eq!(harness.payments[&payment_id].amount_minor, 11_000);
        assert_eq!(harness.payments[&payment_id].clearing_residual_minor, 1_000);
        assert_eq!(harness.open_lines[&40].residual_minor, 0);
        assert!(harness.bank_lines[&10].is_reconciled);
        assert_eq!(harness.bank_line_unapplied[&10], 1_000);

        // Exception queue still surfaces the settled line's unapplied overpayment credit!
        let exc = classify_bank_line_exception(&harness.bank_lines[&10], &[], 0, 1_000)
            .expect("settled overpayment must remain identifiable in excess queue");
        assert_eq!(exc.category, BankSettlementExceptionKind::Excess);
        assert_eq!(exc.difference_minor, 1_000);

        // Specialized bank-owned reversal restores invoice to 100 and clears the 10 unapplied!
        harness
            .reverse_bank_owned(payment_id)
            .expect("bank-owned overpayment reversal should succeed");
        assert!(harness.payments[&payment_id].reversed);
        assert_eq!(harness.payments[&payment_id].clearing_residual_minor, 0);
        assert_eq!(harness.open_lines[&40].residual_minor, 10_000);
        assert!(!harness.bank_lines[&10].is_reconciled);
    }

    #[test]
    fn duplicate_import_stale_approval_and_lost_response_create_no_second_payment() {
        let mut harness = SettlementLedgerHarness::new(2);

        // 1. Duplicate import: same key + payload replays; same key + different payload fails closed.
        let import_1 = harness
            .stage_import("stmt-jan-2026", "row1:60.00")
            .expect("first import");
        let import_2 = harness
            .stage_import("stmt-jan-2026", "row1:60.00")
            .expect("replay import");
        assert_eq!(import_1, import_2);
        assert!(harness.stage_import("stmt-jan-2026", "row1:61.00").is_err());

        // 2. Lost response on submission: retrying identical settlement returns the same single payment.
        harness
            .open_lines
            .insert(40, sample_open_line(40, 20, 10_000));
        harness.bank_lines.insert(10, sample_bank_line(10, 6_000));
        let plan_60 = ReviewedBankSettlementPlan {
            allocations: vec![ReviewedLineAllocation {
                move_line_id: 40,
                invoice_id: 20,
                applied_amount: 60.0,
            }],
            unapplied_amount: 0.0,
            idempotency_key: Some("lost-resp-1".to_string()),
        };
        let p_first = harness
            .submit_settlement(10, &[40], Some(&plan_60), 0.0, true)
            .expect("initial approval-gated submission");
        let p_retry = harness
            .submit_settlement(10, &[40], Some(&plan_60), 0.0, true)
            .expect("lost-response retry must replay");
        assert_eq!(p_first, p_retry);
        assert_eq!(harness.payments.len(), 1);

        // Concurrent second bank line claiming the same line while approval is pending is rejected!
        harness.bank_lines.insert(11, sample_bank_line(11, 4_000));
        assert!(harness
            .submit_settlement(11, &[40], None, 0.0, false)
            .is_err());
        assert_eq!(harness.payments.len(), 1);

        // 3. Stale approval: invoice balance drifts (another process settled 70 leaving 30) before approval executes.
        harness
            .open_lines
            .get_mut(&40)
            .expect("line 40")
            .residual_minor = 3_000;
        let approval_err = harness.approve_and_complete(p_first);
        assert!(approval_err.is_err());
        assert_eq!(harness.payments.len(), 1);
        assert!(!harness.payments[&p_first].posted);
        assert!(!harness.bank_lines[&10].is_reconciled);
        assert_eq!(harness.open_lines[&40].residual_minor, 3_000);
    }

    #[test]
    fn currency_precision_and_exception_queue_classification_are_exact() {
        // 3-decimal currency (e.g. KWD): exact 0.001 precision preserved.
        let bank_3dp = sample_bank_line(10, 100_001);
        let open_3dp = sample_open_line(40, 20, 100_001);
        let exact = evaluate_bank_settlement_plan(&bank_3dp, &[open_3dp.clone()], None, 0.0, 3)
            .expect("3dp exact match should succeed");
        assert_eq!(exact.total_applied_minor, 100_001);

        // Sub-minor-unit precision (0.001 on 2dp currency) must fail closed.
        let bad_plan = ReviewedBankSettlementPlan {
            allocations: vec![ReviewedLineAllocation {
                move_line_id: 40,
                invoice_id: 20,
                applied_amount: 50.001,
            }],
            unapplied_amount: 0.0,
            idempotency_key: None,
        };
        assert!(evaluate_bank_settlement_plan(
            &sample_bank_line(10, 5_000),
            &[sample_open_line(40, 20, 10_000)],
            Some(&bad_plan),
            0.0,
            2,
        )
        .is_err());

        // Exception queue categories:
        // Short
        let short = classify_bank_line_exception(
            &sample_bank_line(1, 6_000),
            &[sample_open_line(40, 20, 10_000)],
            1,
            0,
        )
        .expect("short exception");
        assert_eq!(short.category, BankSettlementExceptionKind::Short);
        assert_eq!(short.difference_minor, -4_000);

        // Excess
        let excess = classify_bank_line_exception(
            &sample_bank_line(2, 11_000),
            &[sample_open_line(40, 20, 10_000)],
            1,
            0,
        )
        .expect("excess exception");
        assert_eq!(excess.category, BankSettlementExceptionKind::Excess);
        assert_eq!(excess.difference_minor, 1_000);

        // Unmatched
        let unmatched = classify_bank_line_exception(&sample_bank_line(3, 5_000), &[], 0, 0)
            .expect("unmatched exception");
        assert_eq!(unmatched.category, BankSettlementExceptionKind::Unmatched);

        // Conflicting (mixed partners, FX, pending claim)
        let mut other_partner = sample_open_line(41, 21, 5_000);
        other_partner.partner_id = 99;
        let conflicting_partner = classify_bank_line_exception(
            &sample_bank_line(4, 15_000),
            &[sample_open_line(40, 20, 10_000), other_partner],
            2,
            0,
        )
        .expect("mixed partner conflict");
        assert_eq!(
            conflicting_partner.category,
            BankSettlementExceptionKind::Conflicting
        );

        let mut fx_bank = sample_bank_line(5, 5_000);
        fx_bank.foreign_currency_id = Some(8);
        let conflicting_fx =
            classify_bank_line_exception(&fx_bank, &[], 0, 0).expect("fx conflict");
        assert_eq!(
            conflicting_fx.category,
            BankSettlementExceptionKind::Conflicting
        );
    }

    #[test]
    fn cannot_leave_unapplied_credit_while_selected_invoice_remains_open() {
        let bad_split = ReviewedBankSettlementPlan {
            allocations: vec![ReviewedLineAllocation {
                move_line_id: 40,
                invoice_id: 20,
                applied_amount: 80.0,
            }],
            unapplied_amount: 20.0,
            idempotency_key: None,
        };
        assert!(evaluate_bank_settlement_plan(
            &sample_bank_line(10, 10_000),
            &[sample_open_line(40, 20, 10_000)],
            Some(&bad_split),
            20.0,
            2,
        )
        .is_err());
    }
}
