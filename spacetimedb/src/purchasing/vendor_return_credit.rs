//! Pure bill-linked proportional vendor-credit engine for purchase returns (FIN-03).
//!
//! Links purchase return lines to canonical posted vendor bill lines, derives
//! proportional net and tax credits exclusively from posted bill amounts and
//! account identities, enforces cumulative repeat-return caps with exact
//! final-return remainder absorption, and fails closed for manual review on
//! ambiguous or incomplete legacy records.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use serde::{Deserialize, Serialize};

use crate::accounting::money::{pilot_money_minor_units, validate_pilot_money_amount};

/// Version tag stamped into vendor-credit `AccountMove.metadata`.
pub const VENDOR_RETURN_CREDIT_METADATA_VERSION: u32 = 1;

/// Tolerance for quantity equality/exhaustion checks on `f64` UoM quantities.
pub const QTY_EPSILON: f64 = 1e-6;

/// Tolerance for legacy price-unit matching when no PO line link exists.
pub const PRICE_EPSILON: f64 = 1e-6;

/// Explicit bill-line selection optionally passed in `CreateVendorCreditFromPurchaseReturnParams.metadata`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExplicitBillLineLink {
    pub purchase_return_line_id: u64,
    pub bill_line_id: u64,
}

/// Optional structured request metadata accepted inside `CreateVendorCreditFromPurchaseReturnParams.metadata`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct VendorCreditRequestMetadata {
    #[serde(default)]
    pub source_bill_id: Option<u64>,
    #[serde(default)]
    pub line_links: Vec<ExplicitBillLineLink>,
}

/// Persisted tax allocation recorded in `AccountMove.metadata` for exact repeat-return tracking.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct VendorCreditLineTaxAllocation {
    pub tax_id: u64,
    pub tax_group_id: Option<u64>,
    pub tax_account_id: u64,
    pub source_tax_line_id: Option<u64>,
    pub amount_doc_minor: i64,
    pub amount_ledger_minor: i64,
    pub base_doc_minor: i64,
}

/// Persisted per-bill-line allocation recorded in `AccountMove.metadata` for repeat-return conservation.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct VendorCreditLineAllocation {
    pub purchase_return_line_id: u64,
    pub purchase_order_line_id: Option<u64>,
    pub source_bill_id: u64,
    pub source_bill_line_id: u64,
    pub quantity: f64,
    pub subtotal_doc_minor: i64,
    pub subtotal_ledger_minor: i64,
    pub taxes: Vec<VendorCreditLineTaxAllocation>,
}

/// Canonical provenance payload persisted on vendor-credit `AccountMove.metadata`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct VendorCreditMoveMetadata {
    pub vendor_return_credit_version: u32,
    pub purchase_return_id: u64,
    pub purchase_order_id: Option<u64>,
    pub source_bill_id: u64,
    pub reversed_entry_id: u64,
    pub line_allocations: Vec<VendorCreditLineAllocation>,
}

/// Persisted provenance payload on each generated vendor-credit expense `AccountMoveLine.metadata`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct VendorCreditMoveLineMetadata {
    pub purchase_return_id: u64,
    pub purchase_return_line_id: u64,
    pub purchase_order_line_id: Option<u64>,
    pub source_bill_id: u64,
    pub source_bill_line_id: u64,
}

/// Persisted provenance payload on each generated vendor-credit tax `AccountMoveLine.metadata`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct VendorCreditTaxLineMetadata {
    pub purchase_return_id: u64,
    pub source_bill_id: u64,
    pub source_tax_line_id: Option<u64>,
    pub tax_id: u64,
}

/// Explicit fail-closed review reason when a purchase return cannot be credited automatically.
#[derive(Clone, Debug, PartialEq)]
pub enum VendorCreditBlockReason {
    MissingSourcePurchaseOrder,
    NoPostedBillForReturnLine {
        purchase_return_line_id: u64,
        purchase_order_line_id: Option<u64>,
    },
    MissingBillLineProvenance {
        purchase_return_line_id: u64,
        detail: String,
    },
    AmbiguousBillLineLinkage {
        purchase_return_line_id: u64,
        candidate_bill_line_ids: Vec<u64>,
    },
    MultipleSourceBillsInSingleReturn {
        bill_ids: Vec<u64>,
    },
    AmbiguousOrMissingPayableAccount {
        bill_id: u64,
        detail: String,
    },
    MissingExpenseAccount {
        bill_id: u64,
        bill_line_id: u64,
    },
    AmbiguousOrMissingTaxSplit {
        bill_id: u64,
        detail: String,
    },
    BillLineEconomicsMismatch {
        purchase_return_line_id: u64,
        bill_line_id: u64,
        detail: String,
    },
    AmbiguousPriorVendorCredit {
        bill_id: u64,
        credit_move_id: u64,
    },
    ReturnQuantityExceedsRemaining {
        purchase_return_line_id: u64,
        bill_line_id: u64,
        requested_qty: f64,
        remaining_qty: f64,
    },
    ReturnAmountExceedsRemaining {
        purchase_return_line_id: u64,
        bill_line_id: u64,
        detail: String,
    },
    InvalidCurrencyPrecision {
        currency_id: u64,
        decimals: u8,
    },
    InvalidNumericEvidence {
        detail: String,
    },
}

impl fmt::Display for VendorCreditBlockReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MissingSourcePurchaseOrder => write!(
                f,
                "manual review required: purchase return has no source purchase order to resolve a posted vendor bill"
            ),
            Self::NoPostedBillForReturnLine {
                purchase_return_line_id,
                purchase_order_line_id,
            } => write!(
                f,
                "manual review required: no posted vendor bill line is linked to purchase return line {purchase_return_line_id} (purchase_order_line_id={purchase_order_line_id:?})"
            ),
            Self::MissingBillLineProvenance {
                purchase_return_line_id,
                detail,
            } => write!(
                f,
                "manual review required: purchase return line {purchase_return_line_id} lacks canonical bill-line provenance ({detail})"
            ),
            Self::AmbiguousBillLineLinkage {
                purchase_return_line_id,
                candidate_bill_line_ids,
            } => write!(
                f,
                "manual review required: ambiguous legacy linkage for purchase return line {purchase_return_line_id}; candidate posted bill lines {candidate_bill_line_ids:?}"
            ),
            Self::MultipleSourceBillsInSingleReturn { bill_ids } => write!(
                f,
                "manual review required: purchase return spans multiple posted vendor bills {bill_ids:?}; split or resolve manually"
            ),
            Self::AmbiguousOrMissingPayableAccount { bill_id, detail } => write!(
                f,
                "manual review required: posted vendor bill {bill_id} has missing or ambiguous payable account ({detail})"
            ),
            Self::MissingExpenseAccount {
                bill_id,
                bill_line_id,
            } => write!(
                f,
                "manual review required: posted vendor bill {bill_id} line {bill_line_id} is missing a valid expense account identity"
            ),
            Self::AmbiguousOrMissingTaxSplit { bill_id, detail } => write!(
                f,
                "manual review required: posted vendor bill {bill_id} has missing or ambiguous posted tax splits ({detail})"
            ),
            Self::BillLineEconomicsMismatch {
                purchase_return_line_id,
                bill_line_id,
                detail,
            } => write!(
                f,
                "manual review required: return line {purchase_return_line_id} disagrees with posted bill line {bill_line_id} ({detail})"
            ),
            Self::AmbiguousPriorVendorCredit {
                bill_id,
                credit_move_id,
            } => write!(
                f,
                "manual review required: posted vendor bill {bill_id} has an existing unattributed vendor credit {credit_move_id} without line-level allocation metadata"
            ),
            Self::ReturnQuantityExceedsRemaining {
                purchase_return_line_id,
                bill_line_id,
                requested_qty,
                remaining_qty,
            } => write!(
                f,
                "return line {purchase_return_line_id} quantity {requested_qty:.4} exceeds remaining creditable quantity {remaining_qty:.4} on posted bill line {bill_line_id}"
            ),
            Self::ReturnAmountExceedsRemaining {
                purchase_return_line_id,
                bill_line_id,
                detail,
            } => write!(
                f,
                "return line {purchase_return_line_id} exceeds remaining creditable amount on posted bill line {bill_line_id} ({detail})"
            ),
            Self::InvalidCurrencyPrecision {
                currency_id,
                decimals,
            } => write!(
                f,
                "manual review required: currency {currency_id} has unsupported precision {decimals}"
            ),
            Self::InvalidNumericEvidence { detail } => {
                write!(f, "manual review required: invalid numeric evidence ({detail})")
            }
        }
    }
}

/// Snapshot of a single `AccountMoveLine` belonging to a posted vendor bill (`InInvoice`).
#[derive(Clone, Debug)]
pub struct BillMoveLineInput {
    pub id: u64,
    pub account_id: u64,
    pub is_payable: bool,
    pub name: String,
    pub quantity: f64,
    pub price_unit: f64,
    pub discount: f64,
    pub price_subtotal: f64,
    pub price_total: f64,
    pub debit: f64,
    pub credit: f64,
    pub tax_base_amount: f64,
    pub tax_line_id: Option<u64>,
    pub tax_group_id: Option<u64>,
    pub tax_ids: Vec<u64>,
    pub exclude_from_invoice_tab: bool,
    pub product_id: Option<u64>,
    pub product_uom_id: Option<u64>,
    pub analytic_account_id: Option<u64>,
    pub analytic_tag_ids: Vec<u64>,
}

/// Snapshot of a posted vendor bill (`InInvoice`) and its lines.
#[derive(Clone, Debug)]
pub struct PostedBillSnapshot {
    pub bill_id: u64,
    pub bill_name: String,
    pub bill_ref: Option<String>,
    pub journal_id: u64,
    pub partner_id: u64,
    pub currency_id: u64,
    pub company_currency_id: u64,
    pub currency_decimals: u8,
    pub company_currency_decimals: u8,
    pub amount_tax: f64,
    pub lines: Vec<BillMoveLineInput>,
}

/// Posted tax split attributed to one posted vendor bill expense line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PostedBillLineTaxSplit {
    pub tax_id: u64,
    pub tax_group_id: Option<u64>,
    pub tax_account_id: u64,
    pub source_tax_line_id: u64,
    pub tax_name: String,
    pub tax_amount_doc_minor: i64,
    pub tax_amount_ledger_minor: i64,
}

/// Validated posted bill expense line ready for proportional credit allocation.
#[derive(Clone, Debug, PartialEq)]
pub struct PostedBillLineSource {
    pub bill_id: u64,
    pub bill_line_id: u64,
    pub product_id: Option<u64>,
    pub product_uom_id: Option<u64>,
    pub expense_account_id: u64,
    pub analytic_account_id: Option<u64>,
    pub analytic_tag_ids: Vec<u64>,
    pub quantity: f64,
    pub price_unit: f64,
    pub discount: f64,
    pub subtotal_doc_minor: i64,
    pub subtotal_ledger_minor: i64,
    pub tax_ids: Vec<u64>,
    pub tax_splits: Vec<PostedBillLineTaxSplit>,
}

/// Validated posted vendor bill ready to serve as source for proportional vendor credits.
#[derive(Clone, Debug, PartialEq)]
pub struct PostedBillSource {
    pub bill_id: u64,
    pub bill_name: String,
    pub bill_ref: Option<String>,
    pub journal_id: u64,
    pub partner_id: u64,
    pub currency_id: u64,
    pub company_currency_id: u64,
    pub currency_decimals: u8,
    pub company_currency_decimals: u8,
    pub payable_account_id: u64,
    pub expense_lines: Vec<PostedBillLineSource>,
}

/// Snapshot of a `PurchaseOrderLine` for bill-line linkage.
#[derive(Clone, Debug)]
pub struct SourcePoLineInput {
    pub id: u64,
    pub product_id: u64,
    pub product_uom: u64,
    pub price_unit: f64,
    pub invoice_lines: Vec<u64>,
}

