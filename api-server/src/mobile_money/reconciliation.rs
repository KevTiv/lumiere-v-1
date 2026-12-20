//! Unified duplicate checking, gross/fee/net provider-evidence reconciliation,
//! uncertain-outcome queue builder, and controlled live activation gate (PAY-03).
//!
//! Pure integer minor-unit arithmetic with zero `.unwrap()` in production code.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

/// Microseconds per UTC calendar day (`86_400 * 1_000_000`).
pub const MICROS_PER_DAY: i64 = 86_400_000_000;
/// Milliseconds per UTC calendar day (`86_400 * 1_000`).
pub const MILLIS_PER_DAY: i64 = 86_400_000;
/// Default age threshold (15 minutes) after which a `Pending`/`Submitted` intent
/// is escalated as a timed-out / stalled uncertain outcome for operator review.
pub const DEFAULT_PENDING_STALE_MS: i64 = 15 * 60 * 1000;

/// Agreed payment fee-bearer policy mirrored from SpacetimeDB `accounting::payment_fees`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeeBearerPolicy {
    MerchantBorne,
    CustomerBorne,
    SeparatelyCharged,
}

impl Default for FeeBearerPolicy {
    fn default() -> Self {
        Self::MerchantBorne
    }
}

/// Payment intake channel participating in unified deduplication and reconciliation.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PaymentChannel {
    MobileMoneyIntent,
    ManualPayment,
    BankStatementImport,
}

impl PaymentChannel {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::MobileMoneyIntent => "mobile_money_intent",
            Self::ManualPayment => "manual_payment",
            Self::BankStatementImport => "bank_statement_import",
        }
    }
}

/// Duplicate match rule that fired across channels.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DuplicateMatchKind {
    ProviderReference,
    IdempotencyKey,
    AmountDateCounterparty,
}

/// Canonicalize a provider/external reference identically to SpacetimeDB.
#[must_use]
pub fn canonical_provider_reference(raw: &str) -> String {
    raw.trim().to_ascii_lowercase().replace([' ', '-', '_'], "")
}

/// Parse an unsigned decimal string (e.g. `"100.00"`, `"25000"`, `"2.5"`) into exact
/// integer currency minor units without floating-point rounding drift.
pub fn parse_decimal_to_minor_units(raw: &str, decimals: u8) -> Result<i64, String> {
    if decimals > 6 {
        return Err("unsupported currency decimal places".to_string());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 32 {
        return Err("amount string must be non-empty and at most 32 characters".to_string());
    }
    let (negative, unsigned) = match trimmed.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, trimmed.strip_prefix('+').unwrap_or(trimmed)),
    };
    let mut parts = unsigned.split('.');
    let int_part = parts.next().unwrap_or("");
    let frac_part = parts.next().unwrap_or("");
    if parts.next().is_some()
        || int_part.is_empty()
        || !int_part.bytes().all(|b| b.is_ascii_digit())
        || !frac_part.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(format!("invalid decimal amount '{raw}'"));
    }
    let trimmed_frac = frac_part.trim_end_matches('0');
    if trimmed_frac.len() > usize::from(decimals) {
        return Err(format!(
            "amount '{raw}' exceeds {decimals} currency decimal places"
        ));
    }
    let int_val = int_part
        .parse::<i64>()
        .map_err(|_| format!("amount integer part overflow for '{raw}'"))?;
    let scale = 10_i64
        .checked_pow(u32::from(decimals))
        .ok_or_else(|| "currency scale overflow".to_string())?;
    let scaled_int = int_val
        .checked_mul(scale)
        .ok_or_else(|| "amount minor-unit overflow".to_string())?;
    let frac_val = if trimmed_frac.is_empty() {
        0_i64
    } else {
        let pad = usize::from(decimals) - trimmed_frac.len();
        let padded = format!("{trimmed_frac}{}", "0".repeat(pad));
        padded
            .parse::<i64>()
            .map_err(|_| format!("amount fractional part overflow for '{raw}'"))?
    };
    let abs_minor = scaled_int
        .checked_add(frac_val)
        .ok_or_else(|| "amount minor-unit overflow".to_string())?;
    if negative {
        abs_minor
            .checked_neg()
            .ok_or_else(|| "amount negation overflow".to_string())
    } else {
        Ok(abs_minor)
    }
}

