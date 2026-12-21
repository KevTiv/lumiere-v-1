//! Payment fee-bearer ledger posting, validation, and exact-once reversal (PAY-01).
//!
//! Supports three explicit fee-bearer policies with exact integer minor-unit
//! arithmetic via `accounting::money` and zero SpacetimeDB schema/reducer drift:
//!
//! 1. `merchant_borne`: fee deducted from merchant payout.
//!    - Inbound 100 with fee 2: Debit Cash 98, Debit Fee Expense 2, Credit Receivables 100.
//!    - Outbound 100 with fee 2: Debit Payables 100, Debit Fee Expense 2, Credit Cash 102.
//! 2. `customer_borne`: fee collected from customer (or borne by counterparty).
//!    - Inbound 100 with fee 2: Debit Cash 102, Credit Receivables 100, Credit Fee Recovery/Clearing 2.
//!    - Outbound 100 with fee 2: Debit Payables 100, Credit Cash 98, Credit Fee Recovery/Clearing 2.
//! 3. `separately_charged`: collection stays gross and fee settles in its own linked journal entry.
//!    - Collection move: Debit Cash 100, Credit Receivables 100 (unmixed gross/net totals).
//!    - Linked fee move: Debit Fee Expense 2, Credit Cash/Clearing 2.
//!
//! Reversals mirror every collection line AND every linked separate fee move exactly once.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::accounting::money::{pilot_money_minor_units, validate_pilot_money_amount};
use crate::types::{AccountInternalGroup, PaymentDirection, PaymentFeeBearer};

/// Metadata key on `PaymentFee.metadata` specifying the explicit fee-bearer policy.
pub(crate) const FEE_BEARER_POLICY_META_KEY: &str = "feeBearerPolicy";
/// Alternate snake_case metadata key accepted on `PaymentFee.metadata`.
pub(crate) const FEE_BEARER_POLICY_SNAKE_KEY: &str = "fee_bearer_policy";
/// Boolean metadata key marking a fee as separately charged.
pub(crate) const SEPARATELY_CHARGED_META_KEY: &str = "separatelyCharged";
/// Alternate snake_case boolean metadata key for separately charged fees.
pub(crate) const SEPARATELY_CHARGED_SNAKE_KEY: &str = "separately_charged";
/// Optional offset settlement account override for separately charged fees.
pub(crate) const FEE_SETTLEMENT_ACCOUNT_META_KEY: &str = "settlementAccountId";
/// Metadata key persisted on `AccountMove.metadata` and `PaymentTransaction.metadata`
/// linking gross, settlement, net, fee bearer totals, and separate fee move IDs.
pub(crate) const PAYMENT_FEE_POSTING_META_KEY: &str = "paymentFeePosting";
/// Metadata key persisted on a separate fee `AccountMove.metadata`.
pub(crate) const SEPARATE_FEE_LINK_META_KEY: &str = "separateFeeSettlement";
/// `accounting_operation_receipt.action_kind` guarding exact-once fee settlement reversal.
pub(crate) const FEE_REVERSAL_RECEIPT_KIND: &str = "reverse_payment_fee_settlement";

/// Agreed policy for who bears a payment fee and how it posts to the ledger.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeeBearerPolicy {
    MerchantBorne,
    CustomerBorne,
    SeparatelyCharged,
}

impl FeeBearerPolicy {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::MerchantBorne => "merchant_borne",
            Self::CustomerBorne => "customer_borne",
            Self::SeparatelyCharged => "separately_charged",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "merchant_borne" | "merchant" | "company" => Ok(Self::MerchantBorne),
            "customer_borne" | "customer" | "counterparty_borne" | "supplier" => {
                Ok(Self::CustomerBorne)
            }
            "separately_charged" | "separate" | "separately_billed" => Ok(Self::SeparatelyCharged),
            other => Err(format!(
                "unsupported fee bearer policy '{other}'; expected merchant_borne, customer_borne, or separately_charged"
            )),
        }
    }
}

/// Resolve the agreed [`FeeBearerPolicy`] from `PaymentFee.bearer` and optional JSON metadata.
/// Fails closed if metadata contains an invalid or contradictory policy declaration.
pub fn resolve_fee_bearer_policy(
    bearer: &PaymentFeeBearer,
    metadata: Option<&str>,
) -> Result<FeeBearerPolicy, String> {
    let mut explicit_policy: Option<FeeBearerPolicy> = None;
    let mut separately_charged_flag: Option<bool> = None;

    if let Some(raw) = metadata.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(raw) {
            if let Some(val) = map
                .get(FEE_BEARER_POLICY_META_KEY)
                .or_else(|| map.get(FEE_BEARER_POLICY_SNAKE_KEY))
            {
                if !val.is_null() {
                    let s = val.as_str().ok_or_else(|| {
                        "payment fee metadata feeBearerPolicy must be a string".to_string()
                    })?;
                    explicit_policy = Some(FeeBearerPolicy::parse(s)?);
                }
            }
            if let Some(val) = map
                .get(SEPARATELY_CHARGED_META_KEY)
                .or_else(|| map.get(SEPARATELY_CHARGED_SNAKE_KEY))
            {
                if !val.is_null() {
                    let flag = val.as_bool().ok_or_else(|| {
                        "payment fee metadata separatelyCharged must be a boolean".to_string()
                    })?;
                    separately_charged_flag = Some(flag);
                }
            }
        }
    }

    match (explicit_policy, separately_charged_flag) {
        (Some(FeeBearerPolicy::SeparatelyCharged), Some(false)) => Err(
            "contradictory fee metadata: feeBearerPolicy is separately_charged while separatelyCharged is false"
                .to_string(),
        ),
        (Some(policy), Some(true)) if policy != FeeBearerPolicy::SeparatelyCharged => Err(
            "contradictory fee metadata: separatelyCharged=true conflicts with non-separate feeBearerPolicy"
                .to_string(),
        ),
        (Some(policy), _) => Ok(policy),
        (None, Some(true)) => Ok(FeeBearerPolicy::SeparatelyCharged),
        (None, _) => Ok(match bearer {
            PaymentFeeBearer::Company => FeeBearerPolicy::MerchantBorne,
            PaymentFeeBearer::Customer | PaymentFeeBearer::Supplier => {
                FeeBearerPolicy::CustomerBorne
            }
        }),
    }
}