/// Snapshot of a refundable `PurchaseReturnLine`.
#[derive(Clone, Debug)]
pub struct ReturnLineInput {
    pub id: u64,
    pub purchase_order_line_id: Option<u64>,
    pub product_id: u64,
    pub product_uom: u64,
    pub product_uom_qty: f64,
    pub price_unit: f64,
}

/// Cumulative prior non-cancelled vendor credits against one posted bill line.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PriorBillLineCredit {
    pub quantity: f64,
    pub subtotal_doc_minor: i64,
    pub subtotal_ledger_minor: i64,
    /// Map of `tax_id` -> `(doc_minor, ledger_minor)`.
    pub tax_minor_by_tax_id: BTreeMap<u64, (i64, i64)>,
}

/// Aggregated prior credit history across active (draft/posted) `InRefund` moves.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PriorCreditState {
    pub by_bill_line: BTreeMap<u64, PriorBillLineCredit>,
    /// Bills that have an active `InRefund` lacking deterministic line allocations (`bill_id -> credit_move_id`).
    pub ambiguous_bills: BTreeMap<u64, u64>,
}

impl PriorCreditState {
    /// Record structured line allocations from a prior FIN-03 vendor credit move.
    pub fn record_allocations(
        &mut self,
        allocations: &[VendorCreditLineAllocation],
    ) -> Result<(), String> {
        for alloc in allocations {
            if !alloc.quantity.is_finite() || alloc.quantity < 0.0 {
                return Err("prior vendor credit allocation has invalid quantity".into());
            }
            if alloc.subtotal_doc_minor < 0 || alloc.subtotal_ledger_minor < 0 {
                return Err("prior vendor credit allocation has negative subtotal".into());
            }
            let entry = self
                .by_bill_line
                .entry(alloc.source_bill_line_id)
                .or_default();
            entry.quantity += alloc.quantity;
            entry.subtotal_doc_minor = entry
                .subtotal_doc_minor
                .checked_add(alloc.subtotal_doc_minor)
                .ok_or("prior vendor credit subtotal overflow")?;
            entry.subtotal_ledger_minor = entry
                .subtotal_ledger_minor
                .checked_add(alloc.subtotal_ledger_minor)
                .ok_or("prior vendor credit ledger subtotal overflow")?;
            for tax in &alloc.taxes {
                if tax.amount_doc_minor < 0 || tax.amount_ledger_minor < 0 {
                    return Err("prior vendor credit allocation has negative tax".into());
                }
                let tax_entry = entry.tax_minor_by_tax_id.entry(tax.tax_id).or_default();
                tax_entry.0 = tax_entry
                    .0
                    .checked_add(tax.amount_doc_minor)
                    .ok_or("prior vendor credit tax doc overflow")?;
                tax_entry.1 = tax_entry
                    .1
                    .checked_add(tax.amount_ledger_minor)
                    .ok_or("prior vendor credit tax ledger overflow")?;
            }
        }
        Ok(())
    }

    /// Mark a bill as having an unattributed legacy vendor credit that blocks automated calculation.
    pub fn mark_ambiguous_bill(&mut self, bill_id: u64, credit_move_id: u64) {
        self.ambiguous_bills
            .entry(bill_id)
            .or_insert(credit_move_id);
    }
}

/// One planned expense credit line on the generated `InRefund` move.
#[derive(Clone, Debug, PartialEq)]
pub struct PlannedCreditExpenseLine {
    pub purchase_return_line_id: u64,
    pub purchase_order_line_id: Option<u64>,
    pub source_bill_line_id: u64,
    pub product_id: u64,
    pub product_uom_id: u64,
    pub expense_account_id: u64,
    pub analytic_account_id: Option<u64>,
    pub analytic_tag_ids: Vec<u64>,
    pub quantity: f64,
    pub price_unit: f64,
    pub discount: f64,
    pub subtotal_doc_minor: i64,
    pub subtotal_ledger_minor: i64,
    pub subtotal_doc: f64,
    pub subtotal_ledger: f64,
    pub total_doc: f64,
    pub is_final_return: bool,
    pub tax_ids: Vec<u64>,
    pub tax_allocations: Vec<VendorCreditLineTaxAllocation>,
}

/// One planned aggregated tax credit line on the generated `InRefund` move.
#[derive(Clone, Debug, PartialEq)]
pub struct PlannedCreditTaxLine {
    pub tax_id: u64,
    pub tax_group_id: Option<u64>,
    pub tax_account_id: u64,
    pub source_tax_line_id: Option<u64>,
    pub name: String,
    pub amount_doc_minor: i64,
    pub amount_ledger_minor: i64,
    pub base_doc_minor: i64,
    pub amount_doc: f64,
    pub amount_ledger: f64,
    pub base_doc: f64,
}

/// Complete balanced preview/plan for a proportional bill-linked vendor credit (`InRefund`).
#[derive(Clone, Debug, PartialEq)]
pub struct VendorCreditPlan {
    pub source_bill_id: u64,
    pub source_bill_name: String,
    pub source_bill_ref: Option<String>,
    pub journal_id: u64,
    pub currency_id: u64,
    pub company_currency_id: u64,
    pub currency_decimals: u8,
    pub company_currency_decimals: u8,
    pub payable_account_id: u64,
    pub expense_lines: Vec<PlannedCreditExpenseLine>,
    pub tax_lines: Vec<PlannedCreditTaxLine>,
    pub amount_untaxed_doc_minor: i64,
    pub amount_tax_doc_minor: i64,
    pub amount_total_doc_minor: i64,
    pub amount_untaxed_ledger_minor: i64,
    pub amount_tax_ledger_minor: i64,
    pub amount_total_ledger_minor: i64,
    pub amount_untaxed_doc: f64,
    pub amount_tax_doc: f64,
    pub amount_total_doc: f64,
    pub amount_untaxed_ledger: f64,
    pub amount_tax_ledger: f64,
    pub amount_total_ledger: f64,
}

impl VendorCreditPlan {
    /// Build canonical move-level metadata persisted on the generated `AccountMove`.
    pub fn build_move_metadata(
        &self,
        purchase_return_id: u64,
        purchase_order_id: Option<u64>,
    ) -> VendorCreditMoveMetadata {
        let line_allocations = self
            .expense_lines
            .iter()
            .map(|line| VendorCreditLineAllocation {
                purchase_return_line_id: line.purchase_return_line_id,
                purchase_order_line_id: line.purchase_order_line_id,
                source_bill_id: self.source_bill_id,
                source_bill_line_id: line.source_bill_line_id,
                quantity: line.quantity,
                subtotal_doc_minor: line.subtotal_doc_minor,
                subtotal_ledger_minor: line.subtotal_ledger_minor,
                taxes: line.tax_allocations.clone(),
            })
            .collect();
        VendorCreditMoveMetadata {
            vendor_return_credit_version: VENDOR_RETURN_CREDIT_METADATA_VERSION,
            purchase_return_id,
            purchase_order_id,
            source_bill_id: self.source_bill_id,
            reversed_entry_id: self.source_bill_id,
            line_allocations,
        }
    }
}

/// Convert minor units back into a major-unit `f64` at the given currency precision.
#[inline]
pub fn minor_to_major(minor: i64, decimals: u8) -> f64 {
    let scale = 10_f64.powi(i32::from(decimals));
    (minor as f64) / scale
}

/// Parse optional request metadata JSON from `CreateVendorCreditFromPurchaseReturnParams.metadata`.
pub fn parse_request_metadata(
    raw: Option<&str>,
) -> Result<VendorCreditRequestMetadata, VendorCreditBlockReason> {
    let Some(text) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(VendorCreditRequestMetadata::default());
    };
    let value: serde_json::Value = serde_json::from_str(text).map_err(|err| {
        VendorCreditBlockReason::InvalidNumericEvidence {
            detail: format!("vendor credit metadata is not valid JSON: {err}"),
        }
    })?;
    let Some(obj) = value.as_object() else {
        return Err(VendorCreditBlockReason::InvalidNumericEvidence {
            detail: "vendor credit metadata must be a JSON object".into(),
        });
    };
    let source_bill_id = match obj.get("source_bill_id") {
        None | Some(serde_json::Value::Null) => None,
        Some(v) => {
            let id = v
                .as_u64()
                .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
                    detail: "metadata.source_bill_id must be an unsigned integer".into(),
                })?;
            if id == 0 {
                return Err(VendorCreditBlockReason::InvalidNumericEvidence {
                    detail: "metadata.source_bill_id must be greater than zero".into(),
                });
            }
            Some(id)
        }
    };
    let mut line_links = Vec::new();
    if let Some(links_val) = obj.get("line_links") {
        if !links_val.is_null() {
            let arr = links_val.as_array().ok_or_else(|| {
                VendorCreditBlockReason::InvalidNumericEvidence {
                    detail: "metadata.line_links must be a JSON array".into(),
                }
            })?;
            let mut seen_return_lines = BTreeSet::new();
            for item in arr {
                let link: ExplicitBillLineLink =
                    serde_json::from_value(item.clone()).map_err(|err| {
                        VendorCreditBlockReason::InvalidNumericEvidence {
                            detail: format!("invalid metadata.line_links entry: {err}"),
                        }
                    })?;
                if link.purchase_return_line_id == 0 || link.bill_line_id == 0 {
                    return Err(VendorCreditBlockReason::InvalidNumericEvidence {
                        detail: "metadata.line_links ids must be positive".into(),
                    });
                }
                if !seen_return_lines.insert(link.purchase_return_line_id) {
                    return Err(VendorCreditBlockReason::InvalidNumericEvidence {
                        detail: format!(
                            "duplicate metadata.line_links entry for purchase return line {}",
                            link.purchase_return_line_id
                        ),
                    });
                }
                line_links.push(link);
            }
        }
    }
    Ok(VendorCreditRequestMetadata {
        source_bill_id,
        line_links,
    })
}

/// Parse persisted FIN-03 metadata from a prior `InRefund` move, if present.
pub fn parse_credit_move_metadata(raw: Option<&str>) -> Option<VendorCreditMoveMetadata> {
    let text = raw?.trim();
    if text.is_empty() {
        return None;
    }
    let parsed: VendorCreditMoveMetadata = serde_json::from_str(text).ok()?;
    if parsed.vendor_return_credit_version == 0 || parsed.source_bill_id == 0 {
        return None;
    }
    Some(parsed)
}

/// Extract `reversed_entry_id` or `source_bill_id` from a legacy `InRefund` move's metadata JSON.
pub fn parse_legacy_credit_source_bill_id(raw: Option<&str>) -> Option<u64> {
    let text = raw?.trim();
    if text.is_empty() {
        return None;
    }
    let val: serde_json::Value = serde_json::from_str(text).ok()?;
    let obj = val.as_object()?;
    obj.get("source_bill_id")
        .or_else(|| obj.get("reversed_entry_id"))
        .and_then(serde_json::Value::as_u64)
        .filter(|&id| id > 0)
}

/// Merge canonical FIN-03 metadata with optional caller-provided JSON metadata without letting
/// caller keys overwrite canonical provenance fields.
pub fn merge_credit_move_metadata(
    caller_raw: Option<&str>,
    canonical: &VendorCreditMoveMetadata,
) -> Result<String, String> {
    let mut merged = match caller_raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(text) => match serde_json::from_str::<serde_json::Value>(text) {
            Ok(serde_json::Value::Object(map)) => map,
            _ => serde_json::Map::new(),
        },
        None => serde_json::Map::new(),
    };
    let canonical_value = serde_json::to_value(canonical)
        .map_err(|err| format!("failed to serialize vendor credit metadata: {err}"))?;
    if let serde_json::Value::Object(canonical_map) = canonical_value {
        for (k, v) in canonical_map {
            merged.insert(k, v);
        }
    }
    serde_json::to_string(&serde_json::Value::Object(merged))
        .map_err(|err| format!("failed to encode vendor credit metadata: {err}"))
}