/// Build the unified `(company, currency, direction, amount_minor, utc_day, counterparty)`
/// composite fingerprint used across channels.
#[must_use]
pub fn composite_payment_fingerprint(
    company_id: u64,
    currency_code: &str,
    direction: &str,
    amount_minor: i64,
    occurred_at_ms: i64,
    counterparty_key: &str,
) -> String {
    let utc_day = occurred_at_ms.div_euclid(MILLIS_PER_DAY);
    let curr = currency_code.trim().to_ascii_uppercase();
    let dir = direction.trim().to_ascii_lowercase();
    let cp = counterparty_key.trim().to_ascii_lowercase();
    format!("{company_id}:{curr}:{dir}:{amount_minor}:{utc_day}:{cp}")
}

/// Candidate payment checked against existing records across all intake channels.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DuplicateCandidate {
    pub channel: PaymentChannel,
    pub company_id: u64,
    pub currency_code: String,
    pub direction: String,
    pub amount_minor: i64,
    pub occurred_at_ms: i64,
    pub counterparty_key: Option<String>,
    pub idempotency_key: Option<String>,
    pub provider_references: Vec<String>,
    pub originating_record: Option<(PaymentChannel, u64)>,
}

/// Existing active record from any channel (MoMo intent, manual payment, bank import).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChannelPaymentRecord {
    pub channel: PaymentChannel,
    pub record_id: u64,
    pub company_id: u64,
    pub currency_code: String,
    pub direction: String,
    pub gross_minor: i64,
    pub fee_minor: i64,
    pub net_minor: i64,
    pub occurred_at_ms: i64,
    pub counterparty_key: Option<String>,
    pub idempotency_key: Option<String>,
    pub provider_references: Vec<String>,
    pub state: String,
    pub claims_cash: bool,
    pub source_move_id: Option<u64>,
    pub linked_transaction_id: Option<u64>,
    pub failure_reason: Option<String>,
}

/// Duplicate collision detected across intake channels.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateConflict {
    pub match_kind: DuplicateMatchKind,
    pub incoming_channel: PaymentChannel,
    pub existing_channel: PaymentChannel,
    pub existing_record_id: u64,
    pub matched_key: String,
    pub reason: String,
}

/// Run unified duplicate detection across MoMo intents, manual payments, and statement imports.
#[must_use]
pub fn check_unified_duplicate(
    candidate: &DuplicateCandidate,
    existing: &[ChannelPaymentRecord],
) -> Option<DuplicateConflict> {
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
                &candidate.currency_code,
                &candidate.direction,
                candidate.amount_minor,
                candidate.occurred_at_ms,
                cp,
            )
        });

    for row in existing {
        if !row.claims_cash || row.company_id != candidate.company_id {
            continue;
        }
        if candidate.originating_record == Some((row.channel, row.record_id)) {
            continue;
        }
        let row_refs: Vec<String> = row
            .provider_references
            .iter()
            .map(|r| canonical_provider_reference(r))
            .filter(|r| !r.is_empty())
            .collect();

        for cref in &cand_refs {
            if row_refs.iter().any(|eref| eref == cref) {
                return Some(DuplicateConflict {
                    match_kind: DuplicateMatchKind::ProviderReference,
                    incoming_channel: candidate.channel,
                    existing_channel: row.channel,
                    existing_record_id: row.record_id,
                    matched_key: cref.clone(),
                    reason: format!(
                        "provider reference '{cref}' already recorded by {} #{}",
                        row.channel.as_str(),
                        row.record_id
                    ),
                });
            }
        }

        if let (Some(c_key), Some(e_key)) = (
            cand_idem,
            row.idempotency_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty()),
        ) {
            if c_key == e_key {
                return Some(DuplicateConflict {
                    match_kind: DuplicateMatchKind::IdempotencyKey,
                    incoming_channel: candidate.channel,
                    existing_channel: row.channel,
                    existing_record_id: row.record_id,
                    matched_key: c_key.to_string(),
                    reason: format!(
                        "idempotency key '{c_key}' already exists on {} #{}",
                        row.channel.as_str(),
                        row.record_id
                    ),
                });
            }
        }

        if cand_refs.is_empty() || row_refs.is_empty() {
            if let (Some(ref c_fp), Some(e_cp)) = (
                &cand_fp,
                row.counterparty_key
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
            ) {
                let e_fp = composite_payment_fingerprint(
                    row.company_id,
                    &row.currency_code,
                    &row.direction,
                    row.gross_minor,
                    row.occurred_at_ms,
                    e_cp,
                );
                if c_fp == &e_fp {
                    return Some(DuplicateConflict {
                        match_kind: DuplicateMatchKind::AmountDateCounterparty,
                        incoming_channel: candidate.channel,
                        existing_channel: row.channel,
                        existing_record_id: row.record_id,
                        matched_key: c_fp.clone(),
                        reason: format!(
                            "matching amount, date, and counterparty already recorded by {} #{}",
                            row.channel.as_str(),
                            row.record_id
                        ),
                    });
                }
            }
        }
    }

    None
}

