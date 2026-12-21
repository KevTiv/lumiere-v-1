//! Unified cross-channel duplicate detection and provider-evidence reconciliation (PAY-03).
//!
//! Connects all three payment intake channels to the same canonical duplicate rules:
//! 1. Invoice payment requests / Mobile Money collection intents (`PaymentCollectionIntent`)
//! 2. Manual payment entry (`PaymentTransaction`, `AccountPayment`)
//! 3. Bank statement imports (`BankStatementImportLine`, `AccountBankStatementLine`)
//!
//! Also reconciles gross, fee, and net amounts in exact integer minor units against
//! provider settlement evidence and routes uncertain outcomes (pending, timeout,
//! unknown, unverified callback) to explicit review rather than auto-posting.

use serde::{Deserialize, Serialize};
use spacetimedb::ReducerContext;

use crate::accounting::bank_reconciliation::{account_bank_statement, account_bank_statement_line};
use crate::accounting::money::pilot_money_minor_units;
use crate::accounting::payment_fees::FeeBearerPolicy;
use crate::accounting::payment_management::payment_transaction;
use crate::accounting::payments::account_payment;
use crate::core::reference::require_currency_by_id;
use crate::integrations::payment_provider::payment_collection_intent;
use crate::types::{
    PaymentDirection, PaymentIntentState, PaymentState, PaymentTransactionStatus, PaymentType,
};

/// Microseconds per UTC calendar day (`86_400 * 1_000_000`).
pub const MICROS_PER_DAY: i64 = 86_400_000_000;

/// Origin channel for a payment record participating in unified deduplication.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PaymentIntakeChannel {
    MobileMoneyIntent,
    ManualPayment,
    BankStatementImport,
}

impl PaymentIntakeChannel {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::MobileMoneyIntent => "mobile_money_intent",
            Self::ManualPayment => "manual_payment",
            Self::BankStatementImport => "bank_statement_import",
        }
    }
}

/// Reason two payment records across channels collided.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DuplicateMatchKind {
    /// Identical canonical provider reference / external reference / financial transaction ID.
    ProviderReference,
    /// Identical caller or provider idempotency key.
    IdempotencyKey,
    /// Identical `(company, currency, direction, amount_minor, utc_day, counterparty)` fingerprint.
    AmountDateCounterparty,
}

/// Canonicalize a provider/external payment reference for cross-channel comparison.
/// Matches `payment_management::fingerprint_reference` so persisted fingerprints align.
#[must_use]
pub fn canonical_provider_reference(raw: &str) -> String {
    raw.trim().to_ascii_lowercase().replace([' ', '-', '_'], "")
}

/// Collect normalized non-empty canonical provider references from an optional JSON metadata blob.
#[must_use]
pub fn extract_metadata_provider_references(metadata: Option<&str>) -> Vec<String> {
    let Some(raw) = metadata.map(str::trim).filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Vec::new();
    };
    let keys = [
        "reference",
        "externalReference",
        "external_reference",
        "providerReference",
        "provider_reference",
        "intentKey",
        "intent_key",
        "financialTransactionId",
        "financial_transaction_id",
    ];
    let mut refs = Vec::new();
    for key in keys {
        if let Some(val) = map.get(key).and_then(serde_json::Value::as_str) {
            let norm = canonical_provider_reference(val);
            if !norm.is_empty() && !refs.contains(&norm) {
                refs.push(norm);
            }
        }
    }
    refs
}

/// Build the unified `(company, currency, direction, amount_minor, utc_day, counterparty)`
/// composite fingerprint used when provider references are absent or unaligned.
#[must_use]
pub fn composite_payment_fingerprint(
    company_id: u64,
    currency_id: u64,
    direction: &str,
    amount_minor: i64,
    occurred_at_micros: i64,
    counterparty_key: &str,
) -> String {
    let utc_day = occurred_at_micros.div_euclid(MICROS_PER_DAY);
    let normalized_dir = direction.trim().to_ascii_lowercase();
    let normalized_cp = counterparty_key.trim().to_ascii_lowercase();
    format!("{company_id}:{currency_id}:{normalized_dir}:{amount_minor}:{utc_day}:{normalized_cp}")
}