/// Validate and extract canonical expense lines, tax splits, and account identities from a posted vendor bill.
///
/// Fails closed with a structured [`VendorCreditBlockReason`] if the bill lacks a unique payable
/// account, has missing/unattributable/ambiguous tax lines, or has unbalanced posted amounts.
pub fn extract_posted_bill_source(
    snapshot: &PostedBillSnapshot,
) -> Result<PostedBillSource, VendorCreditBlockReason> {
    let bill_id = snapshot.bill_id;
    if snapshot.currency_decimals > 6 {
        return Err(VendorCreditBlockReason::InvalidCurrencyPrecision {
            currency_id: snapshot.currency_id,
            decimals: snapshot.currency_decimals,
        });
    }
    if snapshot.company_currency_decimals > 6 {
        return Err(VendorCreditBlockReason::InvalidCurrencyPrecision {
            currency_id: snapshot.company_currency_id,
            decimals: snapshot.company_currency_decimals,
        });
    }

    let doc_minor = |value: f64, label: &str| -> Result<i64, VendorCreditBlockReason> {
        validate_pilot_money_amount(label, value)
            .map_err(|detail| VendorCreditBlockReason::InvalidNumericEvidence { detail })?;
        pilot_money_minor_units(value, snapshot.currency_decimals).map_err(|detail| {
            VendorCreditBlockReason::InvalidNumericEvidence {
                detail: format!("{label}: {detail}"),
            }
        })
    };
    let ledger_minor = |value: f64, label: &str| -> Result<i64, VendorCreditBlockReason> {
        validate_pilot_money_amount(label, value)
            .map_err(|detail| VendorCreditBlockReason::InvalidNumericEvidence { detail })?;
        pilot_money_minor_units(value, snapshot.company_currency_decimals).map_err(|detail| {
            VendorCreditBlockReason::InvalidNumericEvidence {
                detail: format!("{label}: {detail}"),
            }
        })
    };

    let mut payable_accounts = BTreeSet::new();
    let mut payable_doc_minor_total = 0_i64;
    let mut payable_ledger_minor_total = 0_i64;

    struct RawTaxLine {
        line_id: u64,
        tax_id: u64,
        tax_group_id: Option<u64>,
        account_id: u64,
        name: String,
        amount_doc_minor: i64,
        amount_ledger_minor: i64,
        base_doc_minor: i64,
    }

    let mut tax_lines_by_tax_id: BTreeMap<u64, RawTaxLine> = BTreeMap::new();
    let mut raw_expense_lines: Vec<&BillMoveLineInput> = Vec::new();

    for line in &snapshot.lines {
        if line.is_payable {
            if line.account_id == 0 {
                return Err(VendorCreditBlockReason::AmbiguousOrMissingPayableAccount {
                    bill_id,
                    detail: format!("payable line {} has account_id 0", line.id),
                });
            }
            payable_accounts.insert(line.account_id);
            let p_doc = doc_minor(line.price_total.abs(), "bill payable document amount")?;
            let p_ledger = ledger_minor(line.credit, "bill payable ledger credit")?;
            let p_debit = ledger_minor(line.debit, "bill payable ledger debit")?;
            if p_debit != 0 || p_ledger <= 0 {
                return Err(VendorCreditBlockReason::AmbiguousOrMissingPayableAccount {
                    bill_id,
                    detail: format!(
                        "payable line {} must carry a positive credit and zero debit",
                        line.id
                    ),
                });
            }
            payable_doc_minor_total =
                payable_doc_minor_total.checked_add(p_doc).ok_or_else(|| {
                    VendorCreditBlockReason::InvalidNumericEvidence {
                        detail: "payable document amount overflow".into(),
                    }
                })?;
            payable_ledger_minor_total = payable_ledger_minor_total
                .checked_add(p_ledger)
                .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
                    detail: "payable ledger amount overflow".into(),
                })?;
            continue;
        }

        if line.tax_line_id.is_some() || line.tax_group_id.is_some() {
            let Some(tax_id) = line.tax_line_id else {
                return Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit {
                    bill_id,
                    detail: format!(
                        "tax line {} carries tax_group_id without a deterministic tax_line_id",
                        line.id
                    ),
                });
            };
            if line.account_id == 0 {
                return Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit {
                    bill_id,
                    detail: format!(
                        "tax line {} for tax {} has no account identity",
                        line.id, tax_id
                    ),
                });
            }
            let amount_doc_minor = doc_minor(line.price_total, "bill tax document amount")?;
            let amount_ledger_minor = ledger_minor(line.debit, "bill tax ledger debit")?;
            let tax_credit_minor = ledger_minor(line.credit, "bill tax ledger credit")?;
            if amount_doc_minor < 0 || amount_ledger_minor < 0 || tax_credit_minor != 0 {
                return Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit {
                    bill_id,
                    detail: format!(
                        "tax line {} for tax {} has negative or credit-side tax posting",
                        line.id, tax_id
                    ),
                });
            }
            let base_doc_minor = doc_minor(line.tax_base_amount, "bill tax base amount")?;
            if tax_lines_by_tax_id.contains_key(&tax_id) {
                return Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit {
                    bill_id,
                    detail: format!(
                        "multiple tax lines found for tax_id {tax_id} on bill {bill_id}"
                    ),
                });
            }
            tax_lines_by_tax_id.insert(
                tax_id,
                RawTaxLine {
                    line_id: line.id,
                    tax_id,
                    tax_group_id: line.tax_group_id,
                    account_id: line.account_id,
                    name: line.name.clone(),
                    amount_doc_minor,
                    amount_ledger_minor,
                    base_doc_minor,
                },
            );
            continue;
        }

        if !line.exclude_from_invoice_tab {
            raw_expense_lines.push(line);
        }
    }

    if payable_accounts.len() != 1 {
        return Err(VendorCreditBlockReason::AmbiguousOrMissingPayableAccount {
            bill_id,
            detail: format!(
                "expected exactly 1 payable account on posted bill, found {}",
                payable_accounts.len()
            ),
        });
    }
    let payable_account_id = *payable_accounts.iter().next().ok_or_else(|| {
        VendorCreditBlockReason::AmbiguousOrMissingPayableAccount {
            bill_id,
            detail: "payable account set unexpectedly empty".into(),
        }
    })?;

    if raw_expense_lines.is_empty() {
        return Err(VendorCreditBlockReason::InvalidNumericEvidence {
            detail: format!("posted bill {bill_id} has no expense lines"),
        });
    }

    // Sort expense lines deterministically by bill_line_id.
    raw_expense_lines.sort_by_key(|line| line.id);

    let bill_header_tax_minor = doc_minor(snapshot.amount_tax, "bill header tax")?;
    if bill_header_tax_minor > 0 && tax_lines_by_tax_id.is_empty() {
        return Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit {
            bill_id,
            detail: "bill reports positive amount_tax but has no posted tax lines".into(),
        });
    }

    struct ParsedExpenseLine<'a> {
        raw: &'a BillMoveLineInput,
        subtotal_doc_minor: i64,
        subtotal_ledger_minor: i64,
        line_tax_doc_minor: i64,
        splits: Vec<PostedBillLineTaxSplit>,
    }

    let mut parsed_expenses = Vec::with_capacity(raw_expense_lines.len());
    let mut sum_expense_doc_minor = 0_i64;
    let mut sum_expense_ledger_minor = 0_i64;

    for raw in &raw_expense_lines {
        if raw.account_id == 0 {
            return Err(VendorCreditBlockReason::MissingExpenseAccount {
                bill_id,
                bill_line_id: raw.id,
            });
        }
        if !raw.quantity.is_finite()
            || raw.quantity <= 0.0
            || !raw.price_unit.is_finite()
            || raw.price_unit < 0.0
            || !raw.discount.is_finite()
            || !(0.0..=100.0).contains(&raw.discount)
        {
            return Err(VendorCreditBlockReason::InvalidNumericEvidence {
                detail: format!(
                    "posted bill {bill_id} line {} has invalid quantity, price, or discount",
                    raw.id
                ),
            });
        }
        let subtotal_doc_minor = doc_minor(raw.price_subtotal, "bill expense subtotal")?;
        let total_doc_minor = doc_minor(raw.price_total, "bill expense total")?;
        let subtotal_ledger_minor = ledger_minor(raw.debit, "bill expense ledger debit")?;
        let expense_credit_minor = ledger_minor(raw.credit, "bill expense ledger credit")?;
        if subtotal_doc_minor < 0
            || total_doc_minor < subtotal_doc_minor
            || subtotal_ledger_minor < 0
            || expense_credit_minor != 0
        {
            return Err(VendorCreditBlockReason::InvalidNumericEvidence {
                detail: format!(
                    "posted bill {bill_id} line {} has invalid or credit-side expense amounts",
                    raw.id
                ),
            });
        }

        let line_tax_doc_minor = total_doc_minor - subtotal_doc_minor;
        let mut seen_tax_ids = BTreeSet::new();
        for &tax_id in &raw.tax_ids {
            if !seen_tax_ids.insert(tax_id) {
                return Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit {
                    bill_id,
                    detail: format!("expense line {} lists duplicate tax_id {tax_id}", raw.id),
                });
            }
            if !tax_lines_by_tax_id.contains_key(&tax_id) {
                return Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit {
                    bill_id,
                    detail: format!(
                        "expense line {} references tax_id {tax_id} with no matching posted tax line",
                        raw.id
                    ),
                });
            }
        }
        if raw.tax_ids.is_empty() && line_tax_doc_minor != 0 {
            return Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit {
                bill_id,
                detail: format!(
                    "expense line {} carries tax delta without tax_ids provenance",
                    raw.id
                ),
            });
        }

        sum_expense_doc_minor = sum_expense_doc_minor
            .checked_add(subtotal_doc_minor)
            .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
                detail: "expense document subtotal overflow".into(),
            })?;
        sum_expense_ledger_minor = sum_expense_ledger_minor
            .checked_add(subtotal_ledger_minor)
            .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
                detail: "expense ledger subtotal overflow".into(),
            })?;

        parsed_expenses.push(ParsedExpenseLine {
            raw,
            subtotal_doc_minor,
            subtotal_ledger_minor,
            line_tax_doc_minor,
            splits: Vec::new(),
        });
    }

    // Allocate each posted tax line deterministically across the expense lines that reference it.
    let mut sum_tax_doc_minor = 0_i64;
    let mut sum_tax_ledger_minor = 0_i64;

    for (tax_id, tax_line) in &tax_lines_by_tax_id {
        sum_tax_doc_minor = sum_tax_doc_minor
            .checked_add(tax_line.amount_doc_minor)
            .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
                detail: "tax document total overflow".into(),
            })?;
        sum_tax_ledger_minor = sum_tax_ledger_minor
            .checked_add(tax_line.amount_ledger_minor)
            .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
                detail: "tax ledger total overflow".into(),
            })?;

        let matching_indices: Vec<usize> = parsed_expenses
            .iter()
            .enumerate()
            .filter(|(_, exp)| exp.raw.tax_ids.contains(tax_id))
            .map(|(idx, _)| idx)
            .collect();

        if matching_indices.is_empty() {
            return Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit {
                bill_id,
                detail: format!(
                    "posted tax line {} (tax_id {tax_id}) is not referenced by any expense line",
                    tax_line.line_id
                ),
            });
        }

        let sum_base_doc_minor: i64 = matching_indices
            .iter()
            .try_fold(0_i64, |acc, &idx| {
                acc.checked_add(parsed_expenses[idx].subtotal_doc_minor)
            })
            .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
                detail: "tax base subtotal overflow".into(),
            })?;

        if sum_base_doc_minor <= 0 {
            return Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit {
                bill_id,
                detail: format!(
                    "posted tax line {} (tax_id {tax_id}) has non-positive referencing base",
                    tax_line.line_id
                ),
            });
        }

        if tax_line.base_doc_minor > 0 && (tax_line.base_doc_minor - sum_base_doc_minor).abs() > 1 {
            return Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit {
                bill_id,
                detail: format!(
                    "posted tax line {} (tax_id {tax_id}) base {} disagrees with referencing expense lines {}",
                    tax_line.line_id, tax_line.base_doc_minor, sum_base_doc_minor
                ),
            });
        }

        let mut allocated_doc_so_far = 0_i64;
        let mut allocated_ledger_so_far = 0_i64;
        let mut cumulative_base = 0_i64;
        let last_pos = matching_indices.len() - 1;

        for (pos, &idx) in matching_indices.iter().enumerate() {
            let base = parsed_expenses[idx].subtotal_doc_minor;
            cumulative_base += base;
            let (share_doc, share_ledger) = if pos == last_pos {
                (
                    tax_line.amount_doc_minor - allocated_doc_so_far,
                    tax_line.amount_ledger_minor - allocated_ledger_so_far,
                )
            } else {
                let ratio = (cumulative_base as f64) / (sum_base_doc_minor as f64);
                let target_doc = ((tax_line.amount_doc_minor as f64) * ratio).round() as i64;
                let target_ledger = ((tax_line.amount_ledger_minor as f64) * ratio).round() as i64;
                (
                    (target_doc - allocated_doc_so_far)
                        .clamp(0, tax_line.amount_doc_minor - allocated_doc_so_far),
                    (target_ledger - allocated_ledger_so_far)
                        .clamp(0, tax_line.amount_ledger_minor - allocated_ledger_so_far),
                )
            };
            allocated_doc_so_far += share_doc;
            allocated_ledger_so_far += share_ledger;

            parsed_expenses[idx].splits.push(PostedBillLineTaxSplit {
                tax_id: *tax_id,
                tax_group_id: tax_line.tax_group_id,
                tax_account_id: tax_line.account_id,
                source_tax_line_id: tax_line.line_id,
                tax_name: tax_line.name.clone(),
                tax_amount_doc_minor: share_doc,
                tax_amount_ledger_minor: share_ledger,
            });
        }
    }

    // Cross-check every expense line's allocated tax splits against its own persisted `price_total - price_subtotal`.
    let tolerance = if parsed_expenses.len() == 1 { 0 } else { 1 };
    for exp in &parsed_expenses {
        let allocated_tax_doc: i64 = exp.splits.iter().map(|s| s.tax_amount_doc_minor).sum();
        if (allocated_tax_doc - exp.line_tax_doc_minor).abs() > tolerance {
            return Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit {
                bill_id,
                detail: format!(
                    "expense line {} allocated tax {} disagrees with line tax delta {}",
                    exp.raw.id, allocated_tax_doc, exp.line_tax_doc_minor
                ),
            });
        }
    }

    // Verify posted bill is balanced in both document and ledger minor units.
    if sum_expense_doc_minor + sum_tax_doc_minor != payable_doc_minor_total {
        return Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit {
            bill_id,
            detail: format!(
                "posted bill document amounts do not balance (expense {} + tax {} != payable {})",
                sum_expense_doc_minor, sum_tax_doc_minor, payable_doc_minor_total
            ),
        });
    }
    if sum_expense_ledger_minor + sum_tax_ledger_minor != payable_ledger_minor_total {
        return Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit {
            bill_id,
            detail: format!(
                "posted bill ledger amounts do not balance (expense {} + tax {} != payable {})",
                sum_expense_ledger_minor, sum_tax_ledger_minor, payable_ledger_minor_total
            ),
        });
    }

    let expense_lines = parsed_expenses
        .into_iter()
        .map(|exp| PostedBillLineSource {
            bill_id,
            bill_line_id: exp.raw.id,
            product_id: exp.raw.product_id,
            product_uom_id: exp.raw.product_uom_id,
            expense_account_id: exp.raw.account_id,
            analytic_account_id: exp.raw.analytic_account_id,
            analytic_tag_ids: exp.raw.analytic_tag_ids.clone(),
            quantity: exp.raw.quantity,
            price_unit: exp.raw.price_unit,
            discount: exp.raw.discount,
            subtotal_doc_minor: exp.subtotal_doc_minor,
            subtotal_ledger_minor: exp.subtotal_ledger_minor,
            tax_ids: exp.raw.tax_ids.clone(),
            tax_splits: exp.splits,
        })
        .collect();

    Ok(PostedBillSource {
        bill_id,
        bill_name: snapshot.bill_name.clone(),
        bill_ref: snapshot.bill_ref.clone(),
        journal_id: snapshot.journal_id,
        partner_id: snapshot.partner_id,
        currency_id: snapshot.currency_id,
        company_currency_id: snapshot.company_currency_id,
        currency_decimals: snapshot.currency_decimals,
        company_currency_decimals: snapshot.company_currency_decimals,
        payable_account_id,
        expense_lines,
    })
}