/// Provider outcome status parsed for reconciliation.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderOutcomeStatus {
    Confirmed,
    Pending,
    Timeout,
    Unknown,
    UnverifiedCallback,
    Failed,
}

impl ProviderOutcomeStatus {
    #[must_use]
    pub const fn is_uncertain(self) -> bool {
        matches!(
            self,
            Self::Pending | Self::Timeout | Self::Unknown | Self::UnverifiedCallback
        )
    }

    #[must_use]
    pub fn from_raw(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "confirmed" | "successful" | "success" | "settled" => Self::Confirmed,
            "pending" | "submitted" | "prepared" | "accepted" => Self::Pending,
            "timeout" | "timed_out" | "expired_local_ttl" => Self::Timeout,
            "unverified_callback" | "unverified" | "quarantined" => Self::UnverifiedCallback,
            "failed" | "rejected" | "declined" | "expired" => Self::Failed,
            _ => Self::Unknown,
        }
    }
}

/// Provider evidence submitted for gross / fee / net settlement reconciliation.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSettlementEvidence {
    pub provider_reference: String,
    #[serde(default)]
    pub financial_transaction_id: Option<String>,
    pub currency_code: String,
    pub gross_minor: i64,
    pub fee_minor: i64,
    pub net_minor: i64,
    #[serde(default)]
    pub bearer_policy: FeeBearerPolicy,
    pub status: ProviderOutcomeStatus,
}

/// Result of reconciling an internal payment against provider evidence.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceReconciliationResult {
    pub matched: bool,
    pub category: Option<ReconciliationQueueCategory>,
    pub gross_diff_minor: i64,
    pub fee_diff_minor: i64,
    pub net_diff_minor: i64,
    pub auto_post_blocked: bool,
    pub reason: String,
}

/// Reconcile internal gross/fee/net values against provider evidence in exact minor units.
#[must_use]
pub fn reconcile_provider_evidence(
    internal_currency: &str,
    internal_gross_minor: i64,
    internal_fee_minor: i64,
    internal_net_minor: i64,
    evidence: &ProviderSettlementEvidence,
) -> EvidenceReconciliationResult {
    let gross_diff = evidence.gross_minor.saturating_sub(internal_gross_minor);
    let fee_diff = evidence.fee_minor.saturating_sub(internal_fee_minor);
    let net_diff = evidence.net_minor.saturating_sub(internal_net_minor);

    if evidence.status.is_uncertain() {
        return EvidenceReconciliationResult {
            matched: false,
            category: Some(ReconciliationQueueCategory::UncertainOutcome),
            gross_diff_minor: gross_diff,
            fee_diff_minor: fee_diff,
            net_diff_minor: net_diff,
            auto_post_blocked: true,
            reason: format!(
                "uncertain provider status ({:?}); routed to reconciliation queue instead of auto-posting",
                evidence.status
            ),
        };
    }

    if evidence.status == ProviderOutcomeStatus::Failed {
        return EvidenceReconciliationResult {
            matched: false,
            category: Some(ReconciliationQueueCategory::UncertainOutcome),
            gross_diff_minor: gross_diff,
            fee_diff_minor: fee_diff,
            net_diff_minor: net_diff,
            auto_post_blocked: true,
            reason: "provider reported failure; payment cannot post".to_string(),
        };
    }

    if evidence
        .financial_transaction_id
        .as_deref()
        .map(str::trim)
        .is_none_or(str::is_empty)
    {
        return EvidenceReconciliationResult {
            matched: false,
            category: Some(ReconciliationQueueCategory::UncertainOutcome),
            gross_diff_minor: gross_diff,
            fee_diff_minor: fee_diff,
            net_diff_minor: net_diff,
            auto_post_blocked: true,
            reason: "confirmed provider evidence is missing financialTransactionId".to_string(),
        };
    }

    if !internal_currency.eq_ignore_ascii_case(&evidence.currency_code) {
        return EvidenceReconciliationResult {
            matched: false,
            category: Some(ReconciliationQueueCategory::SettlementDifference),
            gross_diff_minor: gross_diff,
            fee_diff_minor: fee_diff,
            net_diff_minor: net_diff,
            auto_post_blocked: true,
            reason: format!(
                "currency mismatch: internal={} vs provider={}",
                internal_currency, evidence.currency_code
            ),
        };
    }

    let expected_evidence_net = match evidence.bearer_policy {
        FeeBearerPolicy::MerchantBorne => evidence.gross_minor.saturating_sub(evidence.fee_minor),
        FeeBearerPolicy::CustomerBorne | FeeBearerPolicy::SeparatelyCharged => evidence.gross_minor,
    };
    if evidence.fee_minor < 0
        || evidence.gross_minor <= 0
        || evidence.net_minor <= 0
        || evidence.net_minor != expected_evidence_net
    {
        return EvidenceReconciliationResult {
            matched: false,
            category: Some(ReconciliationQueueCategory::SettlementDifference),
            gross_diff_minor: gross_diff,
            fee_diff_minor: fee_diff,
            net_diff_minor: net_diff,
            auto_post_blocked: true,
            reason: "provider settlement evidence gross/fee/net totals are internally inconsistent"
                .to_string(),
        };
    }

    if gross_diff != 0 || fee_diff != 0 || net_diff != 0 {
        return EvidenceReconciliationResult {
            matched: false,
            category: Some(ReconciliationQueueCategory::SettlementDifference),
            gross_diff_minor: gross_diff,
            fee_diff_minor: fee_diff,
            net_diff_minor: net_diff,
            auto_post_blocked: true,
            reason: format!(
                "settlement difference against provider evidence (gross={gross_diff}, fee={fee_diff}, net={net_diff})"
            ),
        };
    }

    EvidenceReconciliationResult {
        matched: true,
        category: None,
        gross_diff_minor: 0,
        fee_diff_minor: 0,
        net_diff_minor: 0,
        auto_post_blocked: false,
        reason: "gross, fee, and net match provider evidence exactly".to_string(),
    }
}