/// Extract optional explicit settlement offset account override for a separately charged fee.
pub fn parse_fee_settlement_account_id(metadata: Option<&str>) -> Result<Option<u64>, String> {
    let Some(raw) = metadata.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Ok(None);
    };
    let Some(val) = map
        .get(FEE_SETTLEMENT_ACCOUNT_META_KEY)
        .or_else(|| map.get("settlement_account_id"))
    else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    let id = val
        .as_u64()
        .or_else(|| val.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
        .ok_or_else(|| {
            "payment fee metadata settlementAccountId must be a positive integer".to_string()
        })?;
    if id == 0 {
        return Err("payment fee settlementAccountId must be nonzero".to_string());
    }
    Ok(Some(id))
}

/// Validate that the account's internal group is compatible with the given [`FeeBearerPolicy`].
pub fn validate_fee_account_group(
    policy: FeeBearerPolicy,
    internal_group: Option<&AccountInternalGroup>,
) -> Result<(), String> {
    match policy {
        FeeBearerPolicy::MerchantBorne | FeeBearerPolicy::SeparatelyCharged => {
            if internal_group != Some(&AccountInternalGroup::Expense) {
                return Err(
                    "merchant-borne and separately charged fee accounts must be expense accounts"
                        .to_string(),
                );
            }
            Ok(())
        }
        FeeBearerPolicy::CustomerBorne => {
            if !matches!(
                internal_group,
                Some(
                    AccountInternalGroup::Income
                        | AccountInternalGroup::Liability
                        | AccountInternalGroup::Asset
                        | AccountInternalGroup::Expense
                )
            ) {
                return Err(
                    "customer-borne fee recovery account must be an income, liability, asset clearing, or expense recovery account"
                        .to_string(),
                );
            }
            Ok(())
        }
    }
}

/// Pure fee input snapshot for exact minor-unit ledger planning.
#[derive(Clone, Debug, PartialEq)]
pub struct PaymentFeeInput {
    pub fee_id: u64,
    pub policy: FeeBearerPolicy,
    pub amount: f64,
    pub tax_amount: f64,
    pub fee_account_id: Option<u64>,
    pub tax_account_id: Option<u64>,
    /// Optional explicit offset account for `SeparatelyCharged` fees
    /// (defaults to payment clearing account or liquidity account).
    pub settlement_offset_account_id: Option<u64>,
    pub provider_reference: Option<String>,
}

/// Pure settlement input snapshot for exact minor-unit ledger planning.
#[derive(Clone, Debug, PartialEq)]
pub struct PaymentSettlementInput {
    pub direction: PaymentDirection,
    pub gross_external_amount: f64,
    pub settlement_amount: f64,
    pub net_account_amount: f64,
    pub liquidity_account_id: Option<u64>,
    pub receivable_or_payable_account_id: Option<u64>,
    pub default_fee_clearing_account_id: Option<u64>,
    pub decimals: u8,
    pub fees: Vec<PaymentFeeInput>,
}

/// Semantic role of a planned journal entry line.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LedgerLineRole {
    CashLiquidity,
    ReceivablePayableClearing,
    FeeExpense,
    FeeRecovery,
    FeeTax,
    SeparateFeeOffset,
}

/// Single planned balanced journal move line in exact currency minor units.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedJournalLine {
    pub account_id: u64,
    pub role: LedgerLineRole,
    pub label: String,
    pub debit_minor: i64,
    pub credit_minor: i64,
    pub fee_id: Option<u64>,
}

/// Explicit separate fee journal entry (for `SeparatelyCharged` fees).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedSeparateFeeEntry {
    pub fee_ids: Vec<u64>,
    pub total_minor: i64,
    pub lines: Vec<PlannedJournalLine>,
}

/// Validated, balanced posting plan for a payment transaction and its fees.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EvaluatedPaymentFeePlan {
    pub decimals: u8,
    pub gross_minor: i64,
    pub settlement_minor: i64,
    pub net_minor: i64,
    pub merchant_fee_minor: i64,
    pub customer_fee_minor: i64,
    pub separate_fee_minor: i64,
    pub collection_total_minor: i64,
    pub collection_lines: Vec<PlannedJournalLine>,
    pub separate_fee_entry: Option<PlannedSeparateFeeEntry>,
}

/// Structured posting link persisted in `AccountMove.metadata` and `PaymentTransaction.metadata`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaymentFeePostingLink {
    pub gross_minor: i64,
    pub settlement_minor: i64,
    pub net_minor: i64,
    pub merchant_fee_minor: i64,
    pub customer_fee_minor: i64,
    pub separate_fee_minor: i64,
    pub decimal_places: u8,
    pub collection_move_id: u64,
    pub separate_fee_move_ids: Vec<u64>,
    #[serde(default)]
    pub reversal_collection_move_id: Option<u64>,
    #[serde(default)]
    pub reversal_separate_fee_move_ids: Vec<u64>,
}

/// Convert integer minor units back to major units at `decimals`.
#[must_use]
pub fn minor_to_major(minor: i64, decimals: u8) -> f64 {
    let scale = 10_f64.powi(i32::from(decimals));
    minor as f64 / scale
}

/// Extract linked [`PaymentFeePostingLink`] from `AccountMove.metadata` or `PaymentTransaction.metadata`.
pub fn parse_posting_link_from_metadata(
    metadata: Option<&str>,
) -> Result<Option<PaymentFeePostingLink>, String> {
    let Some(raw) = metadata.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Ok(None);
    };
    let Some(val) = map.get(PAYMENT_FEE_POSTING_META_KEY) else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    let link: PaymentFeePostingLink = serde_json::from_value(val.clone())
        .map_err(|_| "invalid paymentFeePosting metadata".to_string())?;
    Ok(Some(link))
}