/// Compute exact minor units for a proportional return against a posted bill line.
///
/// Uses cumulative-target proportional rounding on partial returns and exact
/// remainder absorption on the final return so cumulative credits across any
/// sequence of partial returns equal `original_minor` with zero penny drift
/// and can never exceed `original_minor`.
pub fn proportional_credit_minor(
    original_minor: i64,
    prior_credited_minor: i64,
    billed_qty: f64,
    prior_credited_qty: f64,
    return_qty: f64,
) -> Result<(i64, bool), String> {
    if original_minor < 0 || prior_credited_minor < 0 {
        return Err("original and prior credited minor amounts must be non-negative".into());
    }
    if !billed_qty.is_finite()
        || billed_qty <= 0.0
        || !prior_credited_qty.is_finite()
        || prior_credited_qty < 0.0
        || !return_qty.is_finite()
        || return_qty <= 0.0
    {
        return Err(
            "billed, prior credited, and return quantities must be valid positive numbers".into(),
        );
    }
    let remaining_qty = billed_qty - prior_credited_qty;
    if return_qty > remaining_qty + QTY_EPSILON {
        return Err(format!(
            "return quantity {return_qty:.4} exceeds remaining quantity {remaining_qty:.4}"
        ));
    }
    let remaining_minor = original_minor - prior_credited_minor;
    if remaining_minor < 0 {
        return Err("prior credited amount already exceeds original bill amount".into());
    }

    let is_final = (remaining_qty - return_qty).abs() <= QTY_EPSILON;
    let credit_minor = if is_final {
        remaining_minor
    } else {
        let cumulative_qty = (prior_credited_qty + return_qty).min(billed_qty);
        let ratio = cumulative_qty / billed_qty;
        let target_cumulative = ((original_minor as f64) * ratio).round() as i64;
        let delta = target_cumulative - prior_credited_minor;
        delta.clamp(0, remaining_minor)
    };

    if credit_minor < 0 || prior_credited_minor + credit_minor > original_minor {
        return Err("computed credit violates original bill cap".into());
    }
    if is_final && prior_credited_minor + credit_minor != original_minor {
        return Err("final return did not absorb exact original bill remainder".into());
    }

    Ok((credit_minor, is_final))
}