/// Queue category for the unified payment reconciliation queue.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReconciliationQueueCategory {
    UncertainOutcome,
    SettlementDifference,
    DuplicateConflict,
}

/// Actionable item in the unified payment reconciliation queue.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconciliationQueueItem {
    pub id: String,
    pub category: ReconciliationQueueCategory,
    pub channel: PaymentChannel,
    pub record_id: u64,
    pub provider_reference: Option<String>,
    pub state: String,
    pub currency_code: String,
    pub expected_gross_minor: i64,
    pub expected_fee_minor: i64,
    pub expected_net_minor: i64,
    pub gross_diff_minor: i64,
    pub fee_diff_minor: i64,
    pub net_diff_minor: i64,
    pub auto_post_blocked: bool,
    pub reason: String,
    pub recommended_action: String,
}

/// Summary counters for the reconciliation queue.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconciliationQueueSummary {
    pub total_items: usize,
    pub uncertain_outcomes: usize,
    pub settlement_differences: usize,
    pub duplicate_conflicts: usize,
    pub auto_post_blocked_count: usize,
}

/// Complete reconciliation queue response payload.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconciliationQueueSnapshot {
    pub items: Vec<ReconciliationQueueItem>,
    pub summary: ReconciliationQueueSummary,
}

/// Build the unified payment reconciliation queue across MoMo intents, manual
/// payments, bank statement imports, and optional provider evidence snapshots.
#[must_use]
pub fn build_reconciliation_queue(
    records: &[ChannelPaymentRecord],
    provider_evidence: &[ProviderSettlementEvidence],
    now_ms: i64,
    pending_stale_ms: i64,
) -> ReconciliationQueueSnapshot {
    let mut items = Vec::new();
    let mut seen_duplicate_pairs: BTreeSet<(u64, u64, String)> = BTreeSet::new();

    // 1. Route uncertain outcomes (Pending, Submitted, Prepared, Unknown, Timeout, Unverified).
    for row in records {
        let lower_state = row.state.trim().to_ascii_lowercase();
        if row.channel == PaymentChannel::MobileMoneyIntent
            && matches!(
                lower_state.as_str(),
                "prepared" | "submitted" | "pending" | "unknown"
            )
        {
            let age_ms = now_ms.saturating_sub(row.occurred_at_ms);
            let is_stale = age_ms >= pending_stale_ms;
            let reason = if lower_state == "unknown" {
                row.failure_reason.clone().unwrap_or_else(|| {
                    "provider returned an ambiguous or unverified outcome".to_string()
                })
            } else if is_stale {
                format!(
                    "collection prompt remains '{}' past timeout window ({}s elapsed)",
                    row.state,
                    age_ms / 1000
                )
            } else {
                format!(
                    "collection prompt is '{}' awaiting verified provider confirmation",
                    row.state
                )
            };
            items.push(ReconciliationQueueItem {
                id: format!("intent:{}:uncertain", row.record_id),
                category: ReconciliationQueueCategory::UncertainOutcome,
                channel: row.channel,
                record_id: row.record_id,
                provider_reference: row.provider_references.first().cloned(),
                state: row.state.clone(),
                currency_code: row.currency_code.clone(),
                expected_gross_minor: row.gross_minor,
                expected_fee_minor: row.fee_minor,
                expected_net_minor: row.net_minor,
                gross_diff_minor: 0,
                fee_diff_minor: 0,
                net_diff_minor: 0,
                auto_post_blocked: true,
                reason,
                recommended_action:
                    "Query provider status to confirm outcome; do not auto-post or initiate a second prompt."
                        .to_string(),
            });
        }

        // Flag statement import rows with duplicate/validation errors.
        if row.channel == PaymentChannel::BankStatementImport {
            if let Some(ref err) = row.failure_reason {
                let is_dup = err.to_ascii_lowercase().contains("duplicate");
                items.push(ReconciliationQueueItem {
                    id: format!("import-line:{}:review", row.record_id),
                    category: if is_dup {
                        ReconciliationQueueCategory::DuplicateConflict
                    } else {
                        ReconciliationQueueCategory::SettlementDifference
                    },
                    channel: row.channel,
                    record_id: row.record_id,
                    provider_reference: row.provider_references.first().cloned(),
                    state: row.state.clone(),
                    currency_code: row.currency_code.clone(),
                    expected_gross_minor: row.gross_minor,
                    expected_fee_minor: row.fee_minor,
                    expected_net_minor: row.net_minor,
                    gross_diff_minor: 0,
                    fee_diff_minor: 0,
                    net_diff_minor: 0,
                    auto_post_blocked: true,
                    reason: err.clone(),
                    recommended_action: if is_dup {
                        "Exclude duplicated row from bank import; cash is already captured."
                            .to_string()
                    } else {
                        "Review and correct statement import row before approval.".to_string()
                    },
                });
            }
        }
    }

    // 2. Reconcile against explicit provider settlement evidence (gross / fee / net).
    for ev in provider_evidence {
        let mut ev_refs = vec![canonical_provider_reference(&ev.provider_reference)];
        if let Some(ref fin) = ev.financial_transaction_id {
            let norm = canonical_provider_reference(fin);
            if !norm.is_empty() {
                ev_refs.push(norm);
            }
        }
        let matching_row = records.iter().find(|row| {
            row.provider_references
                .iter()
                .map(|r| canonical_provider_reference(r))
                .any(|r| !r.is_empty() && ev_refs.contains(&r))
        });
        if let Some(row) = matching_row {
            let result = reconcile_provider_evidence(
                &row.currency_code,
                row.gross_minor,
                row.fee_minor,
                row.net_minor,
                ev,
            );
            if let Some(category) = result.category {
                items.push(ReconciliationQueueItem {
                    id: format!("{}:{}:evidence", row.channel.as_str(), row.record_id),
                    category,
                    channel: row.channel,
                    record_id: row.record_id,
                    provider_reference: Some(ev.provider_reference.clone()),
                    state: row.state.clone(),
                    currency_code: row.currency_code.clone(),
                    expected_gross_minor: row.gross_minor,
                    expected_fee_minor: row.fee_minor,
                    expected_net_minor: row.net_minor,
                    gross_diff_minor: result.gross_diff_minor,
                    fee_diff_minor: result.fee_diff_minor,
                    net_diff_minor: result.net_diff_minor,
                    auto_post_blocked: result.auto_post_blocked,
                    reason: result.reason,
                    recommended_action: if category == ReconciliationQueueCategory::SettlementDifference
                    {
                        "Reconcile fee-bearer policy and gross/fee/net amounts against provider statement before posting."
                            .to_string()
                    } else {
                        "Verify provider settlement status before posting.".to_string()
                    },
                });
            }
        }
    }

    // 3. Cross-channel duplicate detection across all active cash-claiming records.
    for (idx, left) in records.iter().enumerate() {
        if !left.claims_cash {
            continue;
        }
        for right in records.iter().skip(idx + 1) {
            if !right.claims_cash || left.company_id != right.company_id {
                continue;
            }
            // Skip legitimate 1:1 link where a MoMo intent materialized into its own transaction.
            let is_materialized_pair = (left.channel == PaymentChannel::MobileMoneyIntent
                && right.channel == PaymentChannel::ManualPayment
                && left.linked_transaction_id == Some(right.record_id))
                || (right.channel == PaymentChannel::MobileMoneyIntent
                    && left.channel == PaymentChannel::ManualPayment
                    && right.linked_transaction_id == Some(left.record_id));
            if is_materialized_pair {
                continue;
            }
            let cand = DuplicateCandidate {
                channel: right.channel,
                company_id: right.company_id,
                currency_code: right.currency_code.clone(),
                direction: right.direction.clone(),
                amount_minor: right.gross_minor,
                occurred_at_ms: right.occurred_at_ms,
                counterparty_key: right.counterparty_key.clone(),
                idempotency_key: right.idempotency_key.clone(),
                provider_references: right.provider_references.clone(),
                originating_record: None,
            };
            if let Some(conflict) = check_unified_duplicate(&cand, std::slice::from_ref(left)) {
                let pair_key = (
                    left.record_id.min(right.record_id),
                    left.record_id.max(right.record_id),
                    conflict.matched_key.clone(),
                );
                if seen_duplicate_pairs.insert(pair_key) {
                    items.push(ReconciliationQueueItem {
                        id: format!(
                            "dup:{}:{}:{}:{}",
                            left.channel.as_str(),
                            left.record_id,
                            right.channel.as_str(),
                            right.record_id
                        ),
                        category: ReconciliationQueueCategory::DuplicateConflict,
                        channel: right.channel,
                        record_id: right.record_id,
                        provider_reference: Some(conflict.matched_key.clone()),
                        state: right.state.clone(),
                        currency_code: right.currency_code.clone(),
                        expected_gross_minor: right.gross_minor,
                        expected_fee_minor: right.fee_minor,
                        expected_net_minor: right.net_minor,
                        gross_diff_minor: 0,
                        fee_diff_minor: 0,
                        net_diff_minor: 0,
                        auto_post_blocked: true,
                        reason: conflict.reason,
                        recommended_action:
                            "Void or exclude the duplicate entry so cash is never posted twice."
                                .to_string(),
                    });
                }
            }
        }
    }

    let mut summary = ReconciliationQueueSummary {
        total_items: items.len(),
        ..ReconciliationQueueSummary::default()
    };
    for item in &items {
        match item.category {
            ReconciliationQueueCategory::UncertainOutcome => summary.uncertain_outcomes += 1,
            ReconciliationQueueCategory::SettlementDifference => {
                summary.settlement_differences += 1;
            }
            ReconciliationQueueCategory::DuplicateConflict => summary.duplicate_conflicts += 1,
        }
        if item.auto_post_blocked {
            summary.auto_post_blocked_count += 1;
        }
    }

    ReconciliationQueueSnapshot { items, summary }
}