/// Candidate payment entering any of the three intake channels.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DuplicateCandidate {
    pub channel: PaymentIntakeChannel,
    pub company_id: u64,
    pub currency_id: u64,
    pub direction: String,
    pub amount_minor: i64,
    pub occurred_at_micros: i64,
    pub counterparty_key: Option<String>,
    pub idempotency_key: Option<String>,
    pub provider_references: Vec<String>,
    /// Optional originating record `(channel, id)` to exclude self-linking
    /// (for example, materializing an existing `PaymentCollectionIntent` into its
    /// own `PaymentTransaction`).
    pub originating_record: Option<(PaymentIntakeChannel, u64)>,
}

/// Existing active payment record across any of the three intake channels.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExistingPaymentRecord {
    pub channel: PaymentIntakeChannel,
    pub record_id: u64,
    pub company_id: u64,
    pub currency_id: u64,
    pub direction: String,
    pub amount_minor: i64,
    pub occurred_at_micros: i64,
    pub counterparty_key: Option<String>,
    pub idempotency_key: Option<String>,
    pub provider_references: Vec<String>,
    /// Active records that already represent or claim cash (non-voided, non-reversed,
    /// non-failed, non-expired).
    pub claims_cash: bool,
}

/// Structured duplicate collision detected across channels.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateDetection {
    pub match_kind: DuplicateMatchKind,
    pub incoming_channel: PaymentIntakeChannel,
    pub existing_channel: PaymentIntakeChannel,
    pub existing_record_id: u64,
    pub matched_key: String,
    pub reason: String,
}

/// Run the unified duplicate check across MoMo intents, manual payments, and bank statement imports.
///
/// Priority order:
/// 1. Exact canonical provider reference / external reference match (blocks cross-channel replays
///    such as manual payment or CSV statement import after API/MoMo collection success).
/// 2. Exact idempotency key match.
/// 3. Composite `(company, currency, direction, amount_minor, utc_day, counterparty)` match when
///    at least one side lacks a distinct non-empty provider reference.
#[must_use]
pub fn detect_cross_channel_duplicate(
    candidate: &DuplicateCandidate,
    existing_records: &[ExistingPaymentRecord],
) -> Option<DuplicateDetection> {
    let cand_refs: Vec<String> = candidate
        .provider_references
        .iter()
        .map(|r| canonical_provider_reference(r))
        .filter(|r| !r.is_empty())
        .collect();
    let cand_idem = candidate
        .idempotency_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let cand_fp = candidate
        .counterparty_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|cp| {
            composite_payment_fingerprint(
                candidate.company_id,
                candidate.currency_id,
                &candidate.direction,
                candidate.amount_minor,
                candidate.occurred_at_micros,
                cp,
            )
        });

    for existing in existing_records {
        if !existing.claims_cash || existing.company_id != candidate.company_id {
            continue;
        }
        if candidate.originating_record == Some((existing.channel, existing.record_id)) {
            continue;
        }

        let existing_refs: Vec<String> = existing
            .provider_references
            .iter()
            .map(|r| canonical_provider_reference(r))
            .filter(|r| !r.is_empty())
            .collect();

        // 1. Canonical provider / external reference match across all channels.
        for cref in &cand_refs {
            if existing_refs.iter().any(|eref| eref == cref) {
                return Some(DuplicateDetection {
                    match_kind: DuplicateMatchKind::ProviderReference,
                    incoming_channel: candidate.channel,
                    existing_channel: existing.channel,
                    existing_record_id: existing.record_id,
                    matched_key: cref.clone(),
                    reason: format!(
                        "provider reference '{cref}' is already recorded by {} #{}",
                        existing.channel.as_str(),
                        existing.record_id
                    ),
                });
            }
        }

        // 2. Idempotency key match.
        if let (Some(c_key), Some(e_key)) = (
            cand_idem,
            existing
                .idempotency_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty()),
        ) {
            if c_key == e_key {
                return Some(DuplicateDetection {
                    match_kind: DuplicateMatchKind::IdempotencyKey,
                    incoming_channel: candidate.channel,
                    existing_channel: existing.channel,
                    existing_record_id: existing.record_id,
                    matched_key: c_key.to_string(),
                    reason: format!(
                        "idempotency key '{c_key}' already exists on {} #{}",
                        existing.channel.as_str(),
                        existing.record_id
                    ),
                });
            }
        }

        // 3. Amount + UTC day + counterparty composite fingerprint.
        // Only skipped when BOTH sides carry distinct non-empty provider references
        // (legitimate separate transactions for the same customer on the same day).
        if cand_refs.is_empty() || existing_refs.is_empty() {
            if let (Some(ref c_fp), Some(e_cp)) = (
                &cand_fp,
                existing
                    .counterparty_key
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
            ) {
                let e_fp = composite_payment_fingerprint(
                    existing.company_id,
                    existing.currency_id,
                    &existing.direction,
                    existing.amount_minor,
                    existing.occurred_at_micros,
                    e_cp,
                );
                if c_fp == &e_fp {
                    return Some(DuplicateDetection {
                        match_kind: DuplicateMatchKind::AmountDateCounterparty,
                        incoming_channel: candidate.channel,
                        existing_channel: existing.channel,
                        existing_record_id: existing.record_id,
                        matched_key: c_fp.clone(),
                        reason: format!(
                            "matching amount, date, and counterparty already recorded by {} #{}",
                            existing.channel.as_str(),
                            existing.record_id
                        ),
                    });
                }
            }
        }
    }

    None
}