/// Plan/preview a balanced proportional vendor credit from a purchase return and canonical posted bills.
pub fn plan_vendor_credit_from_bills(
    purchase_order_id: Option<u64>,
    refund_lines: &[ReturnLineInput],
    po_lines: &[SourcePoLineInput],
    posted_bills: &[PostedBillSource],
    prior_credits: &PriorCreditState,
    request_metadata: &VendorCreditRequestMetadata,
) -> Result<VendorCreditPlan, VendorCreditBlockReason> {
    if refund_lines.is_empty() {
        return Err(VendorCreditBlockReason::InvalidNumericEvidence {
            detail: "no refundable purchase return lines provided".into(),
        });
    }
    if purchase_order_id.is_none() {
        return Err(VendorCreditBlockReason::MissingSourcePurchaseOrder);
    }

    let po_line_by_id: BTreeMap<u64, &SourcePoLineInput> =
        po_lines.iter().map(|line| (line.id, line)).collect();
    let explicit_links: BTreeMap<u64, u64> = request_metadata
        .line_links
        .iter()
        .map(|link| (link.purchase_return_line_id, link.bill_line_id))
        .collect();

    // Index all posted bill expense lines by bill_line_id.
    let mut bill_by_id: BTreeMap<u64, &PostedBillSource> = BTreeMap::new();
    let mut bill_line_by_id: BTreeMap<u64, (&PostedBillSource, &PostedBillLineSource)> =
        BTreeMap::new();
    for bill in posted_bills {
        bill_by_id.insert(bill.bill_id, bill);
        for line in &bill.expense_lines {
            bill_line_by_id.insert(line.bill_line_id, (bill, line));
        }
    }

    // Sort refund lines deterministically by id so running credit accumulation is reproducible.
    let mut sorted_refund_lines: Vec<&ReturnLineInput> = refund_lines.iter().collect();
    sorted_refund_lines.sort_by_key(|line| line.id);

    let mut resolved_bill_ids = BTreeSet::new();
    let mut resolved_pairs: Vec<(&ReturnLineInput, &PostedBillSource, &PostedBillLineSource)> =
        Vec::with_capacity(sorted_refund_lines.len());

    for return_line in sorted_refund_lines {
        if !return_line.product_uom_qty.is_finite() || return_line.product_uom_qty <= 0.0 {
            return Err(VendorCreditBlockReason::InvalidNumericEvidence {
                detail: format!(
                    "purchase return line {} has invalid quantity {}",
                    return_line.id, return_line.product_uom_qty
                ),
            });
        }

        let (bill, bill_line) = resolve_return_line_to_bill_line(
            return_line,
            po_lines,
            &po_line_by_id,
            &bill_line_by_id,
            request_metadata.source_bill_id,
            explicit_links.get(&return_line.id).copied(),
        )?;

        resolved_bill_ids.insert(bill.bill_id);
        resolved_pairs.push((return_line, bill, bill_line));
    }

    if resolved_bill_ids.len() != 1 {
        return Err(VendorCreditBlockReason::MultipleSourceBillsInSingleReturn {
            bill_ids: resolved_bill_ids.into_iter().collect(),
        });
    }
    let source_bill_id = *resolved_bill_ids.iter().next().ok_or_else(|| {
        VendorCreditBlockReason::InvalidNumericEvidence {
            detail: "resolved source bill id missing".into(),
        }
    })?;
    let source_bill = *bill_by_id.get(&source_bill_id).ok_or_else(|| {
        VendorCreditBlockReason::InvalidNumericEvidence {
            detail: format!("source bill {source_bill_id} unavailable"),
        }
    })?;

    if let Some(&ambiguous_credit_id) = prior_credits.ambiguous_bills.get(&source_bill_id) {
        return Err(VendorCreditBlockReason::AmbiguousPriorVendorCredit {
            bill_id: source_bill_id,
            credit_move_id: ambiguous_credit_id,
        });
    }

    // Track running prior usage so multiple lines in the same return referencing the same
    // bill line accumulate safely and absorb rounding on the final line.
    let mut running_prior = prior_credits.by_bill_line.clone();
    let mut planned_expense_lines = Vec::with_capacity(resolved_pairs.len());

    struct TaxBucket {
        tax_id: u64,
        tax_group_id: Option<u64>,
        tax_account_id: u64,
        source_tax_line_id: Option<u64>,
        name: String,
        amount_doc_minor: i64,
        amount_ledger_minor: i64,
        base_doc_minor: i64,
    }
    let mut tax_buckets: BTreeMap<(u64, u64), TaxBucket> = BTreeMap::new();

    for (return_line, bill, bill_line) in resolved_pairs {
        let prior = running_prior
            .entry(bill_line.bill_line_id)
            .or_default()
            .clone();

        let remaining_qty = bill_line.quantity - prior.quantity;
        if return_line.product_uom_qty > remaining_qty + QTY_EPSILON {
            return Err(VendorCreditBlockReason::ReturnQuantityExceedsRemaining {
                purchase_return_line_id: return_line.id,
                bill_line_id: bill_line.bill_line_id,
                requested_qty: return_line.product_uom_qty,
                remaining_qty: remaining_qty.max(0.0),
            });
        }

        let (subtotal_doc_minor, is_final) = proportional_credit_minor(
            bill_line.subtotal_doc_minor,
            prior.subtotal_doc_minor,
            bill_line.quantity,
            prior.quantity,
            return_line.product_uom_qty,
        )
        .map_err(
            |detail| VendorCreditBlockReason::ReturnAmountExceedsRemaining {
                purchase_return_line_id: return_line.id,
                bill_line_id: bill_line.bill_line_id,
                detail,
            },
        )?;

        let (subtotal_ledger_minor, _) = proportional_credit_minor(
            bill_line.subtotal_ledger_minor,
            prior.subtotal_ledger_minor,
            bill_line.quantity,
            prior.quantity,
            return_line.product_uom_qty,
        )
        .map_err(
            |detail| VendorCreditBlockReason::ReturnAmountExceedsRemaining {
                purchase_return_line_id: return_line.id,
                bill_line_id: bill_line.bill_line_id,
                detail,
            },
        )?;

        let mut tax_allocations = Vec::with_capacity(bill_line.tax_splits.len());
        let mut line_tax_doc_minor_sum = 0_i64;

        for split in &bill_line.tax_splits {
            let (prior_tax_doc, prior_tax_ledger) = prior
                .tax_minor_by_tax_id
                .get(&split.tax_id)
                .copied()
                .unwrap_or((0, 0));

            let (tax_doc_minor, _) = proportional_credit_minor(
                split.tax_amount_doc_minor,
                prior_tax_doc,
                bill_line.quantity,
                prior.quantity,
                return_line.product_uom_qty,
            )
            .map_err(|detail| {
                VendorCreditBlockReason::ReturnAmountExceedsRemaining {
                    purchase_return_line_id: return_line.id,
                    bill_line_id: bill_line.bill_line_id,
                    detail: format!("tax {}: {detail}", split.tax_id),
                }
            })?;

            let (tax_ledger_minor, _) = proportional_credit_minor(
                split.tax_amount_ledger_minor,
                prior_tax_ledger,
                bill_line.quantity,
                prior.quantity,
                return_line.product_uom_qty,
            )
            .map_err(|detail| {
                VendorCreditBlockReason::ReturnAmountExceedsRemaining {
                    purchase_return_line_id: return_line.id,
                    bill_line_id: bill_line.bill_line_id,
                    detail: format!("tax {} ledger: {detail}", split.tax_id),
                }
            })?;

            line_tax_doc_minor_sum = line_tax_doc_minor_sum
                .checked_add(tax_doc_minor)
                .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
                    detail: "line tax doc sum overflow".into(),
                })?;

            let alloc = VendorCreditLineTaxAllocation {
                tax_id: split.tax_id,
                tax_group_id: split.tax_group_id,
                tax_account_id: split.tax_account_id,
                source_tax_line_id: Some(split.source_tax_line_id),
                amount_doc_minor: tax_doc_minor,
                amount_ledger_minor: tax_ledger_minor,
                base_doc_minor: subtotal_doc_minor,
            };
            tax_allocations.push(alloc);

            let bucket = tax_buckets
                .entry((split.tax_id, split.tax_account_id))
                .or_insert_with(|| TaxBucket {
                    tax_id: split.tax_id,
                    tax_group_id: split.tax_group_id,
                    tax_account_id: split.tax_account_id,
                    source_tax_line_id: Some(split.source_tax_line_id),
                    name: if split.tax_name.is_empty() {
                        format!("Purchase tax {}", split.tax_id)
                    } else {
                        split.tax_name.clone()
                    },
                    amount_doc_minor: 0,
                    amount_ledger_minor: 0,
                    base_doc_minor: 0,
                });
            bucket.amount_doc_minor = bucket
                .amount_doc_minor
                .checked_add(tax_doc_minor)
                .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
                    detail: "aggregated tax doc overflow".into(),
                })?;
            bucket.amount_ledger_minor =
                bucket
                    .amount_ledger_minor
                    .checked_add(tax_ledger_minor)
                    .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
                        detail: "aggregated tax ledger overflow".into(),
                    })?;
            bucket.base_doc_minor = bucket
                .base_doc_minor
                .checked_add(subtotal_doc_minor)
                .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
                    detail: "aggregated tax base overflow".into(),
                })?;
        }

        // Advance running prior state for this bill line.
        let running_entry = running_prior.entry(bill_line.bill_line_id).or_default();
        running_entry.quantity += return_line.product_uom_qty;
        running_entry.subtotal_doc_minor += subtotal_doc_minor;
        running_entry.subtotal_ledger_minor += subtotal_ledger_minor;
        for alloc in &tax_allocations {
            let tax_running = running_entry
                .tax_minor_by_tax_id
                .entry(alloc.tax_id)
                .or_default();
            tax_running.0 += alloc.amount_doc_minor;
            tax_running.1 += alloc.amount_ledger_minor;
        }

        let subtotal_doc = minor_to_major(subtotal_doc_minor, bill.currency_decimals);
        let subtotal_ledger = minor_to_major(subtotal_ledger_minor, bill.company_currency_decimals);
        let total_doc = minor_to_major(
            subtotal_doc_minor + line_tax_doc_minor_sum,
            bill.currency_decimals,
        );

        planned_expense_lines.push(PlannedCreditExpenseLine {
            purchase_return_line_id: return_line.id,
            purchase_order_line_id: return_line.purchase_order_line_id,
            source_bill_line_id: bill_line.bill_line_id,
            product_id: return_line.product_id,
            product_uom_id: return_line.product_uom,
            expense_account_id: bill_line.expense_account_id,
            analytic_account_id: bill_line.analytic_account_id,
            analytic_tag_ids: bill_line.analytic_tag_ids.clone(),
            quantity: return_line.product_uom_qty,
            price_unit: bill_line.price_unit,
            discount: bill_line.discount,
            subtotal_doc_minor,
            subtotal_ledger_minor,
            subtotal_doc,
            subtotal_ledger,
            total_doc,
            is_final_return: is_final,
            tax_ids: bill_line.tax_ids.clone(),
            tax_allocations,
        });
    }

    let planned_tax_lines: Vec<PlannedCreditTaxLine> = tax_buckets
        .into_values()
        .filter(|bucket| bucket.amount_doc_minor > 0 || bucket.amount_ledger_minor > 0)
        .map(|bucket| PlannedCreditTaxLine {
            tax_id: bucket.tax_id,
            tax_group_id: bucket.tax_group_id,
            tax_account_id: bucket.tax_account_id,
            source_tax_line_id: bucket.source_tax_line_id,
            name: bucket.name,
            amount_doc_minor: bucket.amount_doc_minor,
            amount_ledger_minor: bucket.amount_ledger_minor,
            base_doc_minor: bucket.base_doc_minor,
            amount_doc: minor_to_major(bucket.amount_doc_minor, source_bill.currency_decimals),
            amount_ledger: minor_to_major(
                bucket.amount_ledger_minor,
                source_bill.company_currency_decimals,
            ),
            base_doc: minor_to_major(bucket.base_doc_minor, source_bill.currency_decimals),
        })
        .collect();

    let amount_untaxed_doc_minor: i64 = planned_expense_lines
        .iter()
        .try_fold(0_i64, |acc, line| acc.checked_add(line.subtotal_doc_minor))
        .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
            detail: "untaxed document total overflow".into(),
        })?;
    let amount_tax_doc_minor: i64 = planned_tax_lines
        .iter()
        .try_fold(0_i64, |acc, line| acc.checked_add(line.amount_doc_minor))
        .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
            detail: "tax document total overflow".into(),
        })?;
    let amount_total_doc_minor = amount_untaxed_doc_minor
        .checked_add(amount_tax_doc_minor)
        .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
            detail: "document total overflow".into(),
        })?;

    let amount_untaxed_ledger_minor: i64 = planned_expense_lines
        .iter()
        .try_fold(0_i64, |acc, line| {
            acc.checked_add(line.subtotal_ledger_minor)
        })
        .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
            detail: "untaxed ledger total overflow".into(),
        })?;
    let amount_tax_ledger_minor: i64 = planned_tax_lines
        .iter()
        .try_fold(0_i64, |acc, line| acc.checked_add(line.amount_ledger_minor))
        .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
            detail: "tax ledger total overflow".into(),
        })?;
    let amount_total_ledger_minor = amount_untaxed_ledger_minor
        .checked_add(amount_tax_ledger_minor)
        .ok_or_else(|| VendorCreditBlockReason::InvalidNumericEvidence {
            detail: "ledger total overflow".into(),
        })?;

    if amount_total_doc_minor <= 0 || amount_total_ledger_minor <= 0 {
        return Err(VendorCreditBlockReason::InvalidNumericEvidence {
            detail: "computed vendor credit total must be greater than zero".into(),
        });
    }

    Ok(VendorCreditPlan {
        source_bill_id: source_bill.bill_id,
        source_bill_name: source_bill.bill_name.clone(),
        source_bill_ref: source_bill.bill_ref.clone(),
        journal_id: source_bill.journal_id,
        currency_id: source_bill.currency_id,
        company_currency_id: source_bill.company_currency_id,
        currency_decimals: source_bill.currency_decimals,
        company_currency_decimals: source_bill.company_currency_decimals,
        payable_account_id: source_bill.payable_account_id,
        expense_lines: planned_expense_lines,
        tax_lines: planned_tax_lines,
        amount_untaxed_doc_minor,
        amount_tax_doc_minor,
        amount_total_doc_minor,
        amount_untaxed_ledger_minor,
        amount_tax_ledger_minor,
        amount_total_ledger_minor,
        amount_untaxed_doc: minor_to_major(amount_untaxed_doc_minor, source_bill.currency_decimals),
        amount_tax_doc: minor_to_major(amount_tax_doc_minor, source_bill.currency_decimals),
        amount_total_doc: minor_to_major(amount_total_doc_minor, source_bill.currency_decimals),
        amount_untaxed_ledger: minor_to_major(
            amount_untaxed_ledger_minor,
            source_bill.company_currency_decimals,
        ),
        amount_tax_ledger: minor_to_major(
            amount_tax_ledger_minor,
            source_bill.company_currency_decimals,
        ),
        amount_total_ledger: minor_to_major(
            amount_total_ledger_minor,
            source_bill.company_currency_decimals,
        ),
    })
}