/// Authorized evidence required before activating or executing live collections (PAY-03).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveActivationEvidence {
    pub approval_reference: String,
    pub approved_by: String,
    pub sandbox_verified: bool,
    pub evidence_reference: String,
}

/// Validate that controlled live activation evidence is complete and well-formed.
pub fn validate_live_activation_evidence(evidence: &LiveActivationEvidence) -> Result<(), String> {
    let approval = evidence.approval_reference.trim();
    if approval.len() < 3 || approval.len() > 128 {
        return Err(
            "live activation requires an approvalReference between 3 and 128 characters"
                .to_string(),
        );
    }
    let approver = evidence.approved_by.trim();
    if approver.len() < 2 || approver.len() > 128 {
        return Err(
            "live activation requires an approvedBy identifier between 2 and 128 characters"
                .to_string(),
        );
    }
    if !evidence.sandbox_verified {
        return Err(
            "live activation requires sandboxVerified=true confirming end-to-end sandbox validation"
                .to_string(),
        );
    }
    let ev_ref = evidence.evidence_reference.trim();
    if ev_ref.len() < 3 || ev_ref.len() > 256 {
        return Err(
            "live activation requires an evidenceReference between 3 and 256 characters"
                .to_string(),
        );
    }
    Ok(())
}

/// Parse stored [`LiveActivationEvidence`] from `PaymentProviderConnection.metadata`.
pub fn parse_live_activation_evidence(
    metadata: Option<&str>,
) -> Result<Option<LiveActivationEvidence>, String> {
    let Some(raw) = metadata.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Ok(None);
    };
    let Some(val) = map.get("liveActivationEvidence") else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    let parsed: LiveActivationEvidence = serde_json::from_value(val.clone())
        .map_err(|_| "stored liveActivationEvidence metadata is malformed".to_string())?;
    Ok(Some(parsed))
}