/// Provider outcome certainty classification.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderOutcomeCertainty {
    Confirmed,
    Pending,
    Timeout,
    Unknown,
    UnverifiedCallback,
    Failed,
}

impl ProviderOutcomeCertainty {
    #[must_use]
    pub const fn is_uncertain(self) -> bool {
        matches!(
            self,
            Self::Pending | Self::Timeout | Self::Unknown | Self::UnverifiedCallback
        )
    }
}

/// Provider evidence snapshot for gross / fee / net settlement reconciliation.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderEvidenceSnapshot {
    pub provider_reference: String,
    pub financial_transaction_id: Option<String>,
    pub currency_code: String,
    pub gross_minor: i64,
    pub fee_minor: i64,
    pub net_minor: i64,
    pub bearer_policy: FeeBearerPolicy,
    pub certainty: ProviderOutcomeCertainty,
}

/// Internal ledger snapshot compared against [`ProviderEvidenceSnapshot`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InternalPaymentSnapshot {
    pub currency_code: String,
    pub gross_minor: i64,
    pub fee_minor: i64,
    pub net_minor: i64,
}

/// Outcome of reconciling an internal record against provider settlement evidence.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EvidenceReconciliationOutcome {
    /// Confirmed provider evidence matches gross, fee, net, and currency exactly.
    Matched,
    /// Uncertain provider outcome (pending, timeout, unknown, or unverified callback):
    /// must route to the reconciliation queue and block auto-posting.
    UncertainOutcome {
        certainty: ProviderOutcomeCertainty,
        auto_post_blocked: bool,
        reason: String,
    },
    /// Confirmed provider evidence diverges on gross, fee, net, or currency:
    /// must route to the reconciliation queue for settlement review.
    SettlementDifference {
        gross_diff_minor: i64,
        fee_diff_minor: i64,
        net_diff_minor: i64,
        auto_post_blocked: bool,
        reason: String,
    },
    /// Provider explicitly rejected or failed the collection.
    ProviderFailed { reason: String },
}