fn resolve_return_line_to_bill_line<'a>(
    return_line: &ReturnLineInput,
    po_lines: &[SourcePoLineInput],
    po_line_by_id: &BTreeMap<u64, &SourcePoLineInput>,
    bill_line_by_id: &BTreeMap<u64, (&'a PostedBillSource, &'a PostedBillLineSource)>,
    requested_source_bill_id: Option<u64>,
    explicit_bill_line_id: Option<u64>,
) -> Result<(&'a PostedBillSource, &'a PostedBillLineSource), VendorCreditBlockReason> {
    if let Some(pol_id) = return_line.purchase_order_line_id {
        let po_line = po_line_by_id.get(&pol_id).ok_or_else(|| {
            VendorCreditBlockReason::MissingBillLineProvenance {
                purchase_return_line_id: return_line.id,
                detail: format!("purchase_order_line {pol_id} not found on source PO"),
            }
        })?;

        let mut candidates: Vec<(&PostedBillSource, &PostedBillLineSource)> = po_line
            .invoice_lines
            .iter()
            .filter_map(|line_id| bill_line_by_id.get(line_id).copied())
            .filter(|(bill, _)| {
                requested_source_bill_id.map_or(true, |wanted| bill.bill_id == wanted)
            })
            .collect();

        if let Some(target_id) = explicit_bill_line_id {
            candidates.retain(|(_, bl)| bl.bill_line_id == target_id);
        }

        if candidates.is_empty() {
            // Distinguish between truly unbilled PO line vs legacy bill missing `invoice_lines` provenance.
            let unlinked_product_matches: Vec<u64> = bill_line_by_id
                .values()
                .filter(|(bill, bl)| {
                    requested_source_bill_id.map_or(true, |wanted| bill.bill_id == wanted)
                        && bl.product_id == Some(return_line.product_id)
                })
                .map(|(_, bl)| bl.bill_line_id)
                .collect();
            if !unlinked_product_matches.is_empty() {
                return Err(VendorCreditBlockReason::MissingBillLineProvenance {
                    purchase_return_line_id: return_line.id,
                    detail: format!(
                        "PO line {pol_id} has no canonical invoice_lines link to posted bill lines {unlinked_product_matches:?}"
                    ),
                });
            }
            return Err(VendorCreditBlockReason::NoPostedBillForReturnLine {
                purchase_return_line_id: return_line.id,
                purchase_order_line_id: Some(pol_id),
            });
        }
        if candidates.len() > 1 {
            let mut ids: Vec<u64> = candidates.iter().map(|(_, bl)| bl.bill_line_id).collect();
            ids.sort_unstable();
            return Err(VendorCreditBlockReason::AmbiguousBillLineLinkage {
                purchase_return_line_id: return_line.id,
                candidate_bill_line_ids: ids,
            });
        }

        let (bill, bill_line) = candidates[0];
        validate_bill_line_identity(return_line, bill_line, false)?;
        return Ok((bill, bill_line));
    }

    // Legacy / unsourced return line (`purchase_order_line_id == None`).
    // Explicit verified link still requires canonical PO-line provenance.
    if let Some(target_id) = explicit_bill_line_id {
        let Some(&(bill, bill_line)) = bill_line_by_id.get(&target_id) else {
            return Err(VendorCreditBlockReason::NoPostedBillForReturnLine {
                purchase_return_line_id: return_line.id,
                purchase_order_line_id: None,
            });
        };
        if requested_source_bill_id.is_some_and(|wanted| bill.bill_id != wanted) {
            return Err(VendorCreditBlockReason::BillLineEconomicsMismatch {
                purchase_return_line_id: return_line.id,
                bill_line_id: target_id,
                detail: "explicit bill line does not belong to requested source_bill_id".into(),
            });
        }
        let owned_by_po = po_lines
            .iter()
            .any(|pol| pol.invoice_lines.contains(&target_id));
        if !owned_by_po {
            return Err(VendorCreditBlockReason::MissingBillLineProvenance {
                purchase_return_line_id: return_line.id,
                detail: format!("bill line {target_id} is not owned by any line on the source PO"),
            });
        }
        validate_bill_line_identity(return_line, bill_line, true)?;
        return Ok((bill, bill_line));
    }

    // Without a deterministic `purchase_order_line_id`, fail closed unless there is a single
    // unambiguous PO line AND a single canonical posted bill line matching product/UoM/price.
    let matching_po_lines: Vec<&SourcePoLineInput> = po_lines
        .iter()
        .filter(|pol| {
            pol.product_id == return_line.product_id
                && pol.product_uom == return_line.product_uom
                && (pol.price_unit - return_line.price_unit).abs() <= PRICE_EPSILON
        })
        .collect();

    if matching_po_lines.is_empty() {
        return Err(VendorCreditBlockReason::NoPostedBillForReturnLine {
            purchase_return_line_id: return_line.id,
            purchase_order_line_id: None,
        });
    }
    if matching_po_lines.len() > 1 {
        let mut candidate_bill_line_ids: Vec<u64> = matching_po_lines
            .iter()
            .flat_map(|pol| pol.invoice_lines.iter().copied())
            .filter(|id| bill_line_by_id.contains_key(id))
            .collect();
        candidate_bill_line_ids.sort_unstable();
        candidate_bill_line_ids.dedup();
        return Err(VendorCreditBlockReason::AmbiguousBillLineLinkage {
            purchase_return_line_id: return_line.id,
            candidate_bill_line_ids,
        });
    }

    let unique_po_line = matching_po_lines[0];
    let candidates: Vec<(&PostedBillSource, &PostedBillLineSource)> = unique_po_line
        .invoice_lines
        .iter()
        .filter_map(|line_id| bill_line_by_id.get(line_id).copied())
        .filter(|(bill, _)| requested_source_bill_id.map_or(true, |wanted| bill.bill_id == wanted))
        .collect();

    if candidates.is_empty() {
        let unlinked_matches: Vec<u64> = bill_line_by_id
            .values()
            .filter(|(bill, bl)| {
                requested_source_bill_id.map_or(true, |wanted| bill.bill_id == wanted)
                    && bl.product_id == Some(return_line.product_id)
            })
            .map(|(_, bl)| bl.bill_line_id)
            .collect();
        if !unlinked_matches.is_empty() {
            return Err(VendorCreditBlockReason::MissingBillLineProvenance {
                purchase_return_line_id: return_line.id,
                detail: format!(
                    "legacy bill lines {unlinked_matches:?} lack canonical PO-line provenance"
                ),
            });
        }
        return Err(VendorCreditBlockReason::NoPostedBillForReturnLine {
            purchase_return_line_id: return_line.id,
            purchase_order_line_id: None,
        });
    }
    if candidates.len() > 1 {
        let mut ids: Vec<u64> = candidates.iter().map(|(_, bl)| bl.bill_line_id).collect();
        ids.sort_unstable();
        return Err(VendorCreditBlockReason::AmbiguousBillLineLinkage {
            purchase_return_line_id: return_line.id,
            candidate_bill_line_ids: ids,
        });
    }

    let (bill, bill_line) = candidates[0];
    validate_bill_line_identity(return_line, bill_line, true)?;
    Ok((bill, bill_line))
}