/// Merge a JSON key-value entry into an optional JSON object metadata string.
/// Preserves existing keys when metadata is a JSON object.
pub fn merge_json_metadata(
    existing: Option<&str>,
    key: &str,
    value: serde_json::Value,
) -> Result<String, String> {
    let mut map = match existing.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => match serde_json::from_str::<serde_json::Value>(raw) {
            Ok(serde_json::Value::Object(obj)) => obj,
            _ => {
                let mut m = serde_json::Map::new();
                m.insert(
                    "rawMetadata".to_string(),
                    serde_json::Value::String(raw.to_string()),
                );
                m
            }
        },
        None => serde_json::Map::new(),
    };
    map.insert(key.to_string(), value);
    serde_json::to_string(&serde_json::Value::Object(map))
        .map_err(|_| "failed to serialize payment fee metadata".to_string())
}

/// Verify that a set of planned journal lines balances exactly (`sum(debits) == sum(credits) > 0`).
pub fn assert_lines_balanced(lines: &[PlannedJournalLine], label: &str) -> Result<i64, String> {
    if lines.len() < 2 {
        return Err(format!("{label} must contain at least two journal lines"));
    }
    let mut total_debit = 0_i64;
    let mut total_credit = 0_i64;
    for line in lines {
        if line.account_id == 0 {
            return Err(format!("{label} contains an incomplete account id"));
        }
        if line.debit_minor < 0 || line.credit_minor < 0 {
            return Err(format!(
                "{label} cannot contain negative debit or credit amounts"
            ));
        }
        if (line.debit_minor == 0) == (line.credit_minor == 0) {
            return Err(format!(
                "{label} line must have exactly one positive debit or credit side"
            ));
        }
        total_debit = total_debit
            .checked_add(line.debit_minor)
            .ok_or_else(|| format!("{label} debit total overflow"))?;
        total_credit = total_credit
            .checked_add(line.credit_minor)
            .ok_or_else(|| format!("{label} credit total overflow"))?;
    }
    if total_debit <= 0 || total_debit != total_credit {
        return Err(format!(
            "{label} is unbalanced: debit_minor={total_debit} credit_minor={total_credit}"
        ));
    }
    Ok(total_debit)
}