/// Reconcile internal gross, fee, and net minor-unit amounts against provider evidence.
#[must_use]
pub fn reconcile_against_provider_evidence(
    internal: &InternalPaymentSnapshot,
    evidence: &ProviderEvidenceSnapshot,
) -> EvidenceReconciliationOutcome {
    if evidence.certainty.is_uncertain() {
        return EvidenceReconciliationOutcome::UncertainOutcome {
            certainty: evidence.certainty,
            auto_post_blocked: true,
            reason: format!(
                "provider outcome is {:?}; routed to reconciliation queue and blocked from auto-posting",
                evidence.certainty
            ),
        };
    }
    if evidence.certainty == ProviderOutcomeCertainty::Failed {
        return EvidenceReconciliationOutcome::ProviderFailed {
            reason: "provider confirmed payment failure".to_string(),
        };
    }
    if evidence
        .financial_transaction_id
        .as_deref()
        .map(str::trim)
        .is_none_or(str::is_empty)
    {
        return EvidenceReconciliationOutcome::UncertainOutcome {
            certainty: ProviderOutcomeCertainty::UnverifiedCallback,
            auto_post_blocked: true,
            reason: "confirmed provider evidence is missing financial_transaction_id".to_string(),
        };
    }

    if !internal
        .currency_code
        .eq_ignore_ascii_case(&evidence.currency_code)
    {
        return EvidenceReconciliationOutcome::SettlementDifference {
            gross_diff_minor: evidence.gross_minor.saturating_sub(internal.gross_minor),
            fee_diff_minor: evidence.fee_minor.saturating_sub(internal.fee_minor),
            net_diff_minor: evidence.net_minor.saturating_sub(internal.net_minor),
            auto_post_blocked: true,
            reason: format!(
                "currency mismatch: internal={} provider={}",
                internal.currency_code, evidence.currency_code
            ),
        };
    }

    // Verify internal consistency of provider evidence itself under the agreed bearer policy.
    let evidence_expected_net = match evidence.bearer_policy {
        FeeBearerPolicy::MerchantBorne => evidence.gross_minor.saturating_sub(evidence.fee_minor),
        FeeBearerPolicy::CustomerBorne => evidence.gross_minor,
        FeeBearerPolicy::SeparatelyCharged => evidence.gross_minor,
    };
    if evidence.fee_minor < 0
        || evidence.gross_minor <= 0
        || evidence.net_minor <= 0
        || evidence.net_minor != evidence_expected_net
    {
        return EvidenceReconciliationOutcome::SettlementDifference {
            gross_diff_minor: evidence.gross_minor.saturating_sub(internal.gross_minor),
            fee_diff_minor: evidence.fee_minor.saturating_sub(internal.fee_minor),
            net_diff_minor: evidence.net_minor.saturating_sub(internal.net_minor),
            auto_post_blocked: true,
            reason: "provider evidence gross/fee/net totals are internally inconsistent"
                .to_string(),
        };
    }

    let gross_diff_minor = evidence.gross_minor.saturating_sub(internal.gross_minor);
    let fee_diff_minor = evidence.fee_minor.saturating_sub(internal.fee_minor);
    let net_diff_minor = evidence.net_minor.saturating_sub(internal.net_minor);

    if gross_diff_minor != 0 || fee_diff_minor != 0 || net_diff_minor != 0 {
        return EvidenceReconciliationOutcome::SettlementDifference {
            gross_diff_minor,
            fee_diff_minor,
            net_diff_minor,
            auto_post_blocked: true,
            reason: format!(
                "settlement difference against provider evidence (gross_diff_minor={gross_diff_minor}, fee_diff_minor={fee_diff_minor}, net_diff_minor={net_diff_minor})"
            ),
        };
    }

    EvidenceReconciliationOutcome::Matched
}