fn validate_bill_line_identity(
    return_line: &ReturnLineInput,
    bill_line: &PostedBillLineSource,
    require_exact_price_match: bool,
) -> Result<(), VendorCreditBlockReason> {
    if bill_line.product_id != Some(return_line.product_id) {
        return Err(VendorCreditBlockReason::BillLineEconomicsMismatch {
            purchase_return_line_id: return_line.id,
            bill_line_id: bill_line.bill_line_id,
            detail: format!(
                "product {} does not match posted bill line product {:?}",
                return_line.product_id, bill_line.product_id
            ),
        });
    }
    if bill_line
        .product_uom_id
        .is_some_and(|uom| uom != return_line.product_uom)
    {
        return Err(VendorCreditBlockReason::BillLineEconomicsMismatch {
            purchase_return_line_id: return_line.id,
            bill_line_id: bill_line.bill_line_id,
            detail: format!(
                "UoM {} does not match posted bill line UoM {:?}",
                return_line.product_uom, bill_line.product_uom_id
            ),
        });
    }
    if require_exact_price_match
        && (bill_line.price_unit - return_line.price_unit).abs() > PRICE_EPSILON
    {
        return Err(VendorCreditBlockReason::BillLineEconomicsMismatch {
            purchase_return_line_id: return_line.id,
            bill_line_id: bill_line.bill_line_id,
            detail: format!(
                "legacy return unit price {:.4} does not match posted bill line price {:.4}",
                return_line.price_unit, bill_line.price_unit
            ),
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_taxed_bill_snapshot(
        bill_id: u64,
        quantity: f64,
        subtotal: f64,
        tax: f64,
        currency_decimals: u8,
    ) -> PostedBillSnapshot {
        let total = ((subtotal + tax) * 10_f64.powi(i32::from(currency_decimals))).round()
            / 10_f64.powi(i32::from(currency_decimals));
        PostedBillSnapshot {
            bill_id,
            bill_name: format!("BILL/{bill_id:04}"),
            bill_ref: Some(format!("SUPP-{bill_id}")),
            journal_id: 7,
            partner_id: 22,
            currency_id: 1,
            company_currency_id: 1,
            currency_decimals,
            company_currency_decimals: currency_decimals,
            amount_tax: tax,
            lines: vec![
                BillMoveLineInput {
                    id: bill_id * 100 + 1,
                    account_id: 5001,
                    is_payable: false,
                    name: "Product 10".into(),
                    quantity,
                    price_unit: subtotal / quantity,
                    discount: 0.0,
                    price_subtotal: subtotal,
                    price_total: total,
                    debit: subtotal,
                    credit: 0.0,
                    tax_base_amount: 0.0,
                    tax_line_id: None,
                    tax_group_id: None,
                    tax_ids: if tax > 0.0 { vec![18] } else { vec![] },
                    exclude_from_invoice_tab: false,
                    product_id: Some(10),
                    product_uom_id: Some(1),
                    analytic_account_id: Some(901),
                    analytic_tag_ids: vec![77],
                },
                BillMoveLineInput {
                    id: bill_id * 100 + 2,
                    account_id: 1401,
                    is_payable: false,
                    name: "Purchase VAT 18%".into(),
                    quantity: 1.0,
                    price_unit: tax,
                    discount: 0.0,
                    price_subtotal: tax,
                    price_total: tax,
                    debit: tax,
                    credit: 0.0,
                    tax_base_amount: subtotal,
                    tax_line_id: Some(18),
                    tax_group_id: Some(3),
                    tax_ids: vec![],
                    exclude_from_invoice_tab: true,
                    product_id: None,
                    product_uom_id: None,
                    analytic_account_id: None,
                    analytic_tag_ids: vec![],
                },
                BillMoveLineInput {
                    id: bill_id * 100 + 3,
                    account_id: 2001,
                    is_payable: true,
                    name: "Accounts Payable".into(),
                    quantity: 1.0,
                    price_unit: total,
                    discount: 0.0,
                    price_subtotal: total,
                    price_total: total,
                    debit: 0.0,
                    credit: total,
                    tax_base_amount: 0.0,
                    tax_line_id: None,
                    tax_group_id: None,
                    tax_ids: vec![],
                    exclude_from_invoice_tab: true,
                    product_id: None,
                    product_uom_id: None,
                    analytic_account_id: None,
                    analytic_tag_ids: vec![],
                },
            ],
        }
    }

    #[test]
    fn half_return_of_100_plus_18_tax_produces_50_plus_9_credit() {
        let bill = extract_posted_bill_source(&sample_taxed_bill_snapshot(42, 2.0, 100.0, 18.0, 2))
            .expect("posted bill should extract cleanly");
        let po_lines = vec![SourcePoLineInput {
            id: 11,
            product_id: 10,
            product_uom: 1,
            price_unit: 50.0,
            invoice_lines: vec![4201],
        }];
        let return_lines = vec![ReturnLineInput {
            id: 99,
            purchase_order_line_id: Some(11),
            product_id: 10,
            product_uom: 1,
            product_uom_qty: 1.0,
            price_unit: 50.0,
        }];

        let plan = plan_vendor_credit_from_bills(
            Some(5),
            &return_lines,
            &po_lines,
            &[bill],
            &PriorCreditState::default(),
            &VendorCreditRequestMetadata::default(),
        )
        .expect("half return should plan cleanly");

        assert_eq!(plan.source_bill_id, 42);
        assert_eq!(plan.payable_account_id, 2001);
        assert_eq!(plan.amount_untaxed_doc_minor, 5000);
        assert_eq!(plan.amount_tax_doc_minor, 900);
        assert_eq!(plan.amount_total_doc_minor, 5900);
        assert!((plan.amount_untaxed_doc - 50.0).abs() < 1e-9);
        assert!((plan.amount_tax_doc - 9.0).abs() < 1e-9);
        assert!((plan.amount_total_doc - 59.0).abs() < 1e-9);
        assert_eq!(plan.expense_lines.len(), 1);
        assert_eq!(plan.expense_lines[0].expense_account_id, 5001);
        assert_eq!(plan.expense_lines[0].analytic_account_id, Some(901));
        assert_eq!(plan.expense_lines[0].analytic_tag_ids, vec![77]);
        assert!(!plan.expense_lines[0].is_final_return);
        assert_eq!(plan.tax_lines.len(), 1);
        assert_eq!(plan.tax_lines[0].tax_id, 18);
        assert_eq!(plan.tax_lines[0].tax_account_id, 1401);
        assert_eq!(plan.tax_lines[0].amount_doc_minor, 900);
        assert_eq!(plan.tax_lines[0].base_doc_minor, 5000);
    }

    #[test]
    fn repeat_returns_cannot_exceed_original_quantities_or_amounts() {
        let bill = extract_posted_bill_source(&sample_taxed_bill_snapshot(42, 4.0, 100.0, 18.0, 2))
            .expect("posted bill should extract cleanly");
        let po_lines = vec![SourcePoLineInput {
            id: 11,
            product_id: 10,
            product_uom: 1,
            price_unit: 25.0,
            invoice_lines: vec![4201],
        }];

        // Return 1: qty 3 of 4 -> 75.00 + 13.50 = 88.50.
        let first = plan_vendor_credit_from_bills(
            Some(5),
            &[ReturnLineInput {
                id: 101,
                purchase_order_line_id: Some(11),
                product_id: 10,
                product_uom: 1,
                product_uom_qty: 3.0,
                price_unit: 25.0,
            }],
            &po_lines,
            std::slice::from_ref(&bill),
            &PriorCreditState::default(),
            &VendorCreditRequestMetadata::default(),
        )
        .expect("first partial return should succeed");
        assert_eq!(first.amount_untaxed_doc_minor, 7500);
        assert_eq!(first.amount_tax_doc_minor, 1350);

        let mut prior = PriorCreditState::default();
        let first_meta = first.build_move_metadata(501, Some(5));
        prior
            .record_allocations(&first_meta.line_allocations)
            .expect("recording prior allocations should succeed");

        // Return 2: requesting qty 2 when only 1 remains must fail.
        let over_qty = plan_vendor_credit_from_bills(
            Some(5),
            &[ReturnLineInput {
                id: 102,
                purchase_order_line_id: Some(11),
                product_id: 10,
                product_uom: 1,
                product_uom_qty: 2.0,
                price_unit: 25.0,
            }],
            &po_lines,
            std::slice::from_ref(&bill),
            &prior,
            &VendorCreditRequestMetadata::default(),
        );
        assert!(matches!(
            over_qty,
            Err(VendorCreditBlockReason::ReturnQuantityExceedsRemaining {
                bill_line_id: 4201,
                ..
            })
        ));

        // Return 2 (valid): requesting remaining qty 1 -> 25.00 + 4.50 = 29.50.
        let second = plan_vendor_credit_from_bills(
            Some(5),
            &[ReturnLineInput {
                id: 103,
                purchase_order_line_id: Some(11),
                product_id: 10,
                product_uom: 1,
                product_uom_qty: 1.0,
                price_unit: 25.0,
            }],
            &po_lines,
            std::slice::from_ref(&bill),
            &prior,
            &VendorCreditRequestMetadata::default(),
        )
        .expect("final return for remaining quantity should succeed");
        assert_eq!(second.amount_untaxed_doc_minor, 2500);
        assert_eq!(second.amount_tax_doc_minor, 450);
        assert!(second.expense_lines[0].is_final_return);

        let second_meta = second.build_move_metadata(502, Some(5));
        prior
            .record_allocations(&second_meta.line_allocations)
            .expect("recording second allocations should succeed");

        // Return 3: any additional quantity must fail because bill line is exhausted.
        let exhausted = plan_vendor_credit_from_bills(
            Some(5),
            &[ReturnLineInput {
                id: 104,
                purchase_order_line_id: Some(11),
                product_id: 10,
                product_uom: 1,
                product_uom_qty: 0.01,
                price_unit: 25.0,
            }],
            &po_lines,
            &[bill],
            &prior,
            &VendorCreditRequestMetadata::default(),
        );
        assert!(matches!(
            exhausted,
            Err(VendorCreditBlockReason::ReturnQuantityExceedsRemaining { .. })
        ));
    }

    #[test]
    fn final_return_absorbs_rounding_remainder_with_zero_penny_drift() {
        // Bill for qty 3: net 100.00, tax 18.01, total 118.01 (neither net nor tax divides evenly by 3).
        let bill =
            extract_posted_bill_source(&sample_taxed_bill_snapshot(43, 3.0, 100.0, 18.01, 2))
                .expect("posted bill should extract cleanly");
        let po_lines = vec![SourcePoLineInput {
            id: 12,
            product_id: 10,
            product_uom: 1,
            price_unit: 100.0 / 3.0,
            invoice_lines: vec![4301],
        }];

        let mut prior = PriorCreditState::default();
        let mut cumulative_net = 0_i64;
        let mut cumulative_tax = 0_i64;
        let mut cumulative_total = 0_i64;

        for step in 1..=3_u64 {
            let plan = plan_vendor_credit_from_bills(
                Some(6),
                &[ReturnLineInput {
                    id: 200 + step,
                    purchase_order_line_id: Some(12),
                    product_id: 10,
                    product_uom: 1,
                    product_uom_qty: 1.0,
                    price_unit: 100.0 / 3.0,
                }],
                &po_lines,
                std::slice::from_ref(&bill),
                &prior,
                &VendorCreditRequestMetadata::default(),
            )
            .expect("each 1/3 return should succeed");

            assert_eq!(plan.expense_lines[0].is_final_return, step == 3);
            assert_eq!(
                plan.amount_untaxed_doc_minor + plan.amount_tax_doc_minor,
                plan.amount_total_doc_minor
            );
            assert_eq!(
                plan.amount_untaxed_ledger_minor + plan.amount_tax_ledger_minor,
                plan.amount_total_ledger_minor
            );

            cumulative_net += plan.amount_untaxed_doc_minor;
            cumulative_tax += plan.amount_tax_doc_minor;
            cumulative_total += plan.amount_total_doc_minor;

            let meta = plan.build_move_metadata(600 + step, Some(6));
            prior
                .record_allocations(&meta.line_allocations)
                .expect("prior allocation recording should succeed");
        }

        // Exact conservation: 33.33 + 33.34 + 33.33 = 100.00; 6.00 + 6.01 + 6.00 = 18.01.
        assert_eq!(cumulative_net, 10_000);
        assert_eq!(cumulative_tax, 1_801);
        assert_eq!(cumulative_total, 11_801);
    }

    #[test]
    fn final_return_absorbs_remainder_even_after_under_rounded_prior_credits() {
        // Suppose two prior returns each credited 33.33 (66.66 total) on a 100.00 bill of qty 3.
        // The final return of 1 MUST absorb 33.34 so cumulative equals 100.00 exact.
        let (final_net, is_final) =
            proportional_credit_minor(10_000, 6_666, 3.0, 2.0, 1.0).expect("final absorption");
        assert!(is_final);
        assert_eq!(final_net, 3_334);
        assert_eq!(6_666 + final_net, 10_000);

        // Zero-decimal currency (e.g. RWF): qty 3, net 100, tax 18 -> 33 + 34 + 33 = 100.
        let (r1, f1) = proportional_credit_minor(100, 0, 3.0, 0.0, 1.0).expect("r1");
        let (r2, f2) = proportional_credit_minor(100, r1, 3.0, 1.0, 1.0).expect("r2");
        let (r3, f3) = proportional_credit_minor(100, r1 + r2, 3.0, 2.0, 1.0).expect("r3");
        assert!(!f1 && !f2 && f3);
        assert_eq!((r1, r2, r3), (33, 34, 33));
        assert_eq!(r1 + r2 + r3, 100);
    }

    #[test]
    fn ambiguous_legacy_multiple_matching_bill_lines_blocked_for_review() {
        let bill1 =
            extract_posted_bill_source(&sample_taxed_bill_snapshot(51, 2.0, 100.0, 18.0, 2))
                .expect("bill1");
        let bill2 =
            extract_posted_bill_source(&sample_taxed_bill_snapshot(52, 2.0, 100.0, 18.0, 2))
                .expect("bill2");

        // Legacy PO with two identical product lines, and return line has no purchase_order_line_id.
        let po_lines = vec![
            SourcePoLineInput {
                id: 21,
                product_id: 10,
                product_uom: 1,
                price_unit: 50.0,
                invoice_lines: vec![5101],
            },
            SourcePoLineInput {
                id: 22,
                product_id: 10,
                product_uom: 1,
                price_unit: 50.0,
                invoice_lines: vec![5201],
            },
        ];

        let err = plan_vendor_credit_from_bills(
            Some(9),
            &[ReturnLineInput {
                id: 301,
                purchase_order_line_id: None,
                product_id: 10,
                product_uom: 1,
                product_uom_qty: 1.0,
                price_unit: 50.0,
            }],
            &po_lines,
            &[bill1.clone(), bill2.clone()],
            &PriorCreditState::default(),
            &VendorCreditRequestMetadata::default(),
        );
        assert!(matches!(
            err,
            Err(VendorCreditBlockReason::AmbiguousBillLineLinkage {
                purchase_return_line_id: 301,
                ..
            })
        ));

        // Even with purchase_order_line_id set, if a single PO line spans two posted bills
        // without explicit disambiguation, fail closed for review.
        let split_po_lines = vec![SourcePoLineInput {
            id: 21,
            product_id: 10,
            product_uom: 1,
            price_unit: 50.0,
            invoice_lines: vec![5101, 5201],
        }];
        let err_multi_bill = plan_vendor_credit_from_bills(
            Some(9),
            &[ReturnLineInput {
                id: 302,
                purchase_order_line_id: Some(21),
                product_id: 10,
                product_uom: 1,
                product_uom_qty: 1.0,
                price_unit: 50.0,
            }],
            &split_po_lines,
            &[bill1, bill2],
            &PriorCreditState::default(),
            &VendorCreditRequestMetadata::default(),
        );
        assert!(matches!(
            err_multi_bill,
            Err(VendorCreditBlockReason::AmbiguousBillLineLinkage {
                purchase_return_line_id: 302,
                ..
            })
        ));
    }

    #[test]
    fn missing_posted_tax_split_or_account_identity_blocked_for_review() {
        // Case 1: Bill line carries tax delta (118 vs 100) without tax_ids / tax line.
        let mut missing_tax_split = sample_taxed_bill_snapshot(61, 2.0, 100.0, 18.0, 2);
        missing_tax_split.lines.remove(1); // drop posted tax line
        missing_tax_split.lines[0].tax_ids.clear();
        let err_tax = extract_posted_bill_source(&missing_tax_split);
        assert!(matches!(
            err_tax,
            Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit { bill_id: 61, .. })
        ));

        // Case 2: Posted tax line has account_id = 0 (missing tax account identity).
        let mut missing_tax_account = sample_taxed_bill_snapshot(62, 2.0, 100.0, 18.0, 2);
        missing_tax_account.lines[1].account_id = 0;
        let err_tax_acct = extract_posted_bill_source(&missing_tax_account);
        assert!(matches!(
            err_tax_acct,
            Err(VendorCreditBlockReason::AmbiguousOrMissingTaxSplit { bill_id: 62, .. })
        ));

        // Case 3: Missing payable account on posted bill.
        let mut missing_payable = sample_taxed_bill_snapshot(63, 2.0, 100.0, 18.0, 2);
        missing_payable.lines.pop();
        let err_payable = extract_posted_bill_source(&missing_payable);
        assert!(matches!(
            err_payable,
            Err(VendorCreditBlockReason::AmbiguousOrMissingPayableAccount { bill_id: 63, .. })
        ));

        // Case 4: Unattributed legacy prior vendor credit blocks automated repeat credit.
        let bill = extract_posted_bill_source(&sample_taxed_bill_snapshot(64, 2.0, 100.0, 18.0, 2))
            .expect("valid bill");
        let po_lines = vec![SourcePoLineInput {
            id: 31,
            product_id: 10,
            product_uom: 1,
            price_unit: 50.0,
            invoice_lines: vec![6401],
        }];
        let mut prior = PriorCreditState::default();
        prior.mark_ambiguous_bill(64, 999);
        let err_prior = plan_vendor_credit_from_bills(
            Some(10),
            &[ReturnLineInput {
                id: 401,
                purchase_order_line_id: Some(31),
                product_id: 10,
                product_uom: 1,
                product_uom_qty: 1.0,
                price_unit: 50.0,
            }],
            &po_lines,
            &[bill],
            &prior,
            &VendorCreditRequestMetadata::default(),
        );
        assert!(matches!(
            err_prior,
            Err(VendorCreditBlockReason::AmbiguousPriorVendorCredit {
                bill_id: 64,
                credit_move_id: 999,
            })
        ));
    }

    #[test]
    fn foreign_currency_bill_conserves_both_doc_and_ledger_amounts_on_final_return() {
        // USD bill (100.00 + 18.00 tax = 118.00) converted to RWF (0 decimals) at 1301.0 ->
        // net ledger = 130_100, tax ledger = 23_418, total ledger = 153_518.
        let snapshot = PostedBillSnapshot {
            bill_id: 70,
            bill_name: "BILL/0070".into(),
            bill_ref: None,
            journal_id: 7,
            partner_id: 22,
            currency_id: 2,
            company_currency_id: 1,
            currency_decimals: 2,
            company_currency_decimals: 0,
            amount_tax: 18.0,
            lines: vec![
                BillMoveLineInput {
                    id: 7001,
                    account_id: 5001,
                    is_payable: false,
                    name: "FX Product".into(),
                    quantity: 3.0,
                    price_unit: 100.0 / 3.0,
                    discount: 0.0,
                    price_subtotal: 100.0,
                    price_total: 118.0,
                    debit: 130_100.0,
                    credit: 0.0,
                    tax_base_amount: 0.0,
                    tax_line_id: None,
                    tax_group_id: None,
                    tax_ids: vec![18],
                    exclude_from_invoice_tab: false,
                    product_id: Some(10),
                    product_uom_id: Some(1),
                    analytic_account_id: None,
                    analytic_tag_ids: vec![],
                },
                BillMoveLineInput {
                    id: 7002,
                    account_id: 1401,
                    is_payable: false,
                    name: "Purchase VAT 18%".into(),
                    quantity: 1.0,
                    price_unit: 18.0,
                    discount: 0.0,
                    price_subtotal: 18.0,
                    price_total: 18.0,
                    debit: 23_418.0,
                    credit: 0.0,
                    tax_base_amount: 100.0,
                    tax_line_id: Some(18),
                    tax_group_id: Some(3),
                    tax_ids: vec![],
                    exclude_from_invoice_tab: true,
                    product_id: None,
                    product_uom_id: None,
                    analytic_account_id: None,
                    analytic_tag_ids: vec![],
                },
                BillMoveLineInput {
                    id: 7003,
                    account_id: 2001,
                    is_payable: true,
                    name: "Accounts Payable".into(),
                    quantity: 1.0,
                    price_unit: 118.0,
                    discount: 0.0,
                    price_subtotal: 118.0,
                    price_total: 118.0,
                    debit: 0.0,
                    credit: 153_518.0,
                    tax_base_amount: 0.0,
                    tax_line_id: None,
                    tax_group_id: None,
                    tax_ids: vec![],
                    exclude_from_invoice_tab: true,
                    product_id: None,
                    product_uom_id: None,
                    analytic_account_id: None,
                    analytic_tag_ids: vec![],
                },
            ],
        };
        let bill = extract_posted_bill_source(&snapshot).expect("FX bill should extract");
        let po_lines = vec![SourcePoLineInput {
            id: 41,
            product_id: 10,
            product_uom: 1,
            price_unit: 100.0 / 3.0,
            invoice_lines: vec![7001],
        }];

        let mut prior = PriorCreditState::default();
        let (mut doc_net, mut doc_tax, mut led_net, mut led_tax) = (0_i64, 0_i64, 0_i64, 0_i64);
        for step in 1..=3_u64 {
            let plan = plan_vendor_credit_from_bills(
                Some(12),
                &[ReturnLineInput {
                    id: 500 + step,
                    purchase_order_line_id: Some(41),
                    product_id: 10,
                    product_uom: 1,
                    product_uom_qty: 1.0,
                    price_unit: 100.0 / 3.0,
                }],
                &po_lines,
                std::slice::from_ref(&bill),
                &prior,
                &VendorCreditRequestMetadata::default(),
            )
            .expect("FX partial return should succeed");
            doc_net += plan.amount_untaxed_doc_minor;
            doc_tax += plan.amount_tax_doc_minor;
            led_net += plan.amount_untaxed_ledger_minor;
            led_tax += plan.amount_tax_ledger_minor;
            prior
                .record_allocations(
                    &plan
                        .build_move_metadata(700 + step, Some(12))
                        .line_allocations,
                )
                .expect("record FX prior");
        }
        assert_eq!((doc_net, doc_tax), (10_000, 1_800));
        assert_eq!((led_net, led_tax), (130_100, 23_418));
    }

    #[test]
    fn same_return_duplicate_lines_cannot_exceed_bill_line_and_absorb_final_rounding() {
        let bill =
            extract_posted_bill_source(&sample_taxed_bill_snapshot(80, 3.0, 100.0, 18.01, 2))
                .expect("bill");
        let po_lines = vec![SourcePoLineInput {
            id: 51,
            product_id: 10,
            product_uom: 1,
            price_unit: 100.0 / 3.0,
            invoice_lines: vec![8001],
        }];

        // Three lines inside ONE return summing to full qty 3.
        let plan = plan_vendor_credit_from_bills(
            Some(15),
            &[
                ReturnLineInput {
                    id: 1,
                    purchase_order_line_id: Some(51),
                    product_id: 10,
                    product_uom: 1,
                    product_uom_qty: 1.0,
                    price_unit: 100.0 / 3.0,
                },
                ReturnLineInput {
                    id: 2,
                    purchase_order_line_id: Some(51),
                    product_id: 10,
                    product_uom: 1,
                    product_uom_qty: 1.0,
                    price_unit: 100.0 / 3.0,
                },
                ReturnLineInput {
                    id: 3,
                    purchase_order_line_id: Some(51),
                    product_id: 10,
                    product_uom: 1,
                    product_uom_qty: 1.0,
                    price_unit: 100.0 / 3.0,
                },
            ],
            &po_lines,
            std::slice::from_ref(&bill),
            &PriorCreditState::default(),
            &VendorCreditRequestMetadata::default(),
        )
        .expect("three intra-return lines summing to 3 should succeed");
        assert_eq!(plan.amount_untaxed_doc_minor, 10_000);
        assert_eq!(plan.amount_tax_doc_minor, 1_801);
        assert_eq!(plan.amount_total_doc_minor, 11_801);
        assert!(plan.expense_lines[2].is_final_return);

        // Two lines inside ONE return summing to 4 (> 3) must fail.
        let over = plan_vendor_credit_from_bills(
            Some(15),
            &[
                ReturnLineInput {
                    id: 10,
                    purchase_order_line_id: Some(51),
                    product_id: 10,
                    product_uom: 1,
                    product_uom_qty: 2.0,
                    price_unit: 100.0 / 3.0,
                },
                ReturnLineInput {
                    id: 11,
                    purchase_order_line_id: Some(51),
                    product_id: 10,
                    product_uom: 1,
                    product_uom_qty: 2.0,
                    price_unit: 100.0 / 3.0,
                },
            ],
            &po_lines,
            &[bill],
            &PriorCreditState::default(),
            &VendorCreditRequestMetadata::default(),
        );
        assert!(matches!(
            over,
            Err(VendorCreditBlockReason::ReturnQuantityExceedsRemaining {
                purchase_return_line_id: 11,
                ..
            })
        ));
    }

    #[test]
    fn multi_line_bill_with_shared_tax_splits_proportionally_per_line() {
        // Two lines on one bill: Line A qty 2 net 100.00 (tax 18.00), Line B qty 1 net 200.00 (tax 36.00).
        // Aggregated posted tax line = 54.00 on base 300.00.
        let snapshot = PostedBillSnapshot {
            bill_id: 90,
            bill_name: "BILL/0090".into(),
            bill_ref: None,
            journal_id: 7,
            partner_id: 22,
            currency_id: 1,
            company_currency_id: 1,
            currency_decimals: 2,
            company_currency_decimals: 2,
            amount_tax: 54.0,
            lines: vec![
                BillMoveLineInput {
                    id: 9001,
                    account_id: 5001,
                    is_payable: false,
                    name: "Line A".into(),
                    quantity: 2.0,
                    price_unit: 50.0,
                    discount: 0.0,
                    price_subtotal: 100.0,
                    price_total: 118.0,
                    debit: 100.0,
                    credit: 0.0,
                    tax_base_amount: 0.0,
                    tax_line_id: None,
                    tax_group_id: None,
                    tax_ids: vec![18],
                    exclude_from_invoice_tab: false,
                    product_id: Some(10),
                    product_uom_id: Some(1),
                    analytic_account_id: None,
                    analytic_tag_ids: vec![],
                },
                BillMoveLineInput {
                    id: 9002,
                    account_id: 5002,
                    is_payable: false,
                    name: "Line B".into(),
                    quantity: 1.0,
                    price_unit: 200.0,
                    discount: 0.0,
                    price_subtotal: 200.0,
                    price_total: 236.0,
                    debit: 200.0,
                    credit: 0.0,
                    tax_base_amount: 0.0,
                    tax_line_id: None,
                    tax_group_id: None,
                    tax_ids: vec![18],
                    exclude_from_invoice_tab: false,
                    product_id: Some(11),
                    product_uom_id: Some(1),
                    analytic_account_id: None,
                    analytic_tag_ids: vec![],
                },
                BillMoveLineInput {
                    id: 9003,
                    account_id: 1401,
                    is_payable: false,
                    name: "VAT 18%".into(),
                    quantity: 1.0,
                    price_unit: 54.0,
                    discount: 0.0,
                    price_subtotal: 54.0,
                    price_total: 54.0,
                    debit: 54.0,
                    credit: 0.0,
                    tax_base_amount: 300.0,
                    tax_line_id: Some(18),
                    tax_group_id: Some(3),
                    tax_ids: vec![],
                    exclude_from_invoice_tab: true,
                    product_id: None,
                    product_uom_id: None,
                    analytic_account_id: None,
                    analytic_tag_ids: vec![],
                },
                BillMoveLineInput {
                    id: 9004,
                    account_id: 2001,
                    is_payable: true,
                    name: "AP".into(),
                    quantity: 1.0,
                    price_unit: 354.0,
                    discount: 0.0,
                    price_subtotal: 354.0,
                    price_total: 354.0,
                    debit: 0.0,
                    credit: 354.0,
                    tax_base_amount: 0.0,
                    tax_line_id: None,
                    tax_group_id: None,
                    tax_ids: vec![],
                    exclude_from_invoice_tab: true,
                    product_id: None,
                    product_uom_id: None,
                    analytic_account_id: None,
                    analytic_tag_ids: vec![],
                },
            ],
        };
        let bill = extract_posted_bill_source(&snapshot).expect("multi-line bill should extract");
        let po_lines = vec![
            SourcePoLineInput {
                id: 61,
                product_id: 10,
                product_uom: 1,
                price_unit: 50.0,
                invoice_lines: vec![9001],
            },
            SourcePoLineInput {
                id: 62,
                product_id: 11,
                product_uom: 1,
                price_unit: 200.0,
                invoice_lines: vec![9002],
            },
        ];

        // Return half of Line A -> 50.00 + 9.00 = 59.00 on account 5001 (NOT 5002).
        let plan = plan_vendor_credit_from_bills(
            Some(20),
            &[ReturnLineInput {
                id: 701,
                purchase_order_line_id: Some(61),
                product_id: 10,
                product_uom: 1,
                product_uom_qty: 1.0,
                price_unit: 50.0,
            }],
            &po_lines,
            &[bill],
            &PriorCreditState::default(),
            &VendorCreditRequestMetadata::default(),
        )
        .expect("half return of Line A should succeed");
        assert_eq!(plan.amount_untaxed_doc_minor, 5000);
        assert_eq!(plan.amount_tax_doc_minor, 900);
        assert_eq!(plan.amount_total_doc_minor, 5900);
        assert_eq!(plan.expense_lines[0].expense_account_id, 5001);
        assert_eq!(plan.tax_lines[0].tax_account_id, 1401);
    }
}