/// Evaluate and validate fee-bearer accounting invariants and produce exact balanced
/// journal lines (collection entry + optional separate fee settlement entry).
///
/// Fails closed on:
/// - Missing/zero cash liquidity or receivable/payable clearing accounts
/// - Missing/zero fee or fee-tax accounts for nonzero fee/tax amounts
/// - Negative fee or tax amounts
/// - Merchant-borne fee `>= gross`
/// - Contradictory gross / settlement / net / fee totals
/// - Duplicate fee IDs
pub fn evaluate_payment_fee_plan(
    input: &PaymentSettlementInput,
) -> Result<EvaluatedPaymentFeePlan, String> {
    let liquidity_account_id = input
        .liquidity_account_id
        .filter(|&id| id > 0)
        .ok_or_else(|| "cash/liquidity account is required for payment posting".to_string())?;
    let clearing_account_id = input
        .receivable_or_payable_account_id
        .filter(|&id| id > 0)
        .ok_or_else(|| {
            "receivable/payable clearing account is required for payment posting".to_string()
        })?;
    if liquidity_account_id == clearing_account_id {
        return Err(
            "cash liquidity account and receivable/payable account must be distinct".to_string(),
        );
    }

    validate_pilot_money_amount("gross_external_amount", input.gross_external_amount)?;
    validate_pilot_money_amount("settlement_amount", input.settlement_amount)?;
    validate_pilot_money_amount("net_account_amount", input.net_account_amount)?;

    let gross_minor = pilot_money_minor_units(input.gross_external_amount, input.decimals)?;
    let settlement_minor = pilot_money_minor_units(input.settlement_amount, input.decimals)?;
    let net_minor = pilot_money_minor_units(input.net_account_amount, input.decimals)?;

    if gross_minor <= 0 {
        return Err("gross_external_amount must be positive".to_string());
    }
    if settlement_minor <= 0 {
        return Err("settlement_amount must be positive".to_string());
    }
    if net_minor <= 0 {
        return Err("net_account_amount must be positive".to_string());
    }

    let mut seen_fee_ids = BTreeSet::new();
    let mut merchant_fee_minor = 0_i64;
    let mut customer_fee_minor = 0_i64;
    let mut separate_fee_minor = 0_i64;

    let mut merchant_lines: Vec<PlannedJournalLine> = Vec::new();
    let mut customer_lines: Vec<PlannedJournalLine> = Vec::new();
    let mut separate_lines: Vec<PlannedJournalLine> = Vec::new();
    let mut separate_fee_ids: Vec<u64> = Vec::new();
    let mut separate_offset_totals: Vec<(u64, i64)> = Vec::new();

    for fee in &input.fees {
        if fee.fee_id > 0 && !seen_fee_ids.insert(fee.fee_id) {
            return Err("duplicate payment fee id in settlement plan".to_string());
        }
        validate_pilot_money_amount("payment fee amount", fee.amount)?;
        validate_pilot_money_amount("payment fee tax amount", fee.tax_amount)?;
        if fee.amount < 0.0 {
            return Err("payment fee amount cannot be negative".to_string());
        }
        if fee.tax_amount < 0.0 {
            return Err("payment fee tax amount cannot be negative".to_string());
        }
        let amount_minor = pilot_money_minor_units(fee.amount, input.decimals)?;
        let tax_minor = pilot_money_minor_units(fee.tax_amount, input.decimals)?;
        if amount_minor == 0 && tax_minor == 0 {
            continue;
        }

        let fee_account_id = if amount_minor > 0 {
            let id = fee.fee_account_id.filter(|&id| id > 0).ok_or_else(|| {
                format!(
                    "fee account is required for nonzero {} fee",
                    fee.policy.as_str()
                )
            })?;
            if id == liquidity_account_id || id == clearing_account_id {
                return Err(
                    "fee account must be distinct from cash liquidity and receivable/payable accounts"
                        .to_string(),
                );
            }
            Some(id)
        } else {
            None
        };

        let tax_account_id = if tax_minor > 0 {
            Some(fee.tax_account_id.filter(|&id| id > 0).ok_or_else(|| {
                "fee tax account is required for nonzero payment fee tax".to_string()
            })?)
        } else {
            None
        };

        let combined_minor = amount_minor
            .checked_add(tax_minor)
            .ok_or_else(|| "payment fee amount overflow".to_string())?;

        match fee.policy {
            FeeBearerPolicy::MerchantBorne => {
                merchant_fee_minor = merchant_fee_minor
                    .checked_add(combined_minor)
                    .ok_or_else(|| "merchant-borne fee total overflow".to_string())?;
                if let Some(acct_id) = fee_account_id {
                    merchant_lines.push(PlannedJournalLine {
                        account_id: acct_id,
                        role: LedgerLineRole::FeeExpense,
                        label: "Payment fee expense".to_string(),
                        debit_minor: amount_minor,
                        credit_minor: 0,
                        fee_id: Some(fee.fee_id),
                    });
                }
                if let Some(tax_acct_id) = tax_account_id {
                    merchant_lines.push(PlannedJournalLine {
                        account_id: tax_acct_id,
                        role: LedgerLineRole::FeeTax,
                        label: "Payment fee tax".to_string(),
                        debit_minor: tax_minor,
                        credit_minor: 0,
                        fee_id: Some(fee.fee_id),
                    });
                }
            }
            FeeBearerPolicy::CustomerBorne => {
                customer_fee_minor = customer_fee_minor
                    .checked_add(combined_minor)
                    .ok_or_else(|| "customer-borne fee total overflow".to_string())?;
                if let Some(acct_id) = fee_account_id {
                    customer_lines.push(PlannedJournalLine {
                        account_id: acct_id,
                        role: LedgerLineRole::FeeRecovery,
                        label: "Customer-borne payment fee recovery".to_string(),
                        debit_minor: 0,
                        credit_minor: amount_minor,
                        fee_id: Some(fee.fee_id),
                    });
                }
                if let Some(tax_acct_id) = tax_account_id {
                    customer_lines.push(PlannedJournalLine {
                        account_id: tax_acct_id,
                        role: LedgerLineRole::FeeTax,
                        label: "Customer-borne payment fee tax".to_string(),
                        debit_minor: 0,
                        credit_minor: tax_minor,
                        fee_id: Some(fee.fee_id),
                    });
                }
            }
            FeeBearerPolicy::SeparatelyCharged => {
                separate_fee_minor = separate_fee_minor
                    .checked_add(combined_minor)
                    .ok_or_else(|| "separately charged fee total overflow".to_string())?;
                let offset_account_id = fee
                    .settlement_offset_account_id
                    .filter(|&id| id > 0)
                    .or_else(|| input.default_fee_clearing_account_id.filter(|&id| id > 0))
                    .unwrap_or(liquidity_account_id);
                if Some(offset_account_id) == fee_account_id {
                    return Err(
                        "separately charged fee offset account must differ from fee expense account"
                            .to_string(),
                    );
                }
                separate_fee_ids.push(fee.fee_id);
                if let Some(acct_id) = fee_account_id {
                    separate_lines.push(PlannedJournalLine {
                        account_id: acct_id,
                        role: LedgerLineRole::FeeExpense,
                        label: "Separately charged payment fee expense".to_string(),
                        debit_minor: amount_minor,
                        credit_minor: 0,
                        fee_id: Some(fee.fee_id),
                    });
                }
                if let Some(tax_acct_id) = tax_account_id {
                    separate_lines.push(PlannedJournalLine {
                        account_id: tax_acct_id,
                        role: LedgerLineRole::FeeTax,
                        label: "Separately charged payment fee tax".to_string(),
                        debit_minor: tax_minor,
                        credit_minor: 0,
                        fee_id: Some(fee.fee_id),
                    });
                }
                if let Some(existing) = separate_offset_totals
                    .iter_mut()
                    .find(|(acct, _)| *acct == offset_account_id)
                {
                    existing.1 = existing
                        .1
                        .checked_add(combined_minor)
                        .ok_or_else(|| "separate fee offset overflow".to_string())?;
                } else {
                    separate_offset_totals.push((offset_account_id, combined_minor));
                }
            }
        }
    }

    // Merchant-borne fee must strictly be less than gross.
    if merchant_fee_minor > 0 && merchant_fee_minor >= gross_minor {
        return Err("merchant-borne fee must be strictly less than gross amount".to_string());
    }

    // Validate exact gross / settlement / net invariants by direction.
    let (expected_gross_minor, expected_net_minor) = match input.direction {
        PaymentDirection::Inbound => {
            let expected_gross = settlement_minor
                .checked_add(customer_fee_minor)
                .ok_or_else(|| "inbound gross total overflow".to_string())?;
            let expected_net = expected_gross
                .checked_sub(merchant_fee_minor)
                .ok_or_else(|| "inbound net total underflow".to_string())?;
            (expected_gross, expected_net)
        }
        PaymentDirection::Outbound => {
            let expected_gross = settlement_minor
                .checked_add(merchant_fee_minor)
                .ok_or_else(|| "outbound gross total overflow".to_string())?;
            let expected_net = expected_gross
                .checked_sub(customer_fee_minor)
                .ok_or_else(|| "outbound net total underflow".to_string())?;
            (expected_gross, expected_net)
        }
    };

    if gross_minor != expected_gross_minor {
        return Err(format!(
            "contradictory gross total: gross_external_amount={} expected={} (settlement={} merchant_fee={} customer_fee={})",
            minor_to_major(gross_minor, input.decimals),
            minor_to_major(expected_gross_minor, input.decimals),
            minor_to_major(settlement_minor, input.decimals),
            minor_to_major(merchant_fee_minor, input.decimals),
            minor_to_major(customer_fee_minor, input.decimals),
        ));
    }
    if net_minor != expected_net_minor {
        return Err(format!(
            "contradictory net total: net_account_amount={} expected={} (gross={} merchant_fee={} customer_fee={})",
            minor_to_major(net_minor, input.decimals),
            minor_to_major(expected_net_minor, input.decimals),
            minor_to_major(gross_minor, input.decimals),
            minor_to_major(merchant_fee_minor, input.decimals),
            minor_to_major(customer_fee_minor, input.decimals),
        ));
    }
    if expected_net_minor <= 0 {
        return Err("net cash settlement amount must be strictly positive".to_string());
    }

    // Build balanced collection journal lines (never mixing separately charged fees).
    let mut collection_lines = Vec::with_capacity(2 + merchant_lines.len() + customer_lines.len());
    match input.direction {
        PaymentDirection::Inbound => {
            collection_lines.push(PlannedJournalLine {
                account_id: liquidity_account_id,
                role: LedgerLineRole::CashLiquidity,
                label: "Cash / Liquidity".to_string(),
                debit_minor: net_minor,
                credit_minor: 0,
                fee_id: None,
            });
            collection_lines.extend(merchant_lines);
            collection_lines.push(PlannedJournalLine {
                account_id: clearing_account_id,
                role: LedgerLineRole::ReceivablePayableClearing,
                label: "Accounts receivable".to_string(),
                debit_minor: 0,
                credit_minor: settlement_minor,
                fee_id: None,
            });
            collection_lines.extend(customer_lines);
        }
        PaymentDirection::Outbound => {
            collection_lines.push(PlannedJournalLine {
                account_id: clearing_account_id,
                role: LedgerLineRole::ReceivablePayableClearing,
                label: "Accounts payable".to_string(),
                debit_minor: settlement_minor,
                credit_minor: 0,
                fee_id: None,
            });
            collection_lines.extend(merchant_lines);
            collection_lines.push(PlannedJournalLine {
                account_id: liquidity_account_id,
                role: LedgerLineRole::CashLiquidity,
                label: "Cash / Liquidity".to_string(),
                debit_minor: 0,
                credit_minor: net_minor,
                fee_id: None,
            });
            collection_lines.extend(customer_lines);
        }
    }

    let collection_total_minor =
        assert_lines_balanced(&collection_lines, "payment collection journal entry")?;

    let separate_fee_entry = if separate_fee_minor > 0 {
        for (offset_account_id, amount_minor) in separate_offset_totals {
            separate_lines.push(PlannedJournalLine {
                account_id: offset_account_id,
                role: LedgerLineRole::SeparateFeeOffset,
                label: "Separate payment fee settlement".to_string(),
                debit_minor: 0,
                credit_minor: amount_minor,
                fee_id: None,
            });
        }
        let verified_total =
            assert_lines_balanced(&separate_lines, "separate payment fee journal entry")?;
        if verified_total != separate_fee_minor {
            return Err("separate payment fee entry total mismatch".to_string());
        }
        Some(PlannedSeparateFeeEntry {
            fee_ids: separate_fee_ids,
            total_minor: verified_total,
            lines: separate_lines,
        })
    } else {
        None
    };

    Ok(EvaluatedPaymentFeePlan {
        decimals: input.decimals,
        gross_minor,
        settlement_minor,
        net_minor,
        merchant_fee_minor,
        customer_fee_minor,
        separate_fee_minor,
        collection_total_minor,
        collection_lines,
        separate_fee_entry,
    })
}