/// Collect active cash-claiming payment records across all three intake channels
/// (Mobile Money collection intents, manual payments/transactions, and bank
/// statement lines) for a single `(organization_id, company_id)` scope.
pub(crate) fn collect_company_payment_records(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    exclude_transaction_id: Option<u64>,
) -> Vec<ExistingPaymentRecord> {
    let mut records = Vec::new();

    // 1. Mobile Money collection intents (active/pending/unknown/confirmed/materialized).
    for intent in ctx
        .db
        .payment_collection_intent()
        .pay_intent_by_company()
        .filter(&company_id)
    {
        if intent.organization_id != organization_id {
            continue;
        }
        let claims_cash = matches!(
            intent.state,
            PaymentIntentState::Submitted
                | PaymentIntentState::Pending
                | PaymentIntentState::Confirmed
                | PaymentIntentState::Unknown
                | PaymentIntentState::Materialized
        );
        if !claims_cash {
            continue;
        }
        let decimals = require_currency_by_id(ctx, intent.currency_id)
            .map(|c| c.decimal_places)
            .unwrap_or(2);
        let amount_minor = intent
            .amount_text
            .parse::<f64>()
            .ok()
            .and_then(|amt| pilot_money_minor_units(amt, decimals).ok())
            .unwrap_or(0);
        let mut refs = vec![intent.intent_key.clone()];
        if let Some(fin_id) = intent.financial_transaction_id.as_ref() {
            if !fin_id.trim().is_empty() {
                refs.push(fin_id.clone());
            }
        }
        refs.extend(extract_metadata_provider_references(
            intent.metadata.as_deref(),
        ));
        records.push(ExistingPaymentRecord {
            channel: PaymentIntakeChannel::MobileMoneyIntent,
            record_id: intent.id,
            company_id: intent.company_id,
            currency_id: intent.currency_id,
            direction: "inbound".to_string(),
            amount_minor,
            occurred_at_micros: intent
                .verified_at
                .unwrap_or(intent.created_at)
                .to_micros_since_unix_epoch(),
            counterparty_key: Some(format!("partner:{}", intent.partner_id)),
            idempotency_key: Some(intent.intent_key),
            provider_references: refs,
            claims_cash: true,
        });
    }

    // 2. Operational PaymentTransactions (Draft or Posted, excluding reversal entries).
    for tx in ctx
        .db
        .payment_transaction()
        .payment_transaction_by_company()
        .filter(&company_id)
    {
        if tx.organization_id != organization_id
            || exclude_transaction_id == Some(tx.id)
            || tx.source_entity.as_deref() == Some("reversal")
        {
            continue;
        }
        let claims_cash = matches!(
            tx.status,
            PaymentTransactionStatus::Draft | PaymentTransactionStatus::Posted
        );
        if !claims_cash {
            continue;
        }
        let decimals = require_currency_by_id(ctx, tx.currency_id)
            .map(|c| c.decimal_places)
            .unwrap_or(2);
        let amount_minor = pilot_money_minor_units(tx.settlement_amount, decimals).unwrap_or(0);
        let mut refs = Vec::new();
        if let Some(ext) = tx.external_reference.as_ref() {
            if !ext.trim().is_empty() {
                refs.push(ext.clone());
            }
        }
        if !tx.reference_fingerprint.is_empty() {
            refs.push(tx.reference_fingerprint.clone());
        }
        refs.extend(extract_metadata_provider_references(tx.metadata.as_deref()));
        let direction = match tx.direction {
            PaymentDirection::Inbound => "inbound",
            PaymentDirection::Outbound => "outbound",
        };
        records.push(ExistingPaymentRecord {
            channel: PaymentIntakeChannel::ManualPayment,
            record_id: tx.id,
            company_id: tx.company_id,
            currency_id: tx.currency_id,
            direction: direction.to_string(),
            amount_minor,
            occurred_at_micros: tx.occurred_at.to_micros_since_unix_epoch(),
            counterparty_key: Some(format!("partner:{}", tx.partner_id)),
            idempotency_key: None,
            provider_references: refs,
            claims_cash: true,
        });
    }

    // 3. Direct ledger AccountPayments (Draft or Paid, excluding Reversed).
    for payment in ctx
        .db
        .account_payment()
        .payment_by_org()
        .filter(&organization_id)
    {
        if payment.company_id != company_id || payment.state == PaymentState::Reversed {
            continue;
        }
        let decimals = require_currency_by_id(ctx, payment.currency_id)
            .map(|c| c.decimal_places)
            .unwrap_or(2);
        let amount_minor = pilot_money_minor_units(payment.amount, decimals).unwrap_or(0);
        let mut refs = Vec::new();
        if let Some(ref_val) = payment.ref_.as_ref() {
            if !ref_val.trim().is_empty() {
                refs.push(ref_val.clone());
            }
        }
        let direction = match payment.payment_type {
            PaymentType::InBound => "inbound",
            PaymentType::OutBound => "outbound",
        };
        records.push(ExistingPaymentRecord {
            channel: PaymentIntakeChannel::ManualPayment,
            record_id: payment.id,
            company_id: payment.company_id,
            currency_id: payment.currency_id,
            direction: direction.to_string(),
            amount_minor,
            occurred_at_micros: payment.date.to_micros_since_unix_epoch(),
            counterparty_key: Some(format!("partner:{}", payment.partner_id)),
            idempotency_key: None,
            provider_references: refs,
            claims_cash: true,
        });
    }

    // 4. Imported Bank Statement Lines in company scope.
    for line in ctx
        .db
        .account_bank_statement_line()
        .bank_statement_line_by_org()
        .filter(&organization_id)
    {
        let Some(statement) = ctx
            .db
            .account_bank_statement()
            .id()
            .find(&line.statement_id)
        else {
            continue;
        };
        if statement.organization_id != organization_id || statement.company_id != company_id {
            continue;
        }
        let refs = extract_metadata_provider_references(line.metadata.as_deref());
        if refs.is_empty() {
            continue;
        }
        let line_currency_id = line.currency_id.unwrap_or(line.journal_currency_id);
        let decimals = require_currency_by_id(ctx, line_currency_id)
            .map(|c| c.decimal_places)
            .unwrap_or(2);
        let amount_minor = pilot_money_minor_units(line.amount.abs(), decimals).unwrap_or(0);
        let direction = if line.amount >= 0.0 {
            "inbound"
        } else {
            "outbound"
        };
        records.push(ExistingPaymentRecord {
            channel: PaymentIntakeChannel::BankStatementImport,
            record_id: line.id,
            company_id: statement.company_id,
            currency_id: line_currency_id,
            direction: direction.to_string(),
            amount_minor,
            occurred_at_micros: line.date.to_micros_since_unix_epoch(),
            counterparty_key: line.partner_id.map(|id| format!("partner:{id}")),
            idempotency_key: None,
            provider_references: refs,
            claims_cash: true,
        });
    }

    records
}