/// Enforce the controlled live collection activation gate (fail closed by default).
pub fn evaluate_controlled_live_activation_gate(
    live_flag_enabled: bool,
    authorized_actor: bool,
    evidence: Option<&LiveActivationEvidence>,
    require_healthy_connection: bool,
    connection_healthy: bool,
) -> Result<(), String> {
    if !live_flag_enabled {
        return Err(
            "live mobile-money collections are disabled by default (set LUMIERE_MOMO_LIVE_COLLECTION_ENABLED=1 after controlled activation sign-off)"
                .to_string(),
        );
    }
    if !authorized_actor {
        return Err(
            "controlled live mobile-money activation requires an authorized administrator"
                .to_string(),
        );
    }
    let ev = evidence.ok_or_else(|| {
        "live mobile-money activation requires signed liveActivationEvidence (approvalReference, approvedBy, sandboxVerified, evidenceReference)"
            .to_string()
    })?;
    validate_live_activation_evidence(ev)?;
    if require_healthy_connection && !connection_healthy {
        return Err(
            "live mobile-money collection requires a verified healthy connection (run Test Connection first)"
                .to_string(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pay03_parse_decimal_to_minor_units_is_exact() {
        assert_eq!(parse_decimal_to_minor_units("100", 2), Ok(10_000));
        assert_eq!(parse_decimal_to_minor_units("100.5", 2), Ok(10_050));
        assert_eq!(parse_decimal_to_minor_units("2.00", 2), Ok(200));
        assert_eq!(parse_decimal_to_minor_units("25000", 0), Ok(25_000));
        assert!(parse_decimal_to_minor_units("25000.5", 0).is_err());
        assert!(parse_decimal_to_minor_units("1.234", 2).is_err());
        assert!(parse_decimal_to_minor_units("abc", 2).is_err());
    }

    #[test]
    fn pay03_reconciles_gross_fee_net_against_provider_evidence() {
        let matched = reconcile_provider_evidence(
            "RWF",
            10_000,
            200,
            9_800,
            &ProviderSettlementEvidence {
                provider_reference: "intent-1".into(),
                financial_transaction_id: Some("FIN-100".into()),
                currency_code: "RWF".into(),
                gross_minor: 10_000,
                fee_minor: 200,
                net_minor: 9_800,
                bearer_policy: FeeBearerPolicy::MerchantBorne,
                status: ProviderOutcomeStatus::Confirmed,
            },
        );
        assert!(matched.matched);
        assert!(!matched.auto_post_blocked);
        assert!(matched.category.is_none());

        // Provider took 300 fee instead of 200 -> settlement difference queued.
        let diff = reconcile_provider_evidence(
            "RWF",
            10_000,
            200,
            9_800,
            &ProviderSettlementEvidence {
                provider_reference: "intent-1".into(),
                financial_transaction_id: Some("FIN-100".into()),
                currency_code: "RWF".into(),
                gross_minor: 10_000,
                fee_minor: 300,
                net_minor: 9_700,
                bearer_policy: FeeBearerPolicy::MerchantBorne,
                status: ProviderOutcomeStatus::Confirmed,
            },
        );
        assert!(!diff.matched);
        assert!(diff.auto_post_blocked);
        assert_eq!(
            diff.category,
            Some(ReconciliationQueueCategory::SettlementDifference)
        );
        assert_eq!(diff.fee_diff_minor, 100);
        assert_eq!(diff.net_diff_minor, -100);
    }

    #[test]
    fn pay03_replaying_manual_or_statement_after_momo_success_cannot_duplicate_cash() {
        let momo_success = ChannelPaymentRecord {
            channel: PaymentChannel::MobileMoneyIntent,
            record_id: 77,
            company_id: 1,
            currency_code: "RWF".into(),
            direction: "inbound".into(),
            gross_minor: 10_000,
            fee_minor: 0,
            net_minor: 10_000,
            occurred_at_ms: 1_735_689_600_000,
            counterparty_key: Some("partner:8".into()),
            idempotency_key: Some("uuid-77".into()),
            provider_references: vec!["uuid-77".into(), "MTN-884422".into()],
            state: "Confirmed".into(),
            claims_cash: true,
            source_move_id: Some(901),
            linked_transaction_id: None,
            failure_reason: None,
        };

        let manual_dup = check_unified_duplicate(
            &DuplicateCandidate {
                channel: PaymentChannel::ManualPayment,
                company_id: 1,
                currency_code: "RWF".into(),
                direction: "inbound".into(),
                amount_minor: 10_000,
                occurred_at_ms: 1_735_689_700_000,
                counterparty_key: Some("partner:8".into()),
                idempotency_key: Some("manual-1".into()),
                provider_references: vec![" mtn_884422 ".into()],
                originating_record: None,
            },
            &[momo_success.clone()],
        );
        assert!(matches!(
            manual_dup,
            Some(DuplicateConflict {
                match_kind: DuplicateMatchKind::ProviderReference,
                existing_channel: PaymentChannel::MobileMoneyIntent,
                existing_record_id: 77,
                ..
            })
        ));

        let statement_dup = check_unified_duplicate(
            &DuplicateCandidate {
                channel: PaymentChannel::BankStatementImport,
                company_id: 1,
                currency_code: "RWF".into(),
                direction: "inbound".into(),
                amount_minor: 10_000,
                occurred_at_ms: 1_735_689_800_000,
                counterparty_key: None,
                idempotency_key: Some("csv-batch-1".into()),
                provider_references: vec!["MTN-884422".into()],
                originating_record: None,
            },
            &[momo_success],
        );
        assert!(matches!(
            statement_dup,
            Some(DuplicateConflict {
                match_kind: DuplicateMatchKind::ProviderReference,
                existing_channel: PaymentChannel::MobileMoneyIntent,
                existing_record_id: 77,
                ..
            })
        ));
    }

    #[test]
    fn pay03_uncertain_outcomes_route_to_reconciliation_queue_and_block_auto_post() {
        let now_ms = 1_735_700_000_000;
        let records = vec![
            ChannelPaymentRecord {
                channel: PaymentChannel::MobileMoneyIntent,
                record_id: 10,
                company_id: 1,
                currency_code: "RWF".into(),
                direction: "inbound".into(),
                gross_minor: 5_000,
                fee_minor: 0,
                net_minor: 5_000,
                occurred_at_ms: now_ms - (20 * 60 * 1000), // 20m old pending -> timed out
                counterparty_key: Some("partner:3".into()),
                idempotency_key: Some("uuid-10".into()),
                provider_references: vec!["uuid-10".into()],
                state: "Pending".into(),
                claims_cash: true,
                source_move_id: Some(50),
                linked_transaction_id: None,
                failure_reason: None,
            },
            ChannelPaymentRecord {
                channel: PaymentChannel::MobileMoneyIntent,
                record_id: 11,
                company_id: 1,
                currency_code: "RWF".into(),
                direction: "inbound".into(),
                gross_minor: 8_000,
                fee_minor: 0,
                net_minor: 8_000,
                occurred_at_ms: now_ms - 60_000,
                counterparty_key: Some("partner:4".into()),
                idempotency_key: Some("uuid-11".into()),
                provider_references: vec!["uuid-11".into()],
                state: "Unknown".into(),
                claims_cash: true,
                source_move_id: Some(51),
                linked_transaction_id: None,
                failure_reason: Some("upstream timeout after requesttopay".into()),
            },
        ];

        let queue = build_reconciliation_queue(&records, &[], now_ms, DEFAULT_PENDING_STALE_MS);
        assert_eq!(queue.summary.total_items, 2);
        assert_eq!(queue.summary.uncertain_outcomes, 2);
        assert_eq!(queue.summary.auto_post_blocked_count, 2);
        assert!(queue.items.iter().all(|item| item.auto_post_blocked));
    }

    #[test]
    fn pay03_controlled_live_activation_gate_is_closed_by_default_and_requires_evidence() {
        let valid_evidence = LiveActivationEvidence {
            approval_reference: "CAB-2026-0412".into(),
            approved_by: "finance-director@lumiere.rw".into(),
            sandbox_verified: true,
            evidence_reference: "docs/runbooks/momo-sandbox-signoff-0412".into(),
        };

        // Flag off by default -> blocked even with valid evidence and admin.
        assert!(evaluate_controlled_live_activation_gate(
            false,
            true,
            Some(&valid_evidence),
            false,
            true
        )
        .is_err());

        // Non-admin -> blocked.
        assert!(evaluate_controlled_live_activation_gate(
            true,
            false,
            Some(&valid_evidence),
            false,
            true
        )
        .is_err());

        // Missing evidence -> blocked.
        assert!(evaluate_controlled_live_activation_gate(true, true, None, false, true).is_err());

        // Unverified sandbox -> blocked.
        let unverified = LiveActivationEvidence {
            sandbox_verified: false,
            ..valid_evidence.clone()
        };
        assert!(evaluate_controlled_live_activation_gate(
            true,
            true,
            Some(&unverified),
            false,
            true
        )
        .is_err());

        // Unhealthy live connection -> blocked when initiating collection.
        assert!(evaluate_controlled_live_activation_gate(
            true,
            true,
            Some(&valid_evidence),
            true,
            false
        )
        .is_err());

        // All controls satisfied -> allowed.
        assert!(evaluate_controlled_live_activation_gate(
            true,
            true,
            Some(&valid_evidence),
            true,
            true
        )
        .is_ok());
    }
}