/// Produce the exact mirror reversal lines (swapping every debit and credit) for a posted move.
pub fn mirror_journal_lines(
    original_lines: &[PlannedJournalLine],
    label: &str,
) -> Result<Vec<PlannedJournalLine>, String> {
    let _ = assert_lines_balanced(original_lines, label)?;
    let reversed: Vec<PlannedJournalLine> = original_lines
        .iter()
        .map(|line| PlannedJournalLine {
            account_id: line.account_id,
            role: line.role,
            label: format!("Reversal: {}", line.label),
            debit_minor: line.credit_minor,
            credit_minor: line.debit_minor,
            fee_id: line.fee_id,
        })
        .collect();
    let _ = assert_lines_balanced(&reversed, &format!("reversal of {label}"))?;
    Ok(reversed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    const CASH_ACCT: u64 = 1001;
    const AR_ACCT: u64 = 1200;
    const FEE_EXPENSE_ACCT: u64 = 6100;
    const FEE_RECOVERY_ACCT: u64 = 4200;
    const FEE_CLEARING_ACCT: u64 = 2150;
    const FEE_TAX_ACCT: u64 = 1450;

    /// In-memory ledger harness proving exact balanced posting and exact-once reversal
    /// across all PAY-01 fee-bearer policies.
    #[derive(Default)]
    struct FeeLedgerHarness {
        next_move_id: u64,
        moves: BTreeMap<u64, Vec<PlannedJournalLine>>,
        links: BTreeMap<u64, PaymentFeePostingLink>,
        reversed_tx_ids: BTreeSet<u64>,
    }

    impl FeeLedgerHarness {
        fn post_transaction(
            &mut self,
            tx_id: u64,
            input: &PaymentSettlementInput,
        ) -> Result<PaymentFeePostingLink, String> {
            let plan = evaluate_payment_fee_plan(input)?;
            self.next_move_id += 1;
            let collection_move_id = self.next_move_id;
            self.moves
                .insert(collection_move_id, plan.collection_lines.clone());

            let mut separate_fee_move_ids = Vec::new();
            if let Some(sep) = plan.separate_fee_entry {
                self.next_move_id += 1;
                let sep_move_id = self.next_move_id;
                self.moves.insert(sep_move_id, sep.lines);
                separate_fee_move_ids.push(sep_move_id);
            }

            let link = PaymentFeePostingLink {
                gross_minor: plan.gross_minor,
                settlement_minor: plan.settlement_minor,
                net_minor: plan.net_minor,
                merchant_fee_minor: plan.merchant_fee_minor,
                customer_fee_minor: plan.customer_fee_minor,
                separate_fee_minor: plan.separate_fee_minor,
                decimal_places: plan.decimals,
                collection_move_id,
                separate_fee_move_ids,
                reversal_collection_move_id: None,
                reversal_separate_fee_move_ids: Vec::new(),
            };
            self.links.insert(tx_id, link.clone());
            Ok(link)
        }

        /// Idempotent exact-once reversal: first call reverses collection + separate fee moves,
        /// second call is a verified no-op without inserting extra moves.
        fn reverse_transaction_once(
            &mut self,
            tx_id: u64,
        ) -> Result<PaymentFeePostingLink, String> {
            let link = self
                .links
                .get(&tx_id)
                .cloned()
                .ok_or_else(|| "transaction not posted".to_string())?;
            if self.reversed_tx_ids.contains(&tx_id) {
                return Ok(link);
            }
            let orig_collection = self
                .moves
                .get(&link.collection_move_id)
                .ok_or_else(|| "original collection move missing".to_string())?
                .clone();
            let rev_collection = mirror_journal_lines(&orig_collection, "collection move")?;
            self.next_move_id += 1;
            let rev_collection_id = self.next_move_id;
            self.moves.insert(rev_collection_id, rev_collection);

            let mut rev_sep_ids = Vec::new();
            for sep_id in &link.separate_fee_move_ids {
                let orig_sep = self
                    .moves
                    .get(sep_id)
                    .ok_or_else(|| "original separate fee move missing".to_string())?
                    .clone();
                let rev_sep = mirror_journal_lines(&orig_sep, "separate fee move")?;
                self.next_move_id += 1;
                let rev_sep_id = self.next_move_id;
                self.moves.insert(rev_sep_id, rev_sep);
                rev_sep_ids.push(rev_sep_id);
            }

            let updated = PaymentFeePostingLink {
                reversal_collection_move_id: Some(rev_collection_id),
                reversal_separate_fee_move_ids: rev_sep_ids,
                ..link
            };
            self.links.insert(tx_id, updated.clone());
            self.reversed_tx_ids.insert(tx_id);
            Ok(updated)
        }

        fn account_net_balance_minor(&self, account_id: u64) -> i64 {
            self.moves
                .values()
                .flatten()
                .filter(|line| line.account_id == account_id)
                .map(|line| line.debit_minor - line.credit_minor)
                .sum()
        }
    }

    #[test]
    fn pay01_merchant_borne_fee_2_on_100_posts_dr_cash_98_dr_fee_2_cr_ar_100() {
        let plan = evaluate_payment_fee_plan(&PaymentSettlementInput {
            direction: PaymentDirection::Inbound,
            gross_external_amount: 100.0,
            settlement_amount: 100.0,
            net_account_amount: 98.0,
            liquidity_account_id: Some(CASH_ACCT),
            receivable_or_payable_account_id: Some(AR_ACCT),
            default_fee_clearing_account_id: None,
            decimals: 2,
            fees: vec![PaymentFeeInput {
                fee_id: 1,
                policy: FeeBearerPolicy::MerchantBorne,
                amount: 2.0,
                tax_amount: 0.0,
                fee_account_id: Some(FEE_EXPENSE_ACCT),
                tax_account_id: None,
                settlement_offset_account_id: None,
                provider_reference: Some("MTN-FEE-1".into()),
            }],
        })
        .expect("merchant-borne fee plan must succeed");

        assert_eq!(plan.gross_minor, 10_000);
        assert_eq!(plan.settlement_minor, 10_000);
        assert_eq!(plan.net_minor, 9_800);
        assert_eq!(plan.merchant_fee_minor, 200);
        assert_eq!(plan.collection_total_minor, 10_000);
        assert!(plan.separate_fee_entry.is_none());

        assert_eq!(plan.collection_lines.len(), 3);
        assert_eq!(plan.collection_lines[0].account_id, CASH_ACCT);
        assert_eq!(plan.collection_lines[0].debit_minor, 9_800);
        assert_eq!(plan.collection_lines[0].credit_minor, 0);

        assert_eq!(plan.collection_lines[1].account_id, FEE_EXPENSE_ACCT);
        assert_eq!(plan.collection_lines[1].debit_minor, 200);
        assert_eq!(plan.collection_lines[1].credit_minor, 0);

        assert_eq!(plan.collection_lines[2].account_id, AR_ACCT);
        assert_eq!(plan.collection_lines[2].debit_minor, 0);
        assert_eq!(plan.collection_lines[2].credit_minor, 10_000);
    }

    #[test]
    fn pay01_customer_borne_fee_2_on_100_posts_dr_cash_102_cr_ar_100_cr_fee_recovery_2() {
        let plan = evaluate_payment_fee_plan(&PaymentSettlementInput {
            direction: PaymentDirection::Inbound,
            gross_external_amount: 102.0,
            settlement_amount: 100.0,
            net_account_amount: 102.0,
            liquidity_account_id: Some(CASH_ACCT),
            receivable_or_payable_account_id: Some(AR_ACCT),
            default_fee_clearing_account_id: None,
            decimals: 2,
            fees: vec![PaymentFeeInput {
                fee_id: 2,
                policy: FeeBearerPolicy::CustomerBorne,
                amount: 2.0,
                tax_amount: 0.0,
                fee_account_id: Some(FEE_RECOVERY_ACCT),
                tax_account_id: None,
                settlement_offset_account_id: None,
                provider_reference: None,
            }],
        })
        .expect("customer-borne fee plan must succeed");

        assert_eq!(plan.gross_minor, 10_200);
        assert_eq!(plan.settlement_minor, 10_000);
        assert_eq!(plan.net_minor, 10_200);
        assert_eq!(plan.customer_fee_minor, 200);
        assert_eq!(plan.collection_total_minor, 10_200);
        assert!(plan.separate_fee_entry.is_none());

        assert_eq!(plan.collection_lines.len(), 3);
        assert_eq!(plan.collection_lines[0].account_id, CASH_ACCT);
        assert_eq!(plan.collection_lines[0].debit_minor, 10_200);
        assert_eq!(plan.collection_lines[1].account_id, AR_ACCT);
        assert_eq!(plan.collection_lines[1].credit_minor, 10_000);
        assert_eq!(plan.collection_lines[2].account_id, FEE_RECOVERY_ACCT);
        assert_eq!(plan.collection_lines[2].credit_minor, 200);
    }

    #[test]
    fn pay01_separately_charged_fee_keeps_collection_gross_100_and_links_separate_fee_entry() {
        let plan = evaluate_payment_fee_plan(&PaymentSettlementInput {
            direction: PaymentDirection::Inbound,
            gross_external_amount: 100.0,
            settlement_amount: 100.0,
            net_account_amount: 100.0,
            liquidity_account_id: Some(CASH_ACCT),
            receivable_or_payable_account_id: Some(AR_ACCT),
            default_fee_clearing_account_id: Some(FEE_CLEARING_ACCT),
            decimals: 2,
            fees: vec![PaymentFeeInput {
                fee_id: 3,
                policy: FeeBearerPolicy::SeparatelyCharged,
                amount: 2.0,
                tax_amount: 0.0,
                fee_account_id: Some(FEE_EXPENSE_ACCT),
                tax_account_id: None,
                settlement_offset_account_id: None,
                provider_reference: Some("SEP-FEE-3".into()),
            }],
        })
        .expect("separately charged fee plan must succeed");

        assert_eq!(plan.gross_minor, 10_000);
        assert_eq!(plan.settlement_minor, 10_000);
        assert_eq!(plan.net_minor, 10_000);
        assert_eq!(plan.separate_fee_minor, 200);

        // Collection move is strictly gross 100 without mixing the separate fee.
        assert_eq!(plan.collection_lines.len(), 2);
        assert_eq!(plan.collection_lines[0].account_id, CASH_ACCT);
        assert_eq!(plan.collection_lines[0].debit_minor, 10_000);
        assert_eq!(plan.collection_lines[1].account_id, AR_ACCT);
        assert_eq!(plan.collection_lines[1].credit_minor, 10_000);

        // Separate fee move is explicit and balanced: Dr Fee Expense 2, Cr Fee Clearing 2.
        let sep = plan
            .separate_fee_entry
            .expect("separate fee entry must exist");
        assert_eq!(sep.fee_ids, vec![3]);
        assert_eq!(sep.total_minor, 200);
        assert_eq!(sep.lines.len(), 2);
        assert_eq!(sep.lines[0].account_id, FEE_EXPENSE_ACCT);
        assert_eq!(sep.lines[0].debit_minor, 200);
        assert_eq!(sep.lines[1].account_id, FEE_CLEARING_ACCT);
        assert_eq!(sep.lines[1].credit_minor, 200);
    }

    #[test]
    fn pay01_reversal_reverses_linked_gross_net_and_separate_fee_exactly_once() {
        let mut harness = FeeLedgerHarness::default();

        // 1. Merchant-borne posting + exact-once reversal.
        let merchant_input = PaymentSettlementInput {
            direction: PaymentDirection::Inbound,
            gross_external_amount: 100.0,
            settlement_amount: 100.0,
            net_account_amount: 98.0,
            liquidity_account_id: Some(CASH_ACCT),
            receivable_or_payable_account_id: Some(AR_ACCT),
            default_fee_clearing_account_id: None,
            decimals: 2,
            fees: vec![PaymentFeeInput {
                fee_id: 11,
                policy: FeeBearerPolicy::MerchantBorne,
                amount: 2.0,
                tax_amount: 0.0,
                fee_account_id: Some(FEE_EXPENSE_ACCT),
                tax_account_id: None,
                settlement_offset_account_id: None,
                provider_reference: None,
            }],
        };
        harness
            .post_transaction(100, &merchant_input)
            .expect("post");
        assert_eq!(harness.account_net_balance_minor(CASH_ACCT), 9_800);
        assert_eq!(harness.account_net_balance_minor(FEE_EXPENSE_ACCT), 200);
        assert_eq!(harness.account_net_balance_minor(AR_ACCT), -10_000);

        let rev1 = harness.reverse_transaction_once(100).expect("reverse 1");
        let move_count_after_first = harness.moves.len();
        let rev2 = harness
            .reverse_transaction_once(100)
            .expect("idempotent replay");
        assert_eq!(rev1, rev2);
        assert_eq!(
            harness.moves.len(),
            move_count_after_first,
            "double reversal must not post additional moves"
        );
        assert_eq!(harness.account_net_balance_minor(CASH_ACCT), 0);
        assert_eq!(harness.account_net_balance_minor(FEE_EXPENSE_ACCT), 0);
        assert_eq!(harness.account_net_balance_minor(AR_ACCT), 0);

        // 2. Separately charged posting + exact-once reversal of BOTH collection & fee moves.
        let sep_input = PaymentSettlementInput {
            direction: PaymentDirection::Inbound,
            gross_external_amount: 100.0,
            settlement_amount: 100.0,
            net_account_amount: 100.0,
            liquidity_account_id: Some(CASH_ACCT),
            receivable_or_payable_account_id: Some(AR_ACCT),
            default_fee_clearing_account_id: Some(FEE_CLEARING_ACCT),
            decimals: 2,
            fees: vec![PaymentFeeInput {
                fee_id: 12,
                policy: FeeBearerPolicy::SeparatelyCharged,
                amount: 1.5,
                tax_amount: 0.5,
                fee_account_id: Some(FEE_EXPENSE_ACCT),
                tax_account_id: Some(FEE_TAX_ACCT),
                settlement_offset_account_id: None,
                provider_reference: None,
            }],
        };
        let posted_sep = harness.post_transaction(200, &sep_input).expect("post sep");
        assert_eq!(posted_sep.separate_fee_move_ids.len(), 1);
        assert_eq!(harness.account_net_balance_minor(CASH_ACCT), 10_000);
        assert_eq!(harness.account_net_balance_minor(FEE_EXPENSE_ACCT), 150);
        assert_eq!(harness.account_net_balance_minor(FEE_TAX_ACCT), 50);
        assert_eq!(harness.account_net_balance_minor(FEE_CLEARING_ACCT), -200);

        let rev_sep = harness.reverse_transaction_once(200).expect("reverse sep");
        assert_eq!(rev_sep.reversal_separate_fee_move_ids.len(), 1);
        let moves_after_sep_rev = harness.moves.len();
        let rev_sep_again = harness.reverse_transaction_once(200).expect("replay sep");
        assert_eq!(rev_sep, rev_sep_again);
        assert_eq!(harness.moves.len(), moves_after_sep_rev);

        assert_eq!(harness.account_net_balance_minor(CASH_ACCT), 0);
        assert_eq!(harness.account_net_balance_minor(AR_ACCT), 0);
        assert_eq!(harness.account_net_balance_minor(FEE_EXPENSE_ACCT), 0);
        assert_eq!(harness.account_net_balance_minor(FEE_TAX_ACCT), 0);
        assert_eq!(harness.account_net_balance_minor(FEE_CLEARING_ACCT), 0);
    }

    #[test]
    fn pay01_validation_rejects_incomplete_accounts_negative_fees_fee_ge_gross_and_mismatches() {
        let base = PaymentSettlementInput {
            direction: PaymentDirection::Inbound,
            gross_external_amount: 100.0,
            settlement_amount: 100.0,
            net_account_amount: 98.0,
            liquidity_account_id: Some(CASH_ACCT),
            receivable_or_payable_account_id: Some(AR_ACCT),
            default_fee_clearing_account_id: None,
            decimals: 2,
            fees: vec![PaymentFeeInput {
                fee_id: 1,
                policy: FeeBearerPolicy::MerchantBorne,
                amount: 2.0,
                tax_amount: 0.0,
                fee_account_id: Some(FEE_EXPENSE_ACCT),
                tax_account_id: None,
                settlement_offset_account_id: None,
                provider_reference: None,
            }],
        };

        // Missing cash liquidity account.
        assert!(evaluate_payment_fee_plan(&PaymentSettlementInput {
            liquidity_account_id: None,
            ..base.clone()
        })
        .is_err());

        // Missing receivables account.
        assert!(evaluate_payment_fee_plan(&PaymentSettlementInput {
            receivable_or_payable_account_id: None,
            ..base.clone()
        })
        .is_err());

        // Missing fee account for nonzero fee.
        let mut missing_fee_acct = base.clone();
        missing_fee_acct.fees[0].fee_account_id = None;
        assert!(evaluate_payment_fee_plan(&missing_fee_acct).is_err());

        // Negative fee amount.
        let mut neg_fee = base.clone();
        neg_fee.fees[0].amount = -2.0;
        assert!(evaluate_payment_fee_plan(&neg_fee).is_err());

        // Merchant-borne fee == gross (and > gross).
        assert!(evaluate_payment_fee_plan(&PaymentSettlementInput {
            gross_external_amount: 100.0,
            settlement_amount: 100.0,
            net_account_amount: 0.0,
            fees: vec![PaymentFeeInput {
                fee_id: 1,
                policy: FeeBearerPolicy::MerchantBorne,
                amount: 100.0,
                tax_amount: 0.0,
                fee_account_id: Some(FEE_EXPENSE_ACCT),
                tax_account_id: None,
                settlement_offset_account_id: None,
                provider_reference: None,
            }],
            ..base.clone()
        })
        .is_err());

        assert!(evaluate_payment_fee_plan(&PaymentSettlementInput {
            gross_external_amount: 100.0,
            settlement_amount: 100.0,
            net_account_amount: 10.0,
            fees: vec![PaymentFeeInput {
                fee_id: 1,
                policy: FeeBearerPolicy::MerchantBorne,
                amount: 105.0,
                tax_amount: 0.0,
                fee_account_id: Some(FEE_EXPENSE_ACCT),
                tax_account_id: None,
                settlement_offset_account_id: None,
                provider_reference: None,
            }],
            ..base.clone()
        })
        .is_err());

        // Contradictory gross/net/fee totals (fee is 2 but net is 95).
        assert!(evaluate_payment_fee_plan(&PaymentSettlementInput {
            net_account_amount: 95.0,
            ..base.clone()
        })
        .is_err());

        // Contradictory customer-borne totals (fee is 2 on 100 settlement but gross left at 100).
        assert!(evaluate_payment_fee_plan(&PaymentSettlementInput {
            gross_external_amount: 100.0,
            settlement_amount: 100.0,
            net_account_amount: 102.0,
            fees: vec![PaymentFeeInput {
                fee_id: 2,
                policy: FeeBearerPolicy::CustomerBorne,
                amount: 2.0,
                tax_amount: 0.0,
                fee_account_id: Some(FEE_RECOVERY_ACCT),
                tax_account_id: None,
                settlement_offset_account_id: None,
                provider_reference: None,
            }],
            ..base
        })
        .is_err());
    }

    #[test]
    fn pay01_policy_metadata_parsing_fails_closed_on_conflicts() {
        assert_eq!(
            resolve_fee_bearer_policy(&PaymentFeeBearer::Company, None),
            Ok(FeeBearerPolicy::MerchantBorne)
        );
        assert_eq!(
            resolve_fee_bearer_policy(&PaymentFeeBearer::Customer, None),
            Ok(FeeBearerPolicy::CustomerBorne)
        );
        assert_eq!(
            resolve_fee_bearer_policy(
                &PaymentFeeBearer::Company,
                Some(r#"{"feeBearerPolicy":"separately_charged"}"#)
            ),
            Ok(FeeBearerPolicy::SeparatelyCharged)
        );
        assert_eq!(
            resolve_fee_bearer_policy(
                &PaymentFeeBearer::Company,
                Some(r#"{"separatelyCharged":true}"#)
            ),
            Ok(FeeBearerPolicy::SeparatelyCharged)
        );
        assert!(resolve_fee_bearer_policy(
            &PaymentFeeBearer::Company,
            Some(r#"{"feeBearerPolicy":"merchant_borne","separatelyCharged":true}"#)
        )
        .is_err());
        assert!(resolve_fee_bearer_policy(
            &PaymentFeeBearer::Company,
            Some(r#"{"feeBearerPolicy":"unknown_mode"}"#)
        )
        .is_err());
    }
}