/// Check a candidate payment against all active company payment records across
/// MoMo intents, manual payments, and bank statements. Returns `Err` if a
/// duplicate collision would risk duplicating cash.
pub(crate) fn ensure_no_cross_channel_duplicate(
    ctx: &ReducerContext,
    organization_id: u64,
    candidate: &DuplicateCandidate,
    exclude_transaction_id: Option<u64>,
) -> Result<(), String> {
    let existing = collect_company_payment_records(
        ctx,
        organization_id,
        candidate.company_id,
        exclude_transaction_id,
    );
    if let Some(collision) = detect_cross_channel_duplicate(candidate, &existing) {
        return Err(format!(
            "Duplicate payment blocked ({:?}): {}",
            collision.match_kind, collision.reason
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pay03_manual_payment_and_statement_import_replay_after_momo_success_cannot_duplicate_cash() {
        let momo_confirmed = ExistingPaymentRecord {
            channel: PaymentIntakeChannel::MobileMoneyIntent,
            record_id: 42,
            company_id: 1,
            currency_id: 7,
            direction: "inbound".to_string(),
            amount_minor: 10_000,
            occurred_at_micros: 1_735_689_600_000_000,
            counterparty_key: Some("partner:55".to_string()),
            idempotency_key: Some("550e8400-e29b-41d4-a716-446655440000".to_string()),
            provider_references: vec![
                "550e8400-e29b-41d4-a716-446655440000".to_string(),
                "MTN-FIN-998877".to_string(),
            ],
            claims_cash: true,
        };

        // Replaying a manual payment with formatted variant of the same MoMo financial ref.
        let manual_replay = DuplicateCandidate {
            channel: PaymentIntakeChannel::ManualPayment,
            company_id: 1,
            currency_id: 7,
            direction: "inbound".to_string(),
            amount_minor: 10_000,
            occurred_at_micros: 1_735_689_900_000_000,
            counterparty_key: Some("partner:55".to_string()),
            idempotency_key: Some("manual-replay-1".to_string()),
            provider_references: vec![" mtn_fin 998877 ".to_string()],
            originating_record: None,
        };
        let dup_manual = detect_cross_channel_duplicate(&manual_replay, &[momo_confirmed.clone()])
            .expect("manual replay must be blocked");
        assert_eq!(dup_manual.match_kind, DuplicateMatchKind::ProviderReference);
        assert_eq!(
            dup_manual.existing_channel,
            PaymentIntakeChannel::MobileMoneyIntent
        );
        assert_eq!(dup_manual.existing_record_id, 42);

        // Replaying a bank statement CSV import line with the same MoMo financial ref.
        let statement_replay = DuplicateCandidate {
            channel: PaymentIntakeChannel::BankStatementImport,
            company_id: 1,
            currency_id: 7,
            direction: "inbound".to_string(),
            amount_minor: 10_000,
            occurred_at_micros: 1_735_690_000_000_000,
            counterparty_key: None,
            idempotency_key: Some("csv-import-1".to_string()),
            provider_references: vec!["MTN-FIN-998877".to_string()],
            originating_record: None,
        };
        let dup_stmt = detect_cross_channel_duplicate(&statement_replay, &[momo_confirmed.clone()])
            .expect("statement replay must be blocked");
        assert_eq!(dup_stmt.match_kind, DuplicateMatchKind::ProviderReference);
        assert_eq!(
            dup_stmt.existing_channel,
            PaymentIntakeChannel::MobileMoneyIntent
        );

        // Materializing the originating MoMo intent itself excludes self-match so it succeeds once.
        let materialize_self = DuplicateCandidate {
            originating_record: Some((PaymentIntakeChannel::MobileMoneyIntent, 42)),
            ..manual_replay
        };
        assert!(detect_cross_channel_duplicate(&materialize_self, &[momo_confirmed]).is_none());
    }

    #[test]
    fn pay03_composite_fingerprint_catches_unreferenced_replay_but_allows_distinct_refs() {
        let day_ts = 1_735_689_600_000_000_i64;
        let existing = ExistingPaymentRecord {
            channel: PaymentIntakeChannel::ManualPayment,
            record_id: 9,
            company_id: 1,
            currency_id: 7,
            direction: "inbound".to_string(),
            amount_minor: 5_000,
            occurred_at_micros: day_ts + 1_000_000,
            counterparty_key: Some("partner:12".to_string()),
            idempotency_key: None,
            provider_references: vec!["TX-FIRST".to_string()],
            claims_cash: true,
        };

        // Unreferenced replay on same day, amount, and partner is caught by composite fingerprint.
        let unreferenced_replay = DuplicateCandidate {
            channel: PaymentIntakeChannel::ManualPayment,
            company_id: 1,
            currency_id: 7,
            direction: "inbound".to_string(),
            amount_minor: 5_000,
            occurred_at_micros: day_ts + 3_600_000_000,
            counterparty_key: Some("partner:12".to_string()),
            idempotency_key: None,
            provider_references: vec![],
            originating_record: None,
        };
        let dup = detect_cross_channel_duplicate(&unreferenced_replay, &[existing.clone()])
            .expect("unreferenced same-day duplicate must be flagged");
        assert_eq!(dup.match_kind, DuplicateMatchKind::AmountDateCounterparty);

        // Distinct non-empty provider reference on the same day is legitimately allowed.
        let distinct_payment = DuplicateCandidate {
            provider_references: vec!["TX-SECOND".to_string()],
            ..unreferenced_replay
        };
        assert!(detect_cross_channel_duplicate(&distinct_payment, &[existing]).is_none());
    }

    #[test]
    fn pay03_reconciles_gross_fee_net_and_routes_uncertain_outcomes_to_queue() {
        let internal = InternalPaymentSnapshot {
            currency_code: "RWF".to_string(),
            gross_minor: 10_000,
            fee_minor: 200,
            net_minor: 9_800,
        };

        // Exact match.
        let matched = reconcile_against_provider_evidence(
            &internal,
            &ProviderEvidenceSnapshot {
                provider_reference: "intent-1".to_string(),
                financial_transaction_id: Some("FIN-1".to_string()),
                currency_code: "RWF".to_string(),
                gross_minor: 10_000,
                fee_minor: 200,
                net_minor: 9_800,
                bearer_policy: FeeBearerPolicy::MerchantBorne,
                certainty: ProviderOutcomeCertainty::Confirmed,
            },
        );
        assert_eq!(matched, EvidenceReconciliationOutcome::Matched);

        // Fee discrepancy (provider charged 250 instead of 200, net 9750 instead of 9800).
        let diff = reconcile_against_provider_evidence(
            &internal,
            &ProviderEvidenceSnapshot {
                provider_reference: "intent-1".to_string(),
                financial_transaction_id: Some("FIN-1".to_string()),
                currency_code: "RWF".to_string(),
                gross_minor: 10_000,
                fee_minor: 250,
                net_minor: 9_750,
                bearer_policy: FeeBearerPolicy::MerchantBorne,
                certainty: ProviderOutcomeCertainty::Confirmed,
            },
        );
        assert!(matches!(
            diff,
            EvidenceReconciliationOutcome::SettlementDifference {
                gross_diff_minor: 0,
                fee_diff_minor: 50,
                net_diff_minor: -50,
                auto_post_blocked: true,
                ..
            }
        ));

        // Uncertain outcomes (pending, timeout, unknown, unverified callback) block auto-posting.
        for certainty in [
            ProviderOutcomeCertainty::Pending,
            ProviderOutcomeCertainty::Timeout,
            ProviderOutcomeCertainty::Unknown,
            ProviderOutcomeCertainty::UnverifiedCallback,
        ] {
            let outcome = reconcile_against_provider_evidence(
                &internal,
                &ProviderEvidenceSnapshot {
                    provider_reference: "intent-2".to_string(),
                    financial_transaction_id: None,
                    currency_code: "RWF".to_string(),
                    gross_minor: 10_000,
                    fee_minor: 200,
                    net_minor: 9_800,
                    bearer_policy: FeeBearerPolicy::MerchantBorne,
                    certainty,
                },
            );
            assert!(matches!(
                outcome,
                EvidenceReconciliationOutcome::UncertainOutcome {
                    auto_post_blocked: true,
                    ..
                }
            ));
        }
    }
}
